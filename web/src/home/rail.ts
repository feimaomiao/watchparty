import { clamp } from '../room/numbers.ts';

export interface Fit {
  readonly cols: number;
  readonly rows: number;
}
export const fitOf = (width: number, min: number, gap: number, rows: number): Fit => ({
  cols: Math.max(1, Math.floor((width + gap) / (min + gap))),
  rows: Math.max(1, rows)
});

export interface Paging {
  readonly page: number;
  readonly pages: number;
  readonly per: number;
}
export function pagingOf(count: number, { cols, rows }: Fit, at: number): Paging {
  const per = cols * rows,
    pages = Math.max(1, Math.ceil(count / per));
  return { per, pages, page: clamp(Math.floor(at / per), 0, pages - 1) };
}
