import type { Box } from '../overlay/app.ts';

export const FLY_MS = 340;
const STEP_MS = 34,
  FADE_MS = 120, // a canvas's colors are a shade off the video's
  WAIT_MS = 1200;
export const HIDE_MS = FLY_MS + WAIT_MS + 400;

export interface Way {
  t0: number;
  last: number;
  at: number;
  landed: number;
}
export const setOff = (now: number): Way => ({ t0: now, last: now, at: 0, landed: 0 });
export function step(way: Way, now: number, ready: boolean): { way: Way; lands: boolean; fade: number } {
  const at = way.at + Math.min(now - way.last, STEP_MS),
    late = now - way.t0 > FLY_MS + WAIT_MS,
    lands = !way.landed && (late || (at >= FLY_MS && ready)),
    landed = lands ? at : way.landed;
  return { way: { t0: way.t0, last: now, at, landed }, lands, fade: landed ? (at - landed) / FADE_MS : 0 };
}

export const onScreen = (r: Box, w: number, h: number): boolean =>
  r.width > 1 && r.height > 1 && r.left + r.width > 0 && r.top + r.height > 0 && r.left < w && r.top < h;
export type CamPlace = '' | 'tab' | 'pure' | 'slot' | 'sidebar' | 'float';
