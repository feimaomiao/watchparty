export interface Store<T> {
  readonly get: () => T;
  readonly set: (change: Partial<T>) => void;
  readonly subscribe: (heard: () => void) => () => void;
}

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

export const same = <T>(was: T, now: T): T => (JSON.stringify(was) === JSON.stringify(now) ? was : now);

interface Keyed {
  readonly key: string | number;
}

export function keepRows<T extends Keyed>(was: readonly T[], now: readonly T[]): readonly T[] {
  const before = new Map(was.map(row => [row.key, row]));
  const rows = now.map(row => {
    const old = before.get(row.key);
    return old ? same(old, row) : row;
  });
  return rows.length === was.length && rows.every((row, i) => row === was[i]) ? was : rows;
}

/** A `pick` that makes a new object each time ends in "Minified React error #185", which doesn't say why. */
export function picked<T, P>(store: Readable<T>, pick: (now: T) => P): P {
  const part = pick(store.get());
  if (!Object.is(part, pick(store.get())))
    throw new Error('useStore: pick made something new. Take what the store holds, and make the rest with useMemo');
  return part;
}
