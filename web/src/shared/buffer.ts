// How much of the item a player has in hand.

/** The buffered range that holds position t, null when none does. */
export function rangeAt(buffered: TimeRanges, t: number): { start: number; end: number } | null {
  try {
    for (let i = 0; i < buffered.length; i++) {
      const start = buffered.start(i),
        end = buffered.end(i);
      // (0.25 s of slack: how browsers report a range that begins at a keyframe after the current position)
      if (start <= t + 0.25 && t < end) return { start, end };
    }
  } catch {}
  return null;
}

/** Seconds buffered ahead of position t, from a TimeRanges. */
export function bufferAhead(buffered: TimeRanges, t: number): number {
  const range = rangeAt(buffered, t);
  return range ? range.end - t : 0;
}

/**
 * A movie in pieces with less than this on disk ahead of the playhead, in seconds, is fetched at full speed, call or
 * no call: from there on the link is the movie's.
 */
export const PIECES_SAFE_S = 120;
