// The arrow keys in a list: which one a key goes to, and the focus put there.
import type { KeyboardEvent } from 'react';
import { isIme } from './keys.ts';

type Keys = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey'>;
/** Not one of the browser's own, as ⌘↑ or Alt+← is. */
export const isPlain = (e: Keys): boolean => !e.altKey && !e.ctrlKey && !e.metaKey;

/** Where a key goes from the i-th of n; `cols`: ↑ and ↓ go a row, not along. undefined: nowhere, it is not one of these. */
export function stepTo(key: string, i: number, n: number, cols = 1): number | undefined {
  const to = new Map([
    ['ArrowLeft', i - 1],
    ['ArrowRight', i + 1],
    ['ArrowUp', i - cols],
    ['ArrowDown', i + cols],
    ['Home', 0],
    ['End', n - 1]
  ]).get(key);
  return i < 0 || to === undefined ? undefined : Math.max(0, Math.min(n - 1, to));
}

/** For the onKeyDown of a list of links or buttons. `stops`: what the keys go through, in the page's order. */
export function walkList(e: KeyboardEvent<HTMLElement>, stops: string): void {
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>(stops)],
    to = stepTo(
      e.key,
      all.findIndex(x => x === e.target),
      all.length
    );
  if (to === undefined || !isPlain(e)) return;
  e.preventDefault();
  all[to]?.focus();
}

/** The same with a text field among them: ↓ and ↑ alone, as the other keys are the field's (an input method has those two). */
export function walk(e: KeyboardEvent<HTMLElement>, stops: string): void {
  const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0,
    all = [...e.currentTarget.querySelectorAll<HTMLElement>(stops)],
    to = all[all.findIndex(x => x === e.target) + by];
  if (!by || !to || !isPlain(e) || isIme(e)) return;
  e.preventDefault();
  to.focus();
}
