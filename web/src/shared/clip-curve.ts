// (a DynamicsCompressor's make-up gain made 1.5x come out 0.9x)
export function clipCurve(max: number, n = 4097): Float32Array<ArrayBuffer> {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = ((i / (n - 1)) * 2 - 1) * max,
      a = Math.abs(u);
    c[i] = a <= 0.6 ? u : (u < 0 ? -1 : 1) * (0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
  }
  return c;
}
