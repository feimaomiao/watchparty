import { fmtRate } from '../shared/connection.ts';
import { listOf, number, shape, text } from '../shared/shape.ts';
import type { Link } from './host.ts';
import { median } from './numbers.ts';

export const LEVELS = [40e6, 20e6, 10e6, 8e6, 6e6, 5e6, 4e6, 3e6, 2e6],
  LINK_HEADROOM = 0.7,
  AUTO_COPY_MAX = 5e6;
const LINK_KEEP = 30,
  LINK_DAYS = 30,
  LINK_EVERY_MS = 5 * 60000,
  LINK_NOW_MS = 3 * 60000;
export interface Sample {
  t: number;
  bps: number;
  src?: string;
}
export const readSamples = listOf(shape({ t: number, bps: number }, { src: text }));
export function levelFor(bps: number, max = Infinity): number {
  if (!(bps > 0)) return 0;
  return LEVELS.find(l => l <= bps * LINK_HEADROOM && l <= max) ?? Math.min(...LEVELS);
}
export function linkAdd(list: Sample[], s: Sample): Sample[] {
  const out = list.filter(
    x => x.bps > 0 && x.t > s.t - LINK_DAYS * 86400000 && !(x.src === s.src && s.t - x.t < LINK_EVERY_MS)
  );
  if (s.bps > 0) out.push({ t: s.t, bps: Math.round(s.bps), src: s.src ?? '' });
  return out.slice(-LINK_KEEP);
}
export function linkSummary(list: Sample[], now: number): Link {
  const since = (ms: number): number[] => list.filter(x => x.bps > 0 && x.t > now - ms).map(x => x.bps),
    ok = since(LINK_DAYS * 86400000),
    usual = Math.round(median(ok) ?? 0),
    cur = Math.round(median(since(LINK_NOW_MS)) ?? 0);
  return {
    usual,
    now: cur,
    n: ok.length,
    fits: levelFor(usual),
    auto: levelFor(usual, AUTO_COPY_MAX) || AUTO_COPY_MAX
  };
}
const LINK_TRUST_N = 2,
  LINK_FRESH_MS = 3 * 86400000;
export function linkStandIn(list: Sample[], now: number): number {
  const sum = linkSummary(list, now);
  if (sum.now > 0) return sum.now;
  const recent = list.filter(x => x.bps > 0 && x.t > now - LINK_FRESH_MS && x.t <= now).map(x => x.bps),
    mid = median(recent);
  if (mid === null || recent.length < LINK_TRUST_N) return 0;
  return Math.round(Math.min(mid, sum.usual || Infinity));
}
const SLOW_STALLS = 2,
  SLOW_WINDOW_MS = 3 * 60000;
export function slowDue(stalls: number[], now: number): boolean {
  return stalls.filter(t => t > now - SLOW_WINDOW_MS).length >= SLOW_STALLS;
}
export function slowText({ kind, now, need }: { kind: 'stream' | 'copy'; now: number; need: number }): string {
  const known = now > 0 && need > 0 && now < need;
  const fits = known ? levelFor(now) : 0;
  return (
    'Slow connection to the server right now' +
    (known ? ' (about ' + fmtRate(now) + '; this plays at ' + fmtRate(need) + ')' : '') +
    '. ' +
    (kind === 'stream'
      ? 'A lower Quality on the room bar keeps it going' + (fits ? ': ' + fmtRate(fits) + ' fits now.' : '.')
      : 'A lower Quality for copies (Settings → Downloads) helps from the next one' +
        (fits ? ': ' + fmtRate(fits) + ' fits now.' : '.'))
  );
}
