// Where the room is, by its timeline (timeline.py keeps it), and what that asks of a player.
import type { Player, Timeline } from './app.ts';
import { clamp } from './numbers.ts';

/** What of a timeline says where the room is. */
export type Place = Pick<Timeline, 'phase' | 'pos' | 'at'>;

const DRIFT_OK_S = 0.05; // closer than this: playbackRate 1
const DRIFT_RATE_MAX = 0.08; // the most playbackRate is nudged
// further off than this: seek instead (an HLS seek costs a segment)
export const SEEK_OVER_S: Readonly<Record<Player['kind'], number>> = { file: 1.0, hls: 2.5 };
// Where the room is at server time `now` (seconds): moving only while playing, and not before `at`.
export function targetPos(tl: Place | null | undefined, now: number): number {
  if (!tl || tl.phase !== 'playing') return tl ? tl.pos : 0;
  return tl.pos + Math.max(0, now - tl.at) / 1000;
}
// drift = where this player is - where the room is (s). kind 'file' | 'hls'.
export function driftAction(drift: number, kind: 'file' | 'hls'): { seek: boolean; rate: number } {
  const a = Math.abs(drift);
  if (a <= DRIFT_OK_S) return { seek: false, rate: 1 };
  if (a > SEEK_OVER_S[kind]) return { seek: true, rate: 1 };
  return { seek: false, rate: +(1 - clamp(drift / 2, -DRIFT_RATE_MAX, DRIFT_RATE_MAX)).toFixed(4) };
}
// Whether to play a paused player again: the room plays, and nothing of ours paused it (the
// browser did: a phone's interruption, headphones pulled, its own media controls). s: {paused,
// ended, nearEnd, needGesture, failed}. Never at the end: play() there starts the item over.
export function resumeDue(
  tl: Place | null | undefined,
  now: number,
  s: { paused: boolean; ended: boolean; nearEnd: boolean; needGesture: boolean; failed: boolean }
): boolean {
  return (
    !!tl && tl.phase === 'playing' && now >= tl.at && s.paused && !s.ended && !s.nearEnd && !s.needGesture && !s.failed
  );
}
// A seek of ours whose 'seeked' never came, though the player isn't seeking (the assignment threw,
// or changed nothing): the flag would hold tl-ready and the drift loop for good.
const SEEK_FLAG_MS = 1000;
export function seekStuck(flag: boolean, elSeeking: boolean, ms: number): boolean {
  return flag && !elSeeking && ms >= SEEK_FLAG_MS;
}
// A position the player can actually reach: never past the item's end (end 0 = unknown).
export function reachable(pos: number, end: number): number {
  return end > 0 ? Math.min(pos, Math.max(0, end - 0.05)) : pos;
}
// When the item ends by this browser's clock (ms), if the room plays on from pos: shown beside the time.
// was: the answer shown now, kept until it is ENDS_STEP_MS off (a pause, a seek), so the clocks' own
// small differences never flip the minute back and forth. 0: not known
const ENDS_STEP_MS = 5000;
export function endsAt(was: number, now: number, pos: number, end: number): number {
  if (!(end > 0)) return 0;
  const at = now + Math.max(0, end - pos) * 1000;
  return was && Math.abs(at - was) < ENDS_STEP_MS ? was : at;
}
// The room is held for a viewer whose connection went (timeline.py): play releases it (Keep watching).
export function dropHeld(tl: Pick<Timeline, 'phase' | 'why'> | null | undefined): boolean {
  return !!tl && tl.phase === 'waiting' && tl.why === 'dropped';
}
// At the start gate: the room waits for its viewers to be ready.
export function gated(tl: Pick<Timeline, 'phase'>): boolean {
  return tl.phase === 'loading' || tl.phase === 'starting';
}
// Whether the server would take a pause now (timeline.py command): a pure call's pause while the room
// buffers must land too, or the room resumes behind it.
export function hostPauses(tl: Pick<Timeline, 'phase'> | null | undefined): boolean {
  return !!tl && (tl.phase === 'playing' || tl.phase === 'starting' || tl.phase === 'waiting');
}
