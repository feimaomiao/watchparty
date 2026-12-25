// What only the stickers keep (K), for as long as the page is there.

import type { Token } from '../overlay/app.ts';
import { createStore } from '../ui/store.ts';

/** A place on the window, px. */
export interface Point {
  x: number;
  y: number;
}
interface Kept {
  /** The layer over the picture is fitted again and again while something is on it. */
  fxTimer: number | null;
  /** When this viewer's own last ones landed: three in ten seconds, and the server lets them wait. */
  stkDrops: number[];
  stkCoolUntil: number; // until then, says the server; 0: it said nothing
  stkLastAt: Point | null; // where the last one was dropped: what the server says of it stands there
}
export const K: Kept = { fxTimer: null, stkDrops: [], stkCoolUntil: 0, stkLastAt: null };

/** A message's pop-up: the message, as it was when it came. */
export interface Toast {
  readonly key: string;
  readonly out: boolean; // it is going
  readonly who: string;
  readonly color: string;
  readonly pic: string; // their picture, '' for none
  readonly replyTo: string; // whom it answers, '' for nobody
  readonly mention: boolean;
  readonly tokens: Token[];
  readonly names: string[]; // what calls this viewer
}
export const toasts = createStore<{ readonly toasts: readonly Toast[] }>({ toasts: [] });
