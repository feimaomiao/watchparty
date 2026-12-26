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

export function bufferAhead(buffered: TimeRanges, t: number): number {
  const range = rangeAt(buffered, t);
  return range ? range.end - t : 0;
}

export const PIECES_SAFE_S = 120;
