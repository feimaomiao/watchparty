import type {} from '../call/app.ts';
import type { Feeding, Job } from './job.ts';
import { linkSample } from './settings.ts';
import { err, resolved, share } from './state.ts';

// A bulk download fills the connection's queue, and the call's own congestion control backs off for it, unseen by
// the call's pressure logic.
const CALL_PACE_MAX = 2e6,
  CALL_PACE_SHARE = 0.5,
  CALL_PACE_FLOOR = 65536;
const LOOK_MS = 4000;
export const brings = { now: 0, best: 0, at: 0, bytes: 0, ms: 0 };
function came(bytes: number, ms: number): void {
  const now = Date.now();
  if (!brings.bytes) brings.at = now;
  brings.bytes += bytes;
  brings.ms += ms;
  if (now - brings.at < LOOK_MS) return;
  const bps = (brings.bytes / Math.max(1, brings.ms)) * 1000;
  brings.now = brings.now && bps > brings.now ? (brings.now + bps) / 2 : bps;
  brings.best = Math.max(brings.best, bps);
  brings.bytes = brings.ms = 0;
}
export function callOn(): boolean {
  try {
    return !!window.__wpCall?.inCall();
  } catch {
    return false;
  }
}
export function paceRate(): number {
  return Math.max(CALL_PACE_FLOOR, Math.min(CALL_PACE_MAX, brings.now * CALL_PACE_SHARE || CALL_PACE_MAX));
}
export function paceLimit(job: Pick<Job, 'auto' | 'share'>): number {
  const call = job.auto && callOn() ? paceRate() : 0;
  const mid = job.share && share.mode === 'mid' ? share.rateBps / 8 : 0;
  return call && mid ? Math.min(call, mid) : call || mid;
}
const LINK_FROM_MS = 30000;
export function linkFrom(job: Pick<Job, 'speedMeasuresLink' | 'bytesPerS' | 'linkSampledAt' | 't0' | 'samples'>): void {
  const now = Date.now(),
    first = job.samples[0];
  if (!job.speedMeasuresLink || !(job.bytesPerS > 0) || now - (job.linkSampledAt || job.t0 || now) < LINK_FROM_MS)
    return;
  if (!first || job.samples.length < 2 || now - first[0] < 5000) return;
  job.linkSampledAt = now;
  linkSample(job.bytesPerS * 8, 'copy');
}
// Chrome goes on receiving a response nobody reads until it holds ~60 MB, so under a pace it is a small request each
// time the pace has room: one only read slowly came at full speed all the same.
const PIECE_MIN = 65536,
  PIECE_S = 0.5,
  LATE_MS = 2000;
let due = 0;
type Chunk = ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;
type Body = ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>;
export interface FeedOptions {
  from: number;
  to?: number;
  whole?: boolean;
  limit(): number;
  ask(a: number, b: number | null): Promise<Response>;
}
export interface Feed {
  read(): Promise<Chunk>;
}
export function feed(job: Feeding, o: FeedOptions): Feed {
  let pos = o.from,
    rd: Body | null = null,
    end: number | null = null,
    skip = 0,
    mark = 0,
    whole = o.whole,
    again = false;
  function wait(): Promise<void> {
    const ms = o.limit() ? due - Date.now() : 0;
    if (ms <= 20 || job.ctrl.signal.aborted) return resolved();
    job.awaitingNetwork = false;
    return new Promise<void>(r => {
      setTimeout(r, Math.min(ms, 1000));
    }).then(wait);
  }
  function ask(): Promise<Body> {
    const lim = whole ? 0 : o.limit();
    let b = lim ? pos + Math.max(PIECE_MIN, Math.round(lim * PIECE_S)) : null;
    if (o.to) b = Math.min(b || o.to, o.to);
    end = lim ? b : null;
    skip = end === null ? 0 : (end - pos) / 2;
    return o.ask(pos, b).then(res => {
      if (!res.body) throw err('nostream');
      const reader = (rd = res.body.getReader());
      if (b && res.status !== 206) whole = true;
      if (whole) end = null;
      mark = Date.now();
      return reader;
    });
  }
  function read(): Promise<Chunk> {
    if (o.to && pos >= o.to) return resolved({ done: true, value: undefined });
    if (rd && end === null && !whole && o.limit()) {
      rd.cancel().catch(() => {});
      rd = null;
    }
    return (rd && !whole ? resolved() : wait())
      .then(() => {
        job.awaitingNetwork = true;
        job.lastByteAt = Date.now();
        return rd ?? ask();
      })
      .then(body =>
        body.read().then(null, (e: unknown) => {
          if (end === null || o.to || again) throw e;
          again = true;
          return null;
        })
      )
      .then(x => {
        if (!x) {
          rd = null;
          return read();
        }
        if (x.done) {
          if (end === null || pos < end) return x;
          rd = null;
          again = false;
          return read();
        }
        const n = x.value.length,
          now = Date.now(),
          lim = o.limit();
        pos += n;
        if (n > skip && !(whole && lim)) came(n - skip, ((now - mark) * (n - skip)) / n);
        skip = Math.max(0, skip - n);
        mark = now;
        if (lim) {
          due = (due < now - LATE_MS ? now : due) + (n / lim) * 1000;
          job.limitBytesPerS = lim;
          job.wasPaced = true;
        }
        return x;
      });
  }
  return { read: read };
}
