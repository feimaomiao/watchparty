import type { Player, Timeline } from './app.ts';
import { clamp } from './numbers.ts';

export type Place = Pick<Timeline, 'phase' | 'pos' | 'at'>;

const DRIFT_OK_S = 0.05;
const DRIFT_RATE_MAX = 0.08;
export const SEEK_OVER_S: Readonly<Record<Player['kind'], number>> = { file: 1.0, hls: 2.5 };
export function targetPos(tl: Place | null | undefined, now: number): number {
  if (!tl || tl.phase !== 'playing') return tl ? tl.pos : 0;
  return tl.pos + Math.max(0, now - tl.at) / 1000;
}
export function driftAction(drift: number, kind: 'file' | 'hls'): { seek: boolean; rate: number } {
  const a = Math.abs(drift);
  if (a <= DRIFT_OK_S) return { seek: false, rate: 1 };
  if (a > SEEK_OVER_S[kind]) return { seek: true, rate: 1 };
  return { seek: false, rate: +(1 - clamp(drift / 2, -DRIFT_RATE_MAX, DRIFT_RATE_MAX)).toFixed(4) };
}
export function resumeDue(
  tl: Place | null | undefined,
  now: number,
  s: { paused: boolean; ended: boolean; nearEnd: boolean; needGesture: boolean; failed: boolean }
): boolean {
  return (
    !!tl && tl.phase === 'playing' && now >= tl.at && s.paused && !s.ended && !s.nearEnd && !s.needGesture && !s.failed
  );
}
const SEEK_FLAG_MS = 1000;
export function seekFlagStale(flag: boolean, elSeeking: boolean, ms: number): boolean {
  return flag && !elSeeking && ms >= SEEK_FLAG_MS;
}
export function reachable(pos: number, end: number): number {
  return end > 0 ? Math.min(pos, Math.max(0, end - 0.05)) : pos;
}
const ENDS_STEP_MS = 5000;
export function endsAt(was: number, now: number, pos: number, end: number): number {
  if (!(end > 0)) return 0;
  const at = now + Math.max(0, end - pos) * 1000;
  return was && Math.abs(at - was) < ENDS_STEP_MS ? was : at;
}
export function dropHeld(tl: Pick<Timeline, 'phase' | 'why'> | null | undefined): boolean {
  return !!tl && tl.phase === 'waiting' && tl.why === 'dropped';
}
export function gated(tl: Pick<Timeline, 'phase'>): boolean {
  return tl.phase === 'loading' || tl.phase === 'starting';
}
export function hostPauses(tl: Pick<Timeline, 'phase'> | null | undefined): boolean {
  return !!tl && (tl.phase === 'playing' || tl.phase === 'starting' || tl.phase === 'waiting');
}
