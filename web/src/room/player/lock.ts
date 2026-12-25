// Whether an element's volume is the device's alone here (shared/volume-lock.ts), asked once for the whole page.
import { volumeLocked } from '../../shared/volume-lock.ts';

let locked: boolean | null = null,
  asked: Promise<boolean> | null = null;

/** null: not known yet. */
export const isLocked = (): boolean | null => locked;
/** `known` hears it once. */
export function askLock(known: (locked: boolean) => void): void {
  asked ??= volumeLocked().then(is => (locked = is));
  asked.then(known, () => {});
}
