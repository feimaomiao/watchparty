const LOOK_MS = 50,
  LOOKS = 20;
/**
 * Whether an element's volume is the device's alone, as on an iPhone and an iPad: a page may set one, and a moment later
 * it is 1 again (up to 55 ms on a simulator, and a busy phone takes longer). So a yes comes at once, a no after a second.
 * Only `muted` and Web Audio turn a sound down there.
 */
export async function volumeLocked(): Promise<boolean> {
  const el = new Audio();
  el.volume = 0.5;
  for (let i = 0; i < LOOKS; i++) {
    await new Promise(done => setTimeout(done, LOOK_MS));
    if (el.volume !== 0.5) return true;
  }
  return false;
}
/** Whether a level goes through Web Audio, as an element can't play it. */
export const needsGraph = (v: number, locked: boolean): boolean => v > 1 || (locked && v > 0 && v < 1);
