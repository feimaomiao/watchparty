import { useState } from 'react';

/**
 * What a field shows: what it is given, and while it has the keyboard what it had then, or what was done to it since.
 * An open list, a slider being dragged and words being typed are left alone, whatever else changes.
 */
export function useHeld<T>(given: T) {
  const [held, hold] = useState<{ readonly was: T; readonly value: T } | null>(null);
  return {
    value: held ? held.value : given,
    /** What it had as the keyboard came. */
    was: held ? held.was : given,
    /** Something was done to it: nothing is held that has no keyboard (Safari gives a list it opens none). */
    set: (value: T) => held && hold({ ...held, value }),
    enter: () => hold({ was: given, value: given }),
    leave: () => hold(null)
  };
}
