import { flushSync } from 'react-dom';
import type { Store } from './store.ts';

/**
 * `change` is on the page when this returns: the next line may measure what shows it, or look there for what is new.
 * Nothing is drawn for what the store says already. True if there was something to draw.
 */
export function draw<T extends object>(store: Store<T>, change: Partial<T>): boolean {
  const now = store.get();
  for (const key in change)
    if (!Object.is(change[key], now[key])) {
      flushSync(() => store.set(change));
      return true;
    }
  return false;
}

/** Draws what the stores say now, not a moment later: for a script that gives the focus to what it has just shown. */
export const drawNow = (): void => flushSync(() => {});
