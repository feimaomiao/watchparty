// How much of the link the movie leaves to the call, from the movie's health, and the tiers that go with it.
import { PIECES_SAFE_S } from '../shared/buffer.ts';
import type { PlayHealth } from '../telemetry/health.ts';
import { MAX, MOVIE_V } from './tiers.ts';
import type { Tier } from './tiers.ts';

const CALM_MS = 10000; // one step up per 10 s of room (~40 s floor->full)
const STALE_MS = 5000;
const STALL_HOLD_MS = 10000;
const BLIP_MS = 30000; // a squeeze shorter than this comes straight back after CALM_MS
// This viewer's link has room for the call's top tier (10-31: with the episodes downloaded
// ahead, the cameras are the only traffic): the movie plays from a party copy (fresh health
// from stall-telemetry.js, playing or paused) and no copy is downloading (local-copy.js job();
// during a call it is paced to up to 2 MB/s, which the call can't see). A movie in pieces counts
// while plenty of it is here (piecesSafe). Anything else streams, or may: a stream, nothing
// playing yet, a page without stall-telemetry.
type Health = PlayHealth | null | undefined;
export function linkFree(h: Health, downloading: boolean, now: number): boolean {
  if (downloading) return false;
  return !!h && typeof h.t === 'number' && now - h.t <= STALE_MS && (h.srcKind === 'copy' || piecesSafe(h));
}
// A movie in pieces (a party room; copies/pieces/) with PIECES_SAFE_S on disk past the room: hls.js
// keeps only ~60 s of it buffered, at 1.0x, which alone would read as a drain. Under this the roll
// fetches at full speed: then it is a stream like any other.
export function piecesSafe(h: Health): boolean {
  return !!h && h.srcKind === 'pieces' && (h.hereS ?? 0) >= PIECES_SAFE_S;
}

// 0..3 from the movie's health. Keyed on the buffer DRAINING (ingest < 1x realtime), not on a
// shallow buffer alone: DirectPlay parks ~30 s ahead and then grows at exactly 1.0x forever,
// which is healthy. A thin buffer that is barely building (< 20 s at < 1.5x) is mild pressure.
export function pressureFromHealth(h: Health, now: number): number {
  if (!h || typeof h.t !== 'number' || now - h.t > STALE_MS) return 0;
  // A new item / stream starting up (stall-telemetry's window: until it has played 8 s, at
  // most 60 s) is not a verdict on the link, and nobody is watching the movie yet: the
  // cameras keep their quality through every episode change.
  if (h.starting) return 0;
  // A party copy plays from this browser's own disk, and a buffer that already reaches the end
  // of the item has nothing left to fetch: neither drains for want of network. Read as a drain
  // (ingest 0, ahead = the time left) they shed the cameras for the last ~2 min of every episode
  // played from a copy (telemetry 2026-10-20 05:32-05:34Z: pressure 1 under 120 s, 2 under 60 s).
  if (h.srcKind === 'copy' || h.toEnd) return 0;
  // Only a network-shaped stall counts. A stall right after a seek (the room's scrubs and
  // corrections seek everyone at once), at startup ('unknown': no ingest history yet) or with
  // data in hand ('not-network') says nothing about the link, and would otherwise turn every
  // camera off for minutes. Older telemetry without a kind counts as network.
  const netStall = !h.stallKind || h.stallKind === 'network-starved' || h.stallKind === 'transient';
  if (netStall && (h.stalled || (h.stalledAt && now - h.stalledAt < STALL_HOLD_MS))) return 3;
  if (piecesSafe(h)) return 0;
  if (!h.playing || h.ingestRate === null || h.ingestRate === undefined) return 0;
  // DirectPlay (a plain <video src>) paces its own download: a byte-sized read-ahead that a
  // high-bitrate scene shrinks to a few seconds while ingest reads 0.75-1.0x — healthy, and it
  // held one viewer's calls at 360p ~40% of the time (telemetry 2026-09-30: healthy DirectPlay sat
  // < 5 s ahead 67 times, < 2 s twice). There only a nearly-dry, still-draining buffer counts.
  if (h.srcKind === 'progressive') return h.ahead < 2 && h.ingestRate < 1.0 ? 2 : 0;
  if (h.ingestRate < 1.0) return h.ahead < 60 ? 2 : h.ahead < 120 ? 1 : 0;
  if (h.ahead < 20 && h.ingestRate < 1.5) return 1;
  return 0;
}

// The adaptation ceiling for a pressure level: the camera sheds first, audio last and never
// below the floor.
const FULL: Tier = { v: MAX.v, a: 2 };
const SHED: readonly Tier[] = [FULL, { v: 2, a: 2 }, { v: 1, a: 1 }, { v: 0, a: 0 }];
export function shedOrder(p: number): Tier {
  return SHED[Math.max(0, Math.min(3, p))] ?? FULL;
}

/** Where a link stands: its tiers, since when there has been room for more, and when this squeeze began. */
export interface Adapt extends Tier {
  calmSince: number | null;
  downAt: number | null;
}
export function initialAdapt(): Adapt {
  return { v: MAX.v, a: MAX.a, calmSince: null, downAt: null };
}
// What a new link assumes its receiver wants until their first caps arrive: the 720p movie
// ceiling. Assuming 1080p made every join and reconnect send 'full' and raise the camera for
// CAPTURE_HOLD_MS before the real ask came in.
export function initialPeerDown(): Tier {
  return { v: MOVIE_V, a: MAX.a };
}

// Down: straight to the ceiling. Up: after CALM_MS of continuous room under the ceiling.
// A short squeeze (the first drop came < BLIP_MS before the room did) returns to the ceiling
// in ONE step: one stall must not cost minutes of camera. A long one climbs back: audio in
// one step (it is tiny next to video), then video one rung per CALM_MS. Any drop restarts
// the clock. downAt = when this squeeze began (cleared back at full).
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
