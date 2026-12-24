const STEP_PX = 40;

/**
 * The mouse wheel over a volume slider: +1 louder (wheel up), -1 quieter, 0 not yet. One step per mouse notch (a big
 * delta); a trackpad's run of small deltas steps every STEP_PX, carried in `acc` (reset when the direction turns).
 * mode: the WheelEvent's deltaMode.
 */
export function wheelSteps(acc: number, dy: number, mode: number): { steps: number; acc: number } {
  const px = dy * (mode === 1 ? 33 : mode === 2 ? 400 : 1);
  if (!px) return { steps: 0, acc };
  if (Math.abs(px) >= STEP_PX) return { steps: px < 0 ? 1 : -1, acc: 0 };
  const sum = acc * px > 0 ? acc + px : px;
  if (Math.abs(sum) >= STEP_PX) return { steps: sum < 0 ? 1 : -1, acc: 0 };
  return { steps: 0, acc: sum };
}
