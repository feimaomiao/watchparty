// What the camera watchdog (watchdog.ts) decides, from what it sees. Pure.
import type { PeerView } from '../call/view.ts';

/** A tile at the last look: the frames painted by then, and how many looks in a row found something wrong. */
export interface Look {
  frames: number | null;
  n: number;
}

const HEAL_AFTER = 2; // looks in a row
/** This look's record, and whether it is time to heal: two bad ones in a row, after which it counts anew. */
export function judged(prev: Look, frames: number | null, flags: string[]): { look: Look; heal: boolean } {
  const n = flags.length ? prev.n + 1 : 0,
    heal = n >= HEAL_AFTER;
  return { look: { frames, n: heal ? 0 : n }, heal };
}

/** Frames of their picture arrive. */
export const decoding = (pr: Pick<PeerView, 'inTier'>): boolean => (pr.inTier?.fps ?? 0) > 0;
// Video plainly arriving (track unmuted, frames decoding). Telemetry for "the roster says
// camera off but its picture is arriving" (one candidate for 2026-10-05 22:25, no cameras on screen).
export const videoArriving = (pr: Pick<PeerView, 'flowing' | 'inTier'>): boolean => pr.flowing && decoding(pr);
/** A picture that should be moving on screen. */
export const isLive = (pr: Pick<PeerView, 'hasVideo' | 'state' | 'inTier'>): boolean =>
  pr.hasVideo && pr.state === 'connected' && decoding(pr);

const SAY_AGAIN_MS = 60000;
/** Whether telemetry hears of it: the same trouble of the same tile once a minute. */
export const sayAgain = (said: number | undefined, now: number): boolean => !said || now - said >= SAY_AGAIN_MS;
