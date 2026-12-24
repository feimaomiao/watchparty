// What a view shows, held outside of it: a script changes it as things happen (an answer, a clock, another script),
// and the components that read it draw again (use-store.ts). No React in here.

export interface Store<T> {
  readonly get: () => T;
  /** A new value, or what of it changes. */
  readonly set: (change: Partial<T>) => void;
  /** Calls `heard` after every change, until what it returns is called. */
  readonly subscribe: (heard: () => void) => () => void;
}

export function createStore<T extends object>(first: T): Store<T> {
  let now = first;
  const all = new Set<() => void>();
  return {
    get: () => now,
    set(change) {
      now = { ...now, ...change };
      for (const heard of [...all]) heard();
    },
    subscribe(heard) {
      all.add(heard);
      return () => void all.delete(heard);
    }
  };
}
