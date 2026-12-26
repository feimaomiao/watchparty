import { flushSync } from 'react-dom';
import type { Store } from './store.ts';

export function draw<T extends object>(store: Store<T>, change: Partial<T>): boolean {
  const now = store.get();
  for (const key in change)
    if (!Object.is(change[key], now[key])) {
      flushSync(() => store.set(change));
      return true;
    }
  return false;
}

export const drawNow = (): void => flushSync(() => {});
