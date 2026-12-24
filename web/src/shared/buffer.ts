// How much of the item a player has in hand.

/** Seconds buffered ahead of position t, from a TimeRanges. */
export function bufferAhead(buffered: TimeRanges, t: number): number {
  try {
    for (let i = 0; i < buffered.length; i++) {
      // (0.25 s of slack: how browsers report a range that begins at a keyframe after the current position)
      if (buffered.start(i) <= t + 0.25 && t < buffered.end(i)) return Math.max(0, buffered.end(i) - t);
    }
  } catch {}
  return 0;
}

/**
 * A movie in pieces with less than this on disk ahead of the playhead, in seconds, is fetched at full speed, call or
 * no call: from there on the link is the movie's.
 */
export const PIECES_SAFE_S = 120;
