import { STICKER_RATE_N, STICKER_RATE_WIN_MS } from '../shared/limits.gen.ts';

export const ownDrops = (drops: readonly number[], now: number): number[] =>
  drops.filter(t => now - t < STICKER_RATE_WIN_MS);

export function coolLeft(drops: readonly number[], until: number, now: number): number {
  const last = ownDrops(drops, now),
    first = last[0];
  const end =
    first !== undefined && last.length >= STICKER_RATE_N ? Math.max(until, first + STICKER_RATE_WIN_MS) : until;
  return Math.max(0, end - now);
}
