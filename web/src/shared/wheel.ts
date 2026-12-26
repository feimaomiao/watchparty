const STEP_PX = 40;

export function wheelSteps(acc: number, dy: number, mode: number): { steps: number; acc: number } {
  const px = dy * (mode === 1 ? 33 : mode === 2 ? 400 : 1);
  if (!px) return { steps: 0, acc };
  if (Math.abs(px) >= STEP_PX) return { steps: px < 0 ? 1 : -1, acc: 0 };
  const sum = acc * px > 0 ? acc + px : px;
  if (Math.abs(sum) >= STEP_PX) return { steps: sum < 0 ? 1 : -1, acc: 0 };
  return { steps: 0, acc: sum };
}
