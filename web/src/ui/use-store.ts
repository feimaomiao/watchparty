import { useSyncExternalStore } from 'react';
import { picked, type Readable } from './store.ts';

/**
 * The part of a store a component shows. `pick` takes something out of it and makes nothing new (it throws if it does):
 * a list made of what is there is a useMemo() over what was picked.
 */
export function useStore<T, P>(store: Readable<T>, pick: (now: T) => P): P {
  return useSyncExternalStore(store.subscribe, () => picked(store, pick));
}
