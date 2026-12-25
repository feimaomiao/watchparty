// A row of cards that is seen a page at a time, and the keys that go along it.
import { clamp } from '../room/numbers.ts';

export interface Fit {
  readonly cols: number;
  readonly rows: number;
}
/** How many cards of at least `min` fit side by side, `gap` apart. */
export const fitOf = (width: number, min: number, gap: number, rows: number): Fit => ({
  cols: Math.max(1, Math.floor((width + gap) / (min + gap))),
  rows: Math.max(1, rows)
});

export interface Paging {
  readonly page: number;
  readonly pages: number;
  /** Cards a page. */
  readonly per: number;
}
/** The page that card `at` is on. */
export function pagingOf(count: number, { cols, rows }: Fit, at: number): Paging {
  const per = cols * rows,
    pages = Math.max(1, Math.ceil(count / per));
  return { per, pages, page: clamp(Math.floor(at / per), 0, pages - 1) };
}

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
  return i < 0 || to === undefined ? undefined : clamp(to, 0, n - 1);
}
