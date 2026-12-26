import { volumeLocked } from '../../shared/volume-lock.ts';

let locked: boolean | null = null,
  asked: Promise<boolean> | null = null;

export const isLocked = (): boolean | null => locked;
export function askLock(known: (locked: boolean) => void): void {
  asked ??= volumeLocked().then(is => (locked = is));
  asked.then(known, () => {});
}
