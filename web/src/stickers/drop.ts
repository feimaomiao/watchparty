import { drawDock } from '../callview/dock.ts';
import { gifAsk } from '../overlay/gifs.ts';
import { state } from '../overlay/page/core.ts';
import { noteRecent } from '../overlay/page/recent.ts';
import { snapScale } from '../overlay/stickers.ts';
import { lookUp } from '../shared/dict.ts';
import type { StickerNoOut } from '../shared/protocol.gen.ts';
import type { What } from './board.ts';
import { pictureRect } from './layer.ts';
import { K, type Point } from './state.ts';

export function dropSticker(what: What, x: number, y: number, scale: number, at: Point | null): void {
  if (!pictureRect()) return stickNote('Nothing playing to stick it on', at);
  if (state.ws?.readyState !== 1) return stickNote('Not connected', at);
  const m = { type: 'sticker', x, y, s: snapScale(scale) };
  if ('e' in what && lookUp(state.emoteMap, what.e)) noteRecent(what.e);
  K.stkLastAt = at;
  state.ws.send(JSON.stringify({ ...m, ...('gif' in what ? { gif: gifAsk(what.gif) } : what) }));
}
function stickNote(text: string, at: Point | null): void {
  const n = document.createElement('div');
  n.className = 'wp-stk-note wp-dark';
  n.textContent = text;
  document.body.appendChild(n);
  const r = pictureRect() ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight },
    { x, y } = at ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  n.style.left = Math.max(8, Math.min(window.innerWidth - n.offsetWidth - 8, x - n.offsetWidth / 2)) + 'px';
  n.style.top = Math.max(8, y - n.offsetHeight / 2) + 'px';
  setTimeout(() => n.remove(), 2200);
}
export function onStickerNo(m: StickerNoOut): void {
  if (m.reason === 'cooldown') {
    const wait = m.retry_ms || 0;
    K.stkCoolUntil = Date.now() + wait;
    countDown();
    stickNote('Cooling down — ' + Math.ceil(wait / 1000) + ' s', K.stkLastAt);
  } else if (m.reason === 'full') stickNote('Screen full — try smaller', K.stkLastAt);
  else stickNote("Can't stick that", K.stkLastAt);
}
function countDown(): void {
  const left = K.stkCoolUntil - Date.now();
  drawDock({ cool: Math.max(0, Math.ceil(left / 1000)) });
  if (left > 0) setTimeout(countDown, Math.min(1000, left));
}
