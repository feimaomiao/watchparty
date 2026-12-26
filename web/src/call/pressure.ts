import { PIECES_SAFE_S } from '../shared/buffer.ts';
import type { PlayHealth } from '../telemetry/health.ts';
import { MAX, MOVIE_V } from './tiers.ts';
import type { Tier } from './tiers.ts';

const CALM_MS = 10000;
const STALE_MS = 5000;
const STALL_HOLD_MS = 10000;
const BLIP_MS = 30000;
type Health = PlayHealth | null | undefined;
export function linkFree(h: Health, downloading: boolean, now: number): boolean {
  if (downloading) return false;
  return !!h && typeof h.t === 'number' && now - h.t <= STALE_MS && (h.srcKind === 'copy' || piecesSafe(h));
}
export function piecesSafe(h: Health): boolean {
  return !!h && h.srcKind === 'pieces' && (h.hereS ?? 0) >= PIECES_SAFE_S;
}

// DirectPlay parks ~30 s ahead and then grows at exactly 1.0x forever, which is healthy.
export function pressureFromHealth(h: Health, now: number): number {
  if (!h || typeof h.t !== 'number' || now - h.t > STALE_MS) return 0;
  if (h.starting) return 0;
  if (h.srcKind === 'copy' || h.toEnd) return 0;
  const netStall = !h.stallKind || h.stallKind === 'network-starved' || h.stallKind === 'transient';
  if (netStall && (h.stalled || (h.stalledAt && now - h.stalledAt < STALL_HOLD_MS))) return 3;
  if (piecesSafe(h)) return 0;
  if (!h.playing || h.ingestRate === null || h.ingestRate === undefined) return 0;
  // DirectPlay (a plain <video src>) paces its own download: a byte-sized read-ahead that a high-bitrate scene
  // shrinks to a few seconds at 0.75-1.0x ingest, which is healthy.
  if (h.srcKind === 'progressive') return h.ahead < 2 && h.ingestRate < 1.0 ? 2 : 0;
  if (h.ingestRate < 1.0) return h.ahead < 60 ? 2 : h.ahead < 120 ? 1 : 0;
  if (h.ahead < 20 && h.ingestRate < 1.5) return 1;
  return 0;
}

const FULL: Tier = { v: MAX.v, a: 2 };
const SHED: readonly Tier[] = [FULL, { v: 2, a: 2 }, { v: 1, a: 1 }, { v: 0, a: 0 }];
export function shedOrder(p: number): Tier {
  return SHED[Math.max(0, Math.min(3, p))] ?? FULL;
}

export interface Adapt extends Tier {
  calmSince: number | null;
  downAt: number | null;
}
export function initialAdapt(): Adapt {
  return { v: MAX.v, a: MAX.a, calmSince: null, downAt: null };
}
export function initialPeerDown(): Tier {
  return { v: MOVIE_V, a: MAX.a };
}

export function nextTier(state: Adapt, pressure: number, now: number): Adapt {
  const ceil = shedOrder(pressure);
  let v = Math.min(state.v, ceil.v),
    a = Math.min(state.a, ceil.a);
  const downAt = state.downAt ?? null;
  if (v < state.v || a < state.a) return { v, a, calmSince: null, downAt: downAt ?? now };
  if (v >= ceil.v && a >= ceil.a) {
    return { v, a, calmSince: null, downAt: v >= MAX.v && a >= MAX.a ? null : downAt };
  }
  const since = state.calmSince ?? now;
  if (now - since < CALM_MS) return { v, a, calmSince: since, downAt };
  if (downAt !== null && since - downAt <= BLIP_MS) {
    return { v: ceil.v, a: ceil.a, calmSince: null, downAt: ceil.v >= MAX.v && ceil.a >= MAX.a ? null : downAt };
  }
  if (a < ceil.a) a = ceil.a;
  else v++;
  return { v, a, calmSince: now, downAt };
}
