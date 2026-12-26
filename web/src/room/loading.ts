import { bufferAhead } from '../shared/buffer.ts';
import type { Phase } from '../shared/protocol.gen.ts';
import type { LoadOptions, Seen } from './app.ts';
import { clamp } from './numbers.ts';
import { gated } from './timeline.ts';

export const AFRESH: Readonly<LoadOptions> = { noDirect: false, noCopy: false, why: '', tries: 0 };

export const READY_AHEAD_S = 2;
export const STALL_OVER_S = 1;
// Chrome plays across a gap of up to 1 s at a stream's start, so `buffered` may begin a little after t.
const START_GAP_S = 1;
export function startAhead(buffered: TimeRanges, t: number, canPlay: boolean): number {
  const a = bufferAhead(buffered, t);
  if (a > 0 || !canPlay) return a;
  try {
    for (let i = 0; i < buffered.length; i++) {
      const s = buffered.start(i);
      if (s > t && s <= t + START_GAP_S) return Math.max(0, buffered.end(i) - s);
    }
  } catch {}
  return 0;
}
// A hidden tab that never played loads no media.
export const LOAD_TIMEOUT_MS = 60000,
  LOAD_STEP_MAX_MS = 2000;
export function visibleMs(w: Seen, now: number, hidden: boolean): number {
  const dt = w.at ? now - w.at : 0;
  w.at = now;
  if (!hidden) w.ms += clamp(dt, 0, LOAD_STEP_MAX_MS);
  return w.ms;
}
export function lateLoad(tries: number): 'fail' | 'again' {
  return tries ? 'fail' : 'again';
}
// A jump out of what is loaded makes Jellyfin start a new encode, whose pieces don't meet the old one's.
const FAR_SEEK_S = 10,
  SEEK_SLACK_S = 1;
export function farSeek(
  buffered: TimeRanges | null | undefined,
  cur: number,
  t: number,
  timed: boolean,
  asked?: boolean
): boolean {
  if (!timed) return false;
  try {
    if (!buffered || !buffered.length) return false;
    for (let i = 0; i < buffered.length; i++)
      if (t >= buffered.start(i) - 0.1 && t <= buffered.end(i) + SEEK_SLACK_S) return false;
    if (asked && t < buffered.start(buffered.length - 1)) return true;
  } catch {
    return false;
  }
  return Math.abs(t - cur) >= FAR_SEEK_S;
}
// hls.js steps over a hole in the buffer only while playing.
export const HOLE_EDGE_S = 0.3,
  HOLE_MAX_S = 15,
  HOLE_STUCK_MS = 2000;
export function atHole(buffered: TimeRanges, t: number): boolean {
  if (bufferAhead(buffered, t) >= HOLE_EDGE_S) return false;
  try {
    for (let i = 0; i < buffered.length; i++) {
      const s = buffered.start(i);
      if (s > t && s <= t + HOLE_MAX_S) return true;
    }
  } catch {}
  return false;
}
export const READY_STUCK_MS = 25000;
export function readyStuck(s: {
  phase: Phase;
  sent: boolean;
  stuck: boolean;
  stream: boolean;
  needGesture: boolean;
  failed: boolean;
  ms: number;
}): boolean {
  return gated(s) && !s.sent && !!s.stuck && !!s.stream && !s.needGesture && !s.failed && s.ms >= READY_STUCK_MS;
}
const HLS_NET_MAX = 5,
  HLS_MEDIA_MAX = 3,
  HLS_HEALED_S = 30;
export function hlsRecovery(
  st: { net: number; media: number; pos: number | null },
  kind: string,
  pos: number
): 'net' | 'media' | 'fail' {
  if (st.pos != null && Math.abs(pos - st.pos) >= HLS_HEALED_S) {
    st.net = 0;
    st.media = 0;
  }
  st.pos = pos;
  if (kind === 'net' && st.net < HLS_NET_MAX) {
    st.net++;
    return 'net';
  }
  if (kind === 'media' && st.media < HLS_MEDIA_MAX) {
    st.media++;
    return 'media';
  }
  return 'fail';
}
export function needAhead(want: number, left: number): number {
  return left > 0 ? Math.min(want, Math.max(0, left - 0.25)) : want;
}
export const BANK_FOR_MS = 120000,
  BANK_MAX_MS = 30000;
export function bankWant(want: number, n: number, sinceMs: number): number {
  return n < 2 || sinceMs > BANK_MAX_MS ? want : Math.max(want, n === 2 ? 8 : 15);
}
export function readyEnough(ahead: number, isFile: boolean, left: number, want?: number): boolean {
  return isFile || ahead >= needAhead(want || READY_AHEAD_S, left);
}
export function stallOver(
  readyState: number,
  ahead: number,
  isFile: boolean,
  at: number,
  end: number,
  want?: number
): boolean {
  const left = end > 0 ? Math.max(0.01, end - at) : 0;
  return readyState >= 3 && (isFile || ahead >= needAhead(want || STALL_OVER_S, left));
}
export function usualLoad(was: number, ms: number): number {
  return Math.round(was > 0 ? was * 0.7 + ms * 0.3 : ms);
}
