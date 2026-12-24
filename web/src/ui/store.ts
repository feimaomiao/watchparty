// What a view shows, held outside of it: a script changes it as things happen (an answer, a clock, another script),
// and the components that read it draw again (use-store.ts). No React in here.

export interface Store<T> {
  readonly get: () => T;
  /** A new value, or what of it changes. */
  readonly set: (change: Partial<T>) => void;
  /** Calls `heard` after every change, until what it returns is called. */
  readonly subscribe: (heard: () => void) => () => void;
}

/** What a view gets of it. */
export type Readable<T> = Pick<Store<T>, 'get' | 'subscribe'>;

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

/**
 * What `pick` takes out of a store. One that makes a new list or object each time is a change each time: React draws
 * again until it gives up, with an error that doesn't say why ("Minified React error #185"). This one does.
 */
export function picked<T, P>(store: Readable<T>, pick: (now: T) => P): P {
  const part = pick(store.get());
  if (!Object.is(part, pick(store.get())))
    throw new Error('useStore: pick made something new. Take what the store holds, and make the rest with useMemo');
  return part;
}
