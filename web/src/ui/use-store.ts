import { useSyncExternalStore } from 'react';
import type { Store } from './store.ts';

/**
 * The part of a store a component shows. `pick` takes something out of it and makes nothing new: a new list or object
 * each time is a change each time, and React draws without end.
 */
export function useStore<T, P>(store: Pick<Store<T>, 'get' | 'subscribe'>, pick: (now: T) => P): P {
  return useSyncExternalStore(store.subscribe, () => pick(store.get()));
}
