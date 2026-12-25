/** What makes the stream able to spare the connection (settings.ts SHARE has the numbers, and why). */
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
/** The bank it takes to start in mid item, and to stop, s. */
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

// -- downloading ahead while streaming (wp_lc_stream_share, on by default) --
// When the stream can spare the connection, judged by the stream's own bank rather than a speed
// test: one viewer's measured pipe swung 1.2-10 Mbps within minutes (2026-10-29) while the stream
// needed 0.7-1.5. Two windows:
//  tail: the stream holds the rest of the item, so hls.js loads nothing more: full speed. With
//        the room player's 600 s bank, the last ~10 min of each episode (2026-10-29: every
//        long quiet stretch in that viewer's samples was this -- pos + ahead = the runtime).
//  mid:  a deep bank: starts at startS, stops under stopS (both scaled to the bank the player can hold:
//        shareDepth), or once the bank keeps falling (mid-item hls.js keeps it topped up, so a steady
//        fall means the stream isn't keeping up); paced.
// s: {ahead, toEnd (s of the item past the bank), calmMs (since the stream last started, stalled
// or seeked out of its bank), fall (s the bank lost over the last minute), sharing} -> {go, mode, why}
export function shareGate(s: Bank, p: Pick<ShareParams, 'calmMs' | 'tailS' | 'startS' | 'stopS' | 'fallS'>): ShareWord {
  if (!(s.calmMs >= p.calmMs)) return { go: false, why: 'settling' };
  if (s.toEnd <= p.tailS) return { go: true, mode: 'tail' };
  if (!(s.ahead >= (s.sharing ? p.stopS : p.startS))) return { go: false, why: s.sharing ? 'low' : 'thin' };
  if (s.fall > p.fallS) return { go: false, why: 'falling' };
  return { go: true, mode: 'mid' };
}
// The mid window's thresholds for the bank this player can actually hold. A stream's bank tops out
// below the 600 s hls.js is asked for (Chrome's MSE quota or the 200 MB byte cap: 327 and 378 s were
// the deepest seen; a direct play's is the browser's own), so a fixed startS of 400 s never opened
// (production 2026-11-19..12-11: 0 of 1171 transcoded-stream samples reached it; one copyshare
// spell in a month, a tail).
// Once the bank has stopped growing (no new high for plateauMs), its deepest is what it holds: start
// at startFrac of that, stop at stopS/startS of the start, never above startS/stopS, never a start
// under minStartS (a bank that small has nothing to spare). Growing again (a lower level fits more
// seconds in the byte cap; a VBR stretch), the last judged ones stand until it settles: going back
// to startS/stopS would stop a running download as 'low'. Before any: startS/stopS as set.
// peak: the deepest bank this item (s); flatMs: how long since it last rose; held: the last judged
// -> {startS, stopS}
type DepthParams = Pick<ShareParams, 'startS' | 'stopS' | 'minStartS' | 'startFrac' | 'plateauMs'>;
export function shareDepth(peak: number, flatMs: number, p: DepthParams, held: Depth | null): Depth {
  if (!(flatMs >= p.plateauMs) || !(peak > 0)) return held || { startS: p.startS, stopS: p.stopS };
  const start = Math.min(p.startS, Math.max(p.minStartS, peak * p.startFrac));
  return { startS: start, stopS: Math.min(p.stopS, (start * p.stopS) / p.startS) };
}
// the mid window's pace, bits/s: a share of the pipe less what the stream itself takes; the floor
// while either is unknown (no estimate yet: the room's __wpHost.stream())
export function sharePace(
  pipeBps: number | null,
  contentBps: number | null,
  p: Pick<ShareParams, 'floorBps' | 'maxBps' | 'frac'>
): number {
  if (!pipeBps || !contentBps || !(pipeBps > 0) || !(contentBps > 0)) return p.floorBps;
  return Math.max(p.floorBps, Math.min(p.maxBps, pipeBps * p.frac - contentBps));
}
// What the two windows can bring down before each of the next episodes is needed, bytes: the
// rest of this item (leftS), then each episode before it (runs: their runtimes, s). Per item: its
// tail (the last capS s -- the deepest bank seen -- at tailBps) and, if a bank that deep reaches
// the mid window's start, what's left of the item less the calm, at midBps. Counting the whole
// time left at the pipe instead had the download chase the next episode and never finish one
// (one viewer's numbers: ~355 MB arrives in a 24-min episode, a copy is 430-740 MB).
// -> budgets[k], for runs[k] (null: tailBps unknown -- try it)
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
