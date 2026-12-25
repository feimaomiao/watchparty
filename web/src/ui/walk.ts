// The arrow keys in a list of buttons: ↓ and ↑ go to the next one and the one before.
import type { KeyboardEvent } from 'react';

/** For the onKeyDown of what holds them. `stops`: what they go through, in the page's order. */
export function walk(e: KeyboardEvent<HTMLElement>, stops: string): void {
  const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0,
    all = [...e.currentTarget.querySelectorAll<HTMLElement>(stops)],
    to = all[all.findIndex(x => x === e.target) + by];
  if (!by || !to) return;
  e.preventDefault();
  to.focus();
}
