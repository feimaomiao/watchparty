// What a stall was, from what the player knew as it began.
import type { SrcKind, StallHint } from './health.ts';

/** One look at the player a second: {t: wall ms, pos: currentTime s, ahead: bufferAhead s}. */
export interface Look {
  t: number;
  pos: number;
  ahead: number;
}

// Buffered-content seconds gained per wall second across the sample window. 1.0 means
// the network exactly kept up with realtime; <1 means the buffer was draining.
// pos+ahead is the absolute buffered frontier, so the rate is immune to playback advancing.
export function ingestRate(looks: Look[] | null | undefined): number | null {
  const a = looks?.[0],
    b = looks?.at(-1);
  if (!a || !b || a === b) return null;
  const wall = (b.t - a.t) / 1000;
  if (wall <= 0) return null;
  return Math.round(((b.pos + b.ahead - (a.pos + a.ahead)) / wall) * 100) / 100;
}

// Frontier gain per wall second between two emitted samples (NOT the 1s ring): keeps
// measuring through pauses and stalls, where catch-up is exactly the signal. Negative
// means the frontier regressed — a seek flushed buffered media.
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

// The convenience verdict; raw numbers ride along so a reader can overrule it.
export function classifyStall(ahead: number, rate: number | null): StallHint {
  if (ahead >= 2) return 'not-network'; // stalled WITH data in hand: decode/seek/render
  if (rate !== null && rate < 0.9) return 'network-starved';
  if (rate === null) return 'unknown';
  return 'transient'; // buffer ran dry but ingest had been keeping up
}

// A new item is still starting: a load began (traceAt, the room's 'trace')
// or the element began loading a new src (loadAt), and it hasn't played SETTLE_MS since that
// load. Capped at MAX_MS so a real outage at startup still counts eventually: a new item's first
// stall is no network verdict (call.js shed every camera at every episode change before this;
// telemetry 2026-10-05 22:51, 22:54, 23:16).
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

// isCopy(src): is this blob: a party copy (local-copy.js) rather than hls.js's MediaSource? A copy
// plays the whole file from disk; counted as 'mse-hls' it read as a 1400 s HLS buffer (2026-10-27).
export function srcKind(src: string | null | undefined, isCopy?: (src: string) => boolean): SrcKind {
  if (!src) return 'none';
  if (!src.startsWith('blob:')) return 'progressive'; // DirectPlay <video src=…>
  return isCopy?.(src) ? 'copy' : 'mse-hls'; // else hls.js / MSE (transcode or remux)
}

// A 'waiting' this short nobody saw: the item change itself (0-1 ms, 'waiting' just before the
// next loadstart), the last frames of an episode (77-253 ms) and decoder blips on a copy (5-42 ms);
// telemetry 2026-10-20..27. Each still spent one of the page's MAX_EVENTS.
const STALL_MIN_MS = 300;
export function stallWorthPosting(durationMs: number): boolean {
  return durationMs >= STALL_MIN_MS;
}

// The buffer already holds the rest of the item: nothing is left to fetch, so ingest 0 there
// is not a drain (call.js). Half a second of slack for a duration that rounds past the last frame.
export function reachesEnd(pos: number, ahead: number, duration: number): boolean {
  return isFinite(duration) && duration > 0 && pos + ahead >= duration - 0.5;
}

// What the viewer was doing when the stall began. 'startup' rows are the item's first buffering
// (77 of 255 stalls 10-06..10-30 began < 2 s after the load, 75 of them hint 'unknown').
export function stallPhase(sinceSeekMs: number | null, isStarting: boolean): 'seek' | 'startup' | 'play' {
  return sinceSeekMs !== null ? 'seek' : isStarting ? 'startup' : 'play';
}

// The buffer at the playhead: how many ranges, and the hole (s) between the playhead and the range
// bufferAhead counted (it takes one starting up to 0.25 s later), null when none holds it. A
// 'not-network' stall "with 5 s in hand" can be a playhead parked at such a gap.
export function bufferShape(buffered: TimeRanges, t: number): { ranges: number; gapAhead: number | null } {
  const out: { ranges: number; gapAhead: number | null } = { ranges: 0, gapAhead: null };
  try {
    out.ranges = buffered.length;
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= t + 0.25 && t < buffered.end(i)) {
        out.gapAhead = Math.round(Math.max(0, buffered.start(i) - t) * 1000) / 1000;
        break;
      }
    }
  } catch {}
  return out;
}
