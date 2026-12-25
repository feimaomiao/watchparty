import type {} from '../call/app.ts';
import type { Feeding, Job } from './job.ts';
import { linkSample } from './settings.ts';
import { err, resolved, share } from './state.ts';

// An automatic download (episodes ahead) during a call is paced: a bulk download fills the
// connection's queue, and the call's own congestion control backs off for it -- the call's
// pressure logic can't see it either (the movie plays from the copy). Half of what the connection
// brings now, at most CALL_PACE_MAX; a download picked by hand stays at full speed.
const CALL_PACE_MAX = 2e6,
  CALL_PACE_SHARE = 0.5,
  CALL_PACE_FLOOR = 65536; // bytes/s
// What the connection brings, bytes/s, as this tab's downloads see it, whole ones and movies in
// pieces alike: now, and best, the most it has been. bytes and ms: what came in the look under way,
// which began at `at` and is over after LOOK_MS (a chunk alone can seem to take no time). Down at
// once (the call needs the room now), up halfway.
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
// (asked for every chunk, not kept for a while: a fast link brings 100 MB in one second)
export function callOn(): boolean {
  try {
    return !!window.__wpCall?.inCall(); // (no call.js yet: no call either)
  } catch {
    return false;
  }
}
export function paceRate(): number {
  return Math.max(CALL_PACE_FLOOR, Math.min(CALL_PACE_MAX, brings.now * CALL_PACE_SHARE || CALL_PACE_MAX));
}
// bytes/s an automatic download is held to (0: not paced): the call's limit, and alongside a stream
// the mid window's (sharePace; the tail window is the stream's idle time: full speed)
export function paceLimit(job: Pick<Job, 'auto' | 'share'>): number {
  const call = job.auto && callOn() ? paceRate() : 0;
  const mid = job.share && share.mode === 'mid' ? share.rateBps / 8 : 0;
  return call && mid ? Math.min(call, mid) : call || mid;
}
// A download at full speed is a measurement of the connection (room.js linkSample), every LINK_FROM_MS
// at most, once its speed is over LINK_FROM_MS's worth of samples
const LINK_FROM_MS = 30000;
export function linkFrom(job: Pick<Job, 'linkOk' | 'speed' | 'linkAt' | 't0' | 'samples'>): void {
  const now = Date.now(),
    first = job.samples[0];
  if (!job.linkOk || !(job.speed > 0) || now - (job.linkAt || job.t0 || now) < LINK_FROM_MS) return;
  if (!first || job.samples.length < 2 || now - first[0] < 5000) return;
  job.linkAt = now;
  linkSample(job.speed * 8, 'copy');
}
// A download's bytes from o.from on (to o.to, or as far as it goes), read as a stream's reader is.
// o.ask(a, b) fetches them from a on (to b, exclusive); o.limit() is the pace, bytes/s (0: none).
// At full speed that is one request. Under a pace it is a small one each time the pace has room for
// it: Chrome goes on receiving a response nobody reads until it holds ~60 MB (2026-12-23), so one
// that was only read slowly came at full speed all the same. Where the server can't cut it (o.whole:
// a conversion straight from Jellyfin), reading slowly is all there is.
// A small request's second half says what the connection brings: its first is held up by the asking.
const PIECE_MIN = 65536,
  PIECE_S = 0.5, // of the pace
  LATE_MS = 2000; // (a timer that came late is made up for; a slow connection or a pause isn't)
let due = 0; // when the pace has room for more: one for the tab, a movie's next part included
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
    rd: Body | null = null, // the response under way
    end: number | null = null, // where it was asked to end (null: a request for all the rest)
    skip = 0, // bytes of it that aren't timed
    mark = 0, // when its last bytes came
    whole = o.whole,
    again = false; // a small request broke off, and is asked for once more
  function wait(): Promise<void> {
    const ms = o.limit() ? due - Date.now() : 0;
    if (ms <= 20 || job.ctrl.signal.aborted) return resolved();
    job.reading = false;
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
      if (b && res.status !== 206) whole = true; // (a server that can't cut it after all: all of it)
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
        job.reading = true;
        job.lastByteAt = Date.now();
        return rd ?? ask();
      })
      .then(body =>
        body.read().then(null, (e: unknown) => {
          // (one that went past the end of a conversion just finished: the server knows the end now)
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
          job.lim = lim;
          job.paced = true; // (the copy row, a part's: its rate was held down on purpose)
        }
        return x;
      });
  }
  return { read: read };
}
