export interface ShareParams {
  calmMs: number;
  tailS: number;
  startS: number;
  stopS: number;
  minStartS: number;
  startFrac: number;
  plateauMs: number;
  riseS: number;
  fallS: number;
  fallWindowMs: number;
  frac: number;
  floorBps: number;
  maxBps: number;
}
export interface Depth {
  startS: number;
  stopS: number;
}
interface Bank {
  ahead: number;
  toEnd: number;
  calmMs: number;
  fall: number;
  sharing: boolean;
}
export type ShareWord = { go: true; mode: 'tail' | 'mid' } | { go: false; why: string };

export function shareGate(s: Bank, p: Pick<ShareParams, 'calmMs' | 'tailS' | 'startS' | 'stopS' | 'fallS'>): ShareWord {
  if (!(s.calmMs >= p.calmMs)) return { go: false, why: 'settling' };
  if (s.toEnd <= p.tailS) return { go: true, mode: 'tail' };
  if (!(s.ahead >= (s.sharing ? p.stopS : p.startS))) return { go: false, why: s.sharing ? 'low' : 'thin' };
  if (s.fall > p.fallS) return { go: false, why: 'falling' };
  return { go: true, mode: 'mid' };
}
// A stream's bank tops out below the 600 s hls.js is asked for (Chrome's MSE quota or the 200 MB byte cap; a direct
// play's is the browser's own), so a fixed startS of 400 s never opened.
type DepthParams = Pick<ShareParams, 'startS' | 'stopS' | 'minStartS' | 'startFrac' | 'plateauMs'>;
export function shareDepth(peak: number, flatMs: number, p: DepthParams, held: Depth | null): Depth {
  if (!(flatMs >= p.plateauMs) || !(peak > 0)) return held || { startS: p.startS, stopS: p.stopS };
  const start = Math.min(p.startS, Math.max(p.minStartS, peak * p.startFrac));
  return { startS: start, stopS: Math.min(p.stopS, (start * p.stopS) / p.startS) };
}
export function sharePace(
  pipeBps: number | null,
  contentBps: number | null,
  p: Pick<ShareParams, 'floorBps' | 'maxBps' | 'frac'>
): number {
  if (!pipeBps || !contentBps || !(pipeBps > 0) || !(contentBps > 0)) return p.floorBps;
  return Math.max(p.floorBps, Math.min(p.maxBps, pipeBps * p.frac - contentBps));
}
interface Windows {
  capS: number;
  startS: number;
  calmS: number;
  tailBps: number | null;
  midBps?: number;
}
export function shareBudget(leftS: number, runs: number[], o: Windows): (number | null)[] {
  const tailBps = o.tailBps ?? 0;
  if (!(tailBps > 0)) return runs.map(() => null);
  const item = (t: number) => {
    const tail = Math.min(t, o.capS),
      mid = o.capS >= o.startS ? Math.max(0, t - o.capS - o.calmS) : 0;
    return (tail * tailBps + mid * (o.midBps || 0)) / 8;
  };
  let got = item(leftS);
  return runs.map(t => {
    const b = got;
    got += item(t);
    return b;
  });
}
