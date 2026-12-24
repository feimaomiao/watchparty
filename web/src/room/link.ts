import { listOf, number, shape, text } from '../shared/shape.ts';
import type { Link } from './host.ts';
import { median } from './numbers.ts';

// -- quality levels and the connection to the server (2026-12-11) --
// One list, bits/s, for the stream (the room bar's Quality) and for party copies (Settings).
// A level fits a connection that carries it with LINK_HEADROOM to spare (the stream's Auto keeps the
// same). Copies' Auto takes the highest that fits, never past AUTO_COPY_MAX: what a 1080p copy needs
// (VMAF 96-97 measured 2026-10-18), and more would fill the storage and the server's cache for nothing.
export const LEVELS = [40e6, 20e6, 10e6, 8e6, 6e6, 5e6, 4e6, 3e6, 2e6],
  LINK_HEADROOM = 0.7,
  AUTO_COPY_MAX = 5e6;
// The connection, as this browser measured it: [{t, bps, src}] in localStorage (every room's), one
// sample per source per LINK_EVERY_MS (the latest), LINK_KEEP at most, none older than LINK_DAYS.
// Only what the connection held back counts: a download at a pace, or waiting for a conversion, says
// nothing about it (local-copy.js picks its samples).
const LINK_KEEP = 30,
  LINK_DAYS = 30,
  LINK_EVERY_MS = 5 * 60000,
  LINK_NOW_MS = 3 * 60000;
export interface Sample {
  t: number;
  bps: number;
  src?: string;
}
/** The samples as this browser kept them. */
export const readSamples = listOf(shape({ t: number, bps: number }, { src: text }));
// the highest level a connection of bps carries (none fits: the lowest), at most max; 0: bps unknown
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
// -> {usual (the median, bits/s; 0: nothing measured), now (the last LINK_NOW_MS's, 0: none), n,
//     fits (the level usual carries), auto (copies' Auto: AUTO_COPY_MAX while nothing is measured)}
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
// The connection a load's stream cap can be set from without a speed test first (room-player.js
// measureBitrate), bits/s; 0: test. The last 3 minutes' if any; else, with LINK_TRUST_N samples in
// the last LINK_FRESH_MS, their median or the usual, whichever is lower (the 30 days' usual alone
// could be another network's: a cap too low transcodes, one too high stalls). A test taken while a
// stream fills its bank would measure what the stream leaves over, so none is taken in the
// background: a viewer measured only by tests takes one again once those are that old.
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
export function fmtMbps(bps: number): string {
  return bps >= 1e6 ? +(bps / 1e6).toFixed(1) + ' Mbps' : Math.round(bps / 1e3) + ' kbps';
}
// A slow night (2026-11-20: a viewer's pieces came at a quarter of real time, then the stream
// stalled): SLOW_STALLS stalls the connection caused (stall-telemetry.js 'network-starved', not a
// start or a seek) within SLOW_WINDOW_MS of one item -> a pop-up, once per item, pointing at a lower
// level. stalls: their start times, ms.
const SLOW_STALLS = 2,
  SLOW_WINDOW_MS = 3 * 60000;
export function slowDue(stalls: number[], now: number): boolean {
  return stalls.filter(t => t > now - SLOW_WINDOW_MS).length >= SLOW_STALLS;
}
// o: {kind: 'stream' | 'copy', now (bits/s measured right now, 0: unknown), need (what it plays at, 0: unknown)}.
// The numbers only when they show it (a measurement over the need is from before the slow spell)
export function slowText({ kind, now, need }: { kind: 'stream' | 'copy'; now: number; need: number }): string {
  const known = now > 0 && need > 0 && now < need;
  const fits = known ? levelFor(now) : 0;
  return (
    'Slow connection to the server right now' +
    (known ? ' (about ' + fmtMbps(now) + '; this plays at ' + fmtMbps(need) + ')' : '') +
    '. ' +
    (kind === 'stream'
      ? 'A lower Quality on the room bar keeps it going' + (fits ? ': ' + fmtMbps(fits) + ' fits now.' : '.')
      : 'A lower Quality for copies (Settings → Downloads) helps from the next one' +
        (fits ? ': ' + fmtMbps(fits) + ' fits now.' : '.'))
  );
}
