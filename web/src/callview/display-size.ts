import { state } from '../overlay/page/core.ts';
import { dict } from '../shared/dict.ts';
import { V } from './state.ts';
import { SELF } from './types.ts';
import type { Tile } from './types.ts';

const SMALLEST_LIVE_PX = 1;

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
    if (id !== SELF) per[id] = t.pip ? Infinity : Math.max(SMALLEST_LIVE_PX, tileHeight(t));
  C.setDisplayHeights(per);
}
