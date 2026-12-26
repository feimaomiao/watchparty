import { rangeAt } from '../shared/buffer.ts';
import type { SrcKind, StallHint } from './health.ts';

export interface Look {
  t: number;
  pos: number;
  ahead: number;
}

export function ingestRate(looks: Look[] | null | undefined): number | null {
  const a = looks?.[0],
    b = looks?.at(-1);
  if (!a || !b || a === b) return null;
  const wall = (b.t - a.t) / 1000;
  if (wall <= 0) return null;
  return Math.round(((b.pos + b.ahead - (a.pos + a.ahead)) / wall) * 100) / 100;
}

export function deltaRate(
  prevT: number | null,
  prevFrontier: number,
  nowT: number | null,
  nowFrontier: number
): number | null {
  if (prevT == null || nowT == null) return null;
  const wall = (nowT - prevT) / 1000;
  if (wall <= 0) return null;
  return Math.round(((nowFrontier - prevFrontier) / wall) * 100) / 100;
}

export function classifyStall(ahead: number, rate: number | null): StallHint {
  if (ahead >= 2) return 'not-network';
  if (rate !== null && rate < 0.9) return 'network-starved';
  if (rate === null) return 'unknown';
  return 'transient';
}

const STARTUP_SETTLE_MS = 8000,
  STARTUP_MAX_MS = 60000;
export function inStartup(now: number, loadAt: number, playedAt: number, traceAt: number): boolean {
  const fresh = (t: number): boolean => !!t && now - t >= 0 && now - t < STARTUP_MAX_MS;
  if (fresh(traceAt) && !(playedAt > traceAt && now - playedAt >= STARTUP_SETTLE_MS)) return true;
  if (!fresh(loadAt)) return false;
  return !(playedAt >= loadAt) || now - playedAt < STARTUP_SETTLE_MS;
}

// Stream URLs carry api_key — the query string must never leave the page.
export function stripQuery(src: string | null | undefined): string {
  return (src || '').replace(/\?[^]*$/, '').slice(0, 200);
}

export function srcKind(src: string | null | undefined, isCopy?: (src: string) => boolean): SrcKind {
  if (!src) return 'none';
  if (!src.startsWith('blob:')) return 'progressive';
  return isCopy?.(src) ? 'copy' : 'mse-hls';
}

const STALL_MIN_MS = 300;
export function stallWorthPosting(durationMs: number): boolean {
  return durationMs >= STALL_MIN_MS;
}

export function reachesEnd(pos: number, ahead: number, duration: number): boolean {
  return isFinite(duration) && duration > 0 && pos + ahead >= duration - 0.5;
}

export function stallPhase(sinceSeekMs: number | null, isStarting: boolean): 'seek' | 'startup' | 'play' {
  return sinceSeekMs !== null ? 'seek' : isStarting ? 'startup' : 'play';
}

export function bufferShape(buffered: TimeRanges, t: number): { ranges: number; gapAhead: number | null } {
  const range = rangeAt(buffered, t);
  let ranges = 0;
  try {
    ranges = buffered.length;
  } catch {}
  return { ranges, gapAhead: range && Math.round(Math.max(0, range.start - t) * 1000) / 1000 };
}
