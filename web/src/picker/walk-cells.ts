// The arrow keys among the cells of a picker, and its tab stops: one a section, or Tab would go through 1500 emotes.
import type { KeyboardEvent } from 'react';
import { isPlain } from '../ui/walk.ts';

export const CELL_IS = 'button[data-slot="cell"]';

interface Place {
  readonly left: number;
  readonly top: number;
  readonly width: number;
}
const middle = (p: Place): number => p.left + p.width / 2;

/** The cell an arrow key goes to from the one at `at`: its place in the list, -1 for none. */
export function cellAt(places: readonly Place[], at: number, key: string): number {
  const from = places[at];
  if (!from) return -1;
  if (key === 'ArrowLeft') return at - 1;
  if (key === 'ArrowRight') return at + 1 < places.length ? at + 1 : -1;
  const by = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0,
    beyond = places.map((p, i) => ({ i, down: (p.top - from.top) * by, off: Math.abs(middle(p) - middle(from)) }));
  if (!by) return -1;
  // the nearest row that way (a row: cells at one height), and in it what is nearest across
  const row = Math.min(...beyond.map(p => p.down).filter(down => down > 1)),
    [next] = beyond.filter(p => Math.abs(p.down - row) <= 1).sort((a, b) => a.off - b.off);
  return next?.i ?? -1;
}

/** The cells of `root` that are on the screen, or would be with a scroll. */
function cellsOf(root: Element): { cell: HTMLElement; place: DOMRect }[] {
  return [...root.querySelectorAll<HTMLElement>(CELL_IS)]
    .map(cell => ({ cell, place: cell.getBoundingClientRect() }))
    .filter(({ place }) => place.width > 0);
}

/** For the onKeyDown of what holds the sections. `out`: up from the first row. */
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
  e.preventDefault(); // (nor does it scroll)
  if (to) to.cell.focus();
  else if (e.key === 'ArrowUp') out();
}
/** The first cell in `root`, for the arrow key that goes there from the search box. */
export function intoCells(e: KeyboardEvent<HTMLElement>, root: Element | null): void {
  const [first] = e.key === 'ArrowDown' && isPlain(e) && root ? cellsOf(root) : [];
  if (!first) return;
  e.preventDefault();
  first.cell.focus();
}

/** A section has one cell that Tab stops at: `had`, the one that had the focus last, or its first. */
export function keepStop(section: Element, had: HTMLElement | null): void {
  const at =
    had && section.contains(had) && !had.hidden ? had : section.querySelector<HTMLElement>(CELL_IS + ':not([hidden])');
  for (const was of section.querySelectorAll<HTMLElement>(CELL_IS + '[tabindex="0"]'))
    if (was !== at) was.tabIndex = -1;
  if (at) at.tabIndex = 0;
}
