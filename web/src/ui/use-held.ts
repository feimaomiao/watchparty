import { useState } from 'react';

export function useHeld<T>(given: T) {
  const [held, hold] = useState<{ readonly was: T; readonly value: T } | null>(null);
  return {
    value: held ? held.value : given,
    was: held ? held.was : given,
    /** Something was done to it: nothing is held that has no keyboard (Safari gives a list it opens none). */
    set: (value: T) => held && hold({ ...held, value }),
    enter: () => hold({ was: given, value: given }),
    leave: () => hold(null)
  };
}
