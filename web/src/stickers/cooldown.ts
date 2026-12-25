// The server's cooldown, as it will judge it (watchparty/chat/stickers.py): three drops in ten seconds, then none until
// the first of them is ten seconds old. A refusal from the server says the real end; this greys the preview early.
const COOL_MS = 10000,
  COOL_DROPS = 3;

/** Those of `drops` (when each landed) that still count. */
export const ownDrops = (drops: readonly number[], now: number): number[] => drops.filter(t => now - t < COOL_MS);

/** How long until the next one may be dropped, ms. until: what the server said, 0 for nothing. */
export function coolLeft(drops: readonly number[], until: number, now: number): number {
  const last = ownDrops(drops, now),
    first = last[0];
  const end = first !== undefined && last.length >= COOL_DROPS ? Math.max(until, first + COOL_MS) : until;
  return Math.max(0, end - now);
}
