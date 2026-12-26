import { useSyncExternalStore } from 'react';
import { picked, type Readable } from './store.ts';

export function useStore<T, P>(store: Readable<T>, pick: (now: T) => P): P {
  return useSyncExternalStore(store.subscribe, () => picked(store, pick));
}
