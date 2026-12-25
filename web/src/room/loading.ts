// A player that loads: when it has enough to start or to go on, and what to do for one that doesn't get there.
import { bufferAhead } from '../shared/buffer.ts';
import type { Phase } from '../shared/protocol.gen.ts';
import type { LoadOptions, Seen } from './app.ts';
import { clamp } from './numbers.ts';

/**
 * For another track or quality, a viewer's pick or the subtitle an item starts with: what failed in the load before is
 * tried again, and may fail once more. Not `h264`: a browser without HEVC has none for the next track either.
 */
export const AFRESH: Readonly<LoadOptions> = { noDirect: false, noCopy: false, why: '', tries: 0 };

export const READY_AHEAD_S = 2; // buffered ahead of the start position before tl-ready (a stream)
export const STALL_OVER_S = 1; // buffered ahead again before a stall of ours is over (a stream)
// The same, for a player the browser calls ready to play at t (readyState >= 3): `buffered` may then
// begin a little after t, and bufferAhead says 0. Chrome plays across a gap of up to 1 s at a
// stream's start (2026-11-10: a stream whose picture began 0.4 s in played when told to, but was
// never "ready", so the room would have waited for it for good). Such a range counts, from where
// it begins.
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
// A load's time, counted only while the page is looked at (a hidden tab that never played loads no
// media, and the room waits for that viewer by name: no time cap). w: {ms, at}. -> ms so far
export const LOAD_TIMEOUT_MS = 60000,
  LOAD_STEP_MAX_MS = 2000;
export function visibleMs(w: Seen, now: number, hidden: boolean): number {
  const dt = w.at ? now - w.at : 0;
  w.at = now;
  if (!hidden) w.ms += clamp(dt, 0, LOAD_STEP_MAX_MS); // (a tab that slept doesn't count the sleep)
  return w.ms;
}
// A load that took too long: once more (a fetch that went quiet usually comes back on a new
// connection), then this player gives up, so the others aren't held.
export function lateLoad(tries: number): 'fail' | 'again' {
  return tries ? 'fail' : 'again';
}
// A jump on a Jellyfin stream out of what's loaded loads the stream again there instead: it makes
// Jellyfin start a new encode, whose pieces don't meet the old one's (a hole between them, above;
// 2026-12-09: 201 s paused in one at 0:00). Back by any amount, when the room asks for it
// (2026-12-15: the second "back 10 s" in a row was a hair under 10 and froze the room); ahead, or
// from the drift loop, FAR_SEEK_S or more: a little past the end is still the same encode. (Ahead needs
// it too, with every piece at its real time: after a few jumps hls.js asks for a piece past the place
// and then the one before it, which is another encode and a hole: tests/e2e_hls, 2026-12-15.)
// buffered: the <video>'s ranges; cur: where it is; t: the jump; timed: a piece is in; asked: the
// room's position, not the drift loop's. An empty buffer (a load just begun: its first jump to the
// room's place) stays an ordinary seek.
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
// The player stands at a hole: nothing (or under HOLE_EDGE_S) loaded at t, and more of it within
// HOLE_MAX_S after. hls.js steps over one only while playing, and the room pauses for a player that
// stalls, so it would sit there for good (2026-12-15: until someone jumped ahead). After
// HOLE_STUCK_MS there, not playing, the stream is loaded again (sync/player.ts holeCheck).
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
// A Jellyfin stream that has its picture but never gets ready to start, while the room waits for
// it with no time cap (2026-12-09: 201 s in that hole, until a reload): after READY_STUCK_MS of
// looked-at time stuck short of the start position, it loads again there (a second time, it gives
// up: lateLoad). Not a page waiting for a click, and not a copy or a movie in pieces (those wait on
// their download, which a reload doesn't hurry). s: {phase, sent (tl-ready for this rev), stuck
// (seeking, or not playable at the start position), stream, needGesture, failed, ms}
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
  return (
    (s.phase === 'loading' || s.phase === 'starting') &&
    !s.sent &&
    !!s.stuck &&
    !!s.stream &&
    !s.needGesture &&
    !s.failed &&
    s.ms >= READY_STUCK_MS
  );
}
// hls.js's fatal errors over one load: what to do about this one. st: {net, media, pos} (the
// recoveries so far, and where the player was at the last error); kind: 'net' | 'media' | other;
// pos: where the player is now. -> 'net' (start loading again) | 'media' (recover) | 'fail'.
// A player that got HLS_HEALED_S on from the last error recovered: the counts start over (they
// never did: over a long movie the sixth blip, however far apart, ended the player).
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
// left: seconds from the start position to the item's end (0 = unknown): the tail of an item
// can't have READY_AHEAD_S buffered ahead of it
export function needAhead(want: number, left: number): number {
  return left > 0 ? Math.min(want, Math.max(0, left - 0.25)) : want;
}
// What a stream wants ahead to go on: want, or more once it has run dry again and again (n times in the
// last BANK_FOR_MS). A link a little too slow then makes the room wait once, for longer, where it
// stopped every few seconds (2026-12-16, a test's slow link: a 1 s stop every 7).
// sinceMs: since it last did. Past BANK_MAX_MS the plain want will do: a stream with a hole a few seconds
// on never has that much unbroken, and the room must not wait for it for good.
export const BANK_FOR_MS = 120000,
  BANK_MAX_MS = 30000;
export function bankWant(want: number, n: number, sinceMs: number): number {
  return n < 2 || sinceMs > BANK_MAX_MS ? want : Math.max(want, n === 2 ? 8 : 15);
}
export function readyEnough(ahead: number, isFile: boolean, left: number, want?: number): boolean {
  return isFile || ahead >= needAhead(want || READY_AHEAD_S, left);
}
// A stall is over: the player can play on, with STALL_OVER_S here (less at the item's end: 2026-12-15
// a stall with 0.55 s left wanted 1 s ahead, and held the room until someone pressed Next).
// end: the item's end, 0 = unknown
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
// What a load usually takes in this browser, per way of playing: a running average (ms)
export function usualLoad(was: number, ms: number): number {
  return Math.round(was > 0 ? was * 0.7 + ms * 0.3 : ms);
}
