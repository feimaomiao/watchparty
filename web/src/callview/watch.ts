import type { PeerView } from '../call/view.ts';
import type { FrameCount, TileTrouble } from '../overlay/app.ts';

export interface Look {
  frames: FrameCount;
  n: number;
}

const HEAL_AFTER = 2;
export function judged(prev: Look, frames: FrameCount, flags: readonly TileTrouble[]): { look: Look; heal: boolean } {
  const n = flags.length ? prev.n + 1 : 0,
    heal = n >= HEAL_AFTER;
  return { look: { frames, n: heal ? 0 : n }, heal };
}

export const decoding = (pr: Pick<PeerView, 'inTier'>): boolean => (pr.inTier?.fps ?? 0) > 0;
export const videoArriving = (pr: Pick<PeerView, 'flowing' | 'inTier'>): boolean => pr.flowing && decoding(pr);
export const isLive = (pr: Pick<PeerView, 'hasVideo' | 'state' | 'inTier'>): boolean =>
  pr.hasVideo && pr.state === 'connected' && decoding(pr);

const SAY_AGAIN_MS = 60000;
export const sayAgain = (said: number | undefined, now: number): boolean => !said || now - said >= SAY_AGAIN_MS;
