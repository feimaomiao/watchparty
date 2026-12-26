import type { KeyboardEvent } from 'react';
import { isIme } from './keys.ts';

type Keys = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey'>;
export const isPlain = (e: Keys): boolean => !e.altKey && !e.ctrlKey && !e.metaKey;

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

export function walk(e: KeyboardEvent<HTMLElement>, stops: string): void {
  const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0,
    all = [...e.currentTarget.querySelectorAll<HTMLElement>(stops)],
    to = all[all.findIndex(x => x === e.target) + by];
  if (!by || !to || !isPlain(e) || isIme(e)) return;
  e.preventDefault();
  to.focus();
}
