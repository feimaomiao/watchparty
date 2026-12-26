const COOL_MS = 10000,
  COOL_DROPS = 3;

export const ownDrops = (drops: readonly number[], now: number): number[] => drops.filter(t => now - t < COOL_MS);

export function coolLeft(drops: readonly number[], until: number, now: number): number {
  const last = ownDrops(drops, now),
    first = last[0];
  const end = first !== undefined && last.length >= COOL_DROPS ? Math.max(until, first + COOL_MS) : until;
  return Math.max(0, end - now);
}
