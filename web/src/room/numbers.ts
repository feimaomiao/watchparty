export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function median(a: number[] | null | undefined): number | null {
  if (!a || !a.length) return null;
  const b = a.slice().sort(function (x, y) {
    return x - y;
  });
  return b[Math.floor(b.length / 2)] ?? null;
}
