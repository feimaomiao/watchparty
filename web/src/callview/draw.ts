// The call says something new once a second and at every word somebody speaks. What a view shows is in a store, and only
// what changed of it is drawn, before the next line: that one may measure the dock, or look for what is new on the page.
import { flushSync } from 'react-dom';
import type { Store } from '../ui/store.ts';

/** True if there was something to draw. */
export function draw<T extends object>(store: Store<T>, next: Partial<T>): boolean {
  const now = store.get();
  for (const key in next)
    if (!Object.is(next[key], now[key])) {
      flushSync(() => store.set(next));
      return true;
    }
  return false;
}

/** `was` again, if `now` says the same: a row or a list made anew is then no change. */
export const same = <T>(was: T, now: T): T => (JSON.stringify(was) === JSON.stringify(now) ? was : now);
