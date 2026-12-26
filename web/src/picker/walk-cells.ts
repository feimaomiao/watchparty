import type { KeyboardEvent } from 'react';
import { isPlain } from '../ui/walk.ts';

export const CELL_IS = 'button[data-slot="cell"]';
export const NO_STOP = -1;

interface Place {
  readonly left: number;
  readonly top: number;
  readonly width: number;
}
const middle = (p: Place): number => p.left + p.width / 2;

export function cellAt(places: readonly Place[], at: number, key: string): number {
  const from = places[at];
  if (!from) return -1;
  if (key === 'ArrowLeft') return at - 1;
  if (key === 'ArrowRight') return at + 1 < places.length ? at + 1 : -1;
  const by = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0,
    beyond = places.map((p, i) => ({ i, down: (p.top - from.top) * by, off: Math.abs(middle(p) - middle(from)) }));
  if (!by) return -1;
  const row = Math.min(...beyond.map(p => p.down).filter(down => down > 1)),
    [next] = beyond.filter(p => Math.abs(p.down - row) <= 1).sort((a, b) => a.off - b.off);
  return next?.i ?? -1;
}

function cellsOf(root: Element): { cell: HTMLElement; place: DOMRect }[] {
  return [...root.querySelectorAll<HTMLElement>(CELL_IS)]
    .map(cell => ({ cell, place: cell.getBoundingClientRect() }))
    .filter(({ place }) => place.width > 0);
}

export function walkCells(e: KeyboardEvent<HTMLElement>, out: () => void): void {
  if (!/^Arrow/.test(e.key) || !isPlain(e)) return;
  const all = cellsOf(e.currentTarget),
    at = all.findIndex(({ cell }) => cell === e.target);
  if (at < 0) return;
  const to =
    all[
      cellAt(
        all.map(({ place }) => place),
        at,
        e.key
      )
    ];
  e.preventDefault();
  if (to) to.cell.focus();
  else if (e.key === 'ArrowUp') out();
}
export function intoCells(e: KeyboardEvent<HTMLElement>, root: Element | null): void {
  const [first] = e.key === 'ArrowDown' && isPlain(e) && root ? cellsOf(root) : [];
  if (!first) return;
  e.preventDefault();
  first.cell.focus();
}

export function keepStop(section: Element, had: HTMLElement | null): void {
  const at =
    had && section.contains(had) && !had.hidden ? had : section.querySelector<HTMLElement>(CELL_IS + ':not([hidden])');
  for (const was of section.querySelectorAll<HTMLElement>(CELL_IS + '[tabindex="0"]'))
    if (was !== at) was.tabIndex = NO_STOP;
  if (at) at.tabIndex = 0;
}
