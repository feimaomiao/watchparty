import { state } from '../overlay/page/core.ts';
import { dict } from '../shared/dict.ts';
import { V } from './state.ts';
import { SELF } from './types.ts';
import type { Tile } from './types.ts';

// Tell call.js how big the other people's pictures really are on screen, so they send no more
// than that (see tierForDisplay): the tallest visible remote picture in device pixels, any
// picture-in-picture window counts as full size, hidden video as nothing.
// Per person when call.js supports it: a camera outside this viewer's rotation (no tile) isn't
// sent at all; a tile tucked away (PiP / hidden) keeps the smallest live tier (1 px).
// A tile in the video tab (popOut) is measured in that window; while that tab is out of sight
// it counts as hidden.
function tileHeight(t: Tile): number {
  const d = t.el.ownerDocument,
    w = d.defaultView;
  if (!w || (d !== document && d.hidden) || !t.el.isConnected || !t.el.getClientRects().length) return 0;
  return t.el.getBoundingClientRect().height * (w.devicePixelRatio || 1);
}
export function reportDisplaySize(): void {
  const C = window.__wpCall;
  if (!C?.setDisplayHeights || !state.callSnap?.inCall) return;
  const per = dict<number>();
  for (const [id, t] of Object.entries(V.callTiles))
    if (id !== SELF) per[id] = t.pip ? Infinity : Math.max(1, tileHeight(t));
  C.setDisplayHeights(per);
}
