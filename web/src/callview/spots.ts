// Where a picture stands in the video tab, once this viewer moved it: kept per person, as shares of that window (the
// width too), so a resized tab keeps the arrangement. Pure.
import { SELF } from './types.ts';
import type { Tile } from './types.ts';

/** The left top corner's place in the free space, and the picture's width. */
export interface Spot {
  fx: number;
  fy: number;
  fw: number;
}
export const SPOT_KEYS = 'wp_pop_';
export const spotKey = (t: Pick<Tile, 'key' | 'user'>): string =>
  t.key === SELF ? 'wp_pop_self' : 'wp_pop_peer:' + (t.user || t.key);

export function readSpot(kept: string): Spot | null {
  const [fx = '', fy, fw, ...more] = kept.split(',');
  if (fx === '' || fw === undefined || more.length) return null;
  const sp = { fx: Number(fx), fy: Number(fy), fw: Number(fw) };
  return isFinite(sp.fx) && isFinite(sp.fy) && sp.fw > 0 ? sp : null;
}
export const spotText = (sp: Spot): string => [sp.fx, sp.fy, sp.fw].map(n => n.toFixed(4)).join(',');

const MIN_W = 160;
/** How wide a picture may be in a window `vw` wide, with `margin` left at each side. */
export function spotWidth(w: number, vw: number, margin: number): number {
  const max = Math.max(MIN_W, Math.round(vw - 2 * margin));
  return Math.min(max, Math.max(MIN_W, Math.round(w || 320)));
}
