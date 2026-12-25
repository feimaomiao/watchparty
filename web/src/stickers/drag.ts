// A sticker under the pointer: from a cell of the tray onto the picture. All of it follows the pointer's own events, and
// nothing here waits for a view. They are heard at the document: a cell taken away in the middle of its drag hears no
// more of them, and the document is told that its capture is lost.
import type { StickerDrag } from '../overlay/app.ts';
import { state } from '../overlay/page/core.ts';
import { STICKER_BASE, STICKER_S_STEP, snapScale, stickerCost, stickerFrac } from '../overlay/stickers.ts';
import { stickerFace, stickersUsed, type What } from './board.ts';
import { coolLeft } from './cooldown.ts';
import { costText, over } from './cost.ts';
import { dropSticker } from './drop.ts';
import { pictureRect } from './layer.ts';
import { K } from './state.ts';

/** `e`: the pointer going down on `cell`, of the sticker `what`. */
export function startStickDrag(e: PointerEvent, what: What, cell: HTMLElement): void {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  e.stopPropagation();
  state.stkDrag?.cancel(); // (another finger's)
  const x0 = e.clientX,
    y0 = e.clientY;
  let ghost: { el: HTMLElement; cost: HTMLElement } | null = null,
    x = x0,
    y = y0;
  const drag: StickerDrag = { scale: 1, cancel: end };
  state.stkDrag = drag;

  function mkGhost(): { el: HTMLElement; cost: HTMLElement } {
    const el = document.createElement('div'),
      cost = document.createElement('span');
    el.className = 'wp-stk-ghost wp-dark';
    cost.className = 'wp-stk-cost';
    el.append(stickerFace(what), cost);
    document.body.appendChild(el);
    return { el, cost };
  }
  function paint(): void {
    if (!ghost) return;
    const { el, cost } = ghost,
      size = Math.max(24, (pictureRect()?.height ?? 640) * STICKER_BASE * drag.scale),
      used = stickersUsed(),
      cool = coolLeft(K.stkDrops, K.stkCoolUntil, Date.now());
    el.style.width = el.style.height = size + 'px';
    el.style.fontSize = size * 0.8 + 'px';
    el.style.left = x - size / 2 + 'px';
    el.style.top = y - size / 2 + 'px';
    el.classList.toggle('wp-stk-ghost--cool', cool > 0);
    el.classList.toggle('wp-stk-ghost--over', !cool && over(used + stickerCost(drag.scale)));
    cost.textContent = costText(drag.scale, used, cool);
  }
  function move(ev: PointerEvent): void {
    if (ev.pointerId !== e.pointerId) return;
    if (!ghost && Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 4) return;
    ghost ??= mkGhost();
    x = ev.clientX;
    y = ev.clientY;
    paint();
  }
  function resize(by: number): void {
    drag.scale = snapScale(drag.scale + by);
    paint();
  }
  function wheel(ev: WheelEvent): void {
    if (!ghost) return;
    ev.preventDefault();
    ev.stopPropagation();
    resize(ev.deltaY < 0 ? STICKER_S_STEP : -STICKER_S_STEP);
  }
  function key(ev: KeyboardEvent): void {
    if (!ghost) return;
    if (['+', '=', '-', '−'].includes(ev.key)) {
      ev.preventDefault();
      ev.stopPropagation();
      resize(ev.key === '-' || ev.key === '−' ? -STICKER_S_STEP : STICKER_S_STEP);
    } else if (ev.key === 'Escape') {
      ev.stopPropagation();
      end();
    }
  }
  function end(): void {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.removeEventListener('pointercancel', lost);
    document.removeEventListener('lostpointercapture', lost);
    document.removeEventListener('wheel', wheel, true);
    document.removeEventListener('keydown', key, true);
    ghost?.el.remove();
    state.stkDrag = null;
  }
  function lost(ev: PointerEvent): void {
    if (ev.pointerId === e.pointerId) end();
  }
  function up(ev: PointerEvent): void {
    if (ev.pointerId !== e.pointerId) return;
    end();
    if (!ghost) return dropSticker(what, 0.5, 0.5, 1, null); // a plain click: centre, 1x
    const at = stickerFrac(pictureRect(), ev.clientX, ev.clientY);
    if (at) dropSticker(what, at.x, at.y, drag.scale, { x: ev.clientX, y: ev.clientY });
  }
  try {
    cell.setPointerCapture(e.pointerId);
  } catch {}
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', lost);
  document.addEventListener('lostpointercapture', lost); // (after a pointerup too: nothing hears it any more then)
  document.addEventListener('wheel', wheel, { capture: true, passive: false });
  document.addEventListener('keydown', key, true);
  e.preventDefault();
}
