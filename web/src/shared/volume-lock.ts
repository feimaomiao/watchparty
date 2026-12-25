/**
 * Whether an element's volume is the device's alone, as on an iPhone and an iPad: a page may set one, and a moment later
 * it is 1 again. Only `muted` and Web Audio turn a sound down there.
 */
export async function volumeLocked(): Promise<boolean> {
  const el = new Audio();
  el.volume = 0.5;
  await new Promise(done => setTimeout(done, 100));
  return el.volume !== 0.5;
}
/** Whether a level goes through Web Audio, as an element can't play it. */
export const needsGraph = (v: number, locked: boolean): boolean => v > 1 || (locked && v > 0 && v < 1);
