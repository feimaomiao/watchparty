// What only the stickers keep (K), for as long as the page is there. The tests read it at state.stk.
import type { GifView } from '../overlay/app.ts';
import { O } from './from-overlay.ts';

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
  gifView: GifView | null; // the search, in the tray
}
export const K: Kept = { fxTimer: null, stkDrops: [], stkCoolUntil: 0, stkLastAt: null, gifView: null };
O.state.stk = K;
