// A camera's glide to its new place, in numbers (glide.ts draws it). Pure.
import type { Box } from '../overlay/app.ts';

export const FLY_MS = 340;
const STEP_MS = 34, // a frame takes it on by this much at most: a busy moment delays it, never skips it
  FADE_MS = 120, // ... and fades into it (a canvas's colors are a shade off the video's)
  WAIT_MS = 1200; // landed, but the tile has no picture yet: the stand-in stays this long at most
export const HIDE_MS = FLY_MS + WAIT_MS + 400; // the tile under it is see-through this long at most

export interface Way {
  t0: number;
  last: number; // the last frame's time
  at: number; // ms of the way
  landed: number; // `at` when it arrived, 0: not yet
}
export const setOff = (now: number): Way => ({ t0: now, last: now, at: 0, landed: 0 });
/** One frame on. ready: the tile has its picture; `lands`: with this frame. fade: 0..1, 1: it is over. */
export function step(way: Way, now: number, ready: boolean): { way: Way; lands: boolean; fade: number } {
  const at = way.at + Math.min(now - way.last, STEP_MS),
    late = now - way.t0 > FLY_MS + WAIT_MS,
    lands = !way.landed && (late || (at >= FLY_MS && ready)),
    landed = lands ? at : way.landed;
  return { way: { t0: way.t0, last: now, at, landed }, lands, fade: landed ? (at - landed) / FADE_MS : 0 };
}

/** Some of it is on a screen of this size. */
export const onScreen = (r: Box, w: number, h: number): boolean =>
  r.width > 1 && r.height > 1 && r.left + r.width > 0 && r.top + r.height > 0 && r.left < w && r.top < h;
/** Where the cameras live now. 'tab' is another window: nothing glides there or back. */
export type CamPlace = '' | 'tab' | 'pure' | 'slot' | 'sidebar' | 'float';
