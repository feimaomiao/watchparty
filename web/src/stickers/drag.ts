// A sticker under the pointer: from a cell of the tray onto the picture. All of it follows the pointer's own events,
// and nothing here waits for a view.
import type { StickerDrag } from '../overlay/app.ts';
import {
  STICKER_BASE,
  STICKER_BUDGET,
  STICKER_S_STEP,
  snapScale,
  stickerCost,
  stickerFrac
} from '../overlay/stickers.ts';
import { stickerFace, stickersUsed, type What } from './board.ts';
import { coolLeft } from './cooldown.ts';
import { dropSticker } from './drop.ts';
import { state } from './from-overlay.ts';
import { pictureRect } from './layer.ts';
import { K } from './state.ts';

/** What the preview says under it. used: what is on the board without it. */
export function costText(scale: number, used: number, coolMs: number): string {
  if (coolMs > 0) return 'wait ' + Math.ceil(coolMs / 1000) + ' s';
  const sum = used + stickerCost(scale);
  return (
    scale +
    '× · ' +
    Math.round(Math.min(sum, 99) * 100) / 100 +
    '/' +
    STICKER_BUDGET +
    (over(sum) ? ' · bumps oldest' : '')
  );
}
const over = (sum: number): boolean => sum > STICKER_BUDGET + 1e-9;

/** `e`: the pointer going down on the cell `btn`, of the sticker `what`. */
export function startStickDrag(e: PointerEvent, what: What, btn: HTMLElement): void {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  e.stopPropagation();
  const x0 = e.clientX,
    y0 = e.clientY;
  let ghost: { el: HTMLElement; cost: HTMLElement } | null = null,
    x = x0,
    y = y0;
  const drag: StickerDrag = { scale: 1, btn, cancel };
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
      cancel();
    }
  }
  function end(): void {
    btn.removeEventListener('pointermove', move);
    btn.removeEventListener('pointerup', up);
    btn.removeEventListener('pointercancel', cancel);
    document.removeEventListener('wheel', wheel, true);
    document.removeEventListener('keydown', key, true);
    ghost?.el.remove();
    state.stkDrag = null;
  }
  function cancel(): void {
    end();
  }
  function up(ev: PointerEvent): void {
    end();
    if (!ghost) return dropSticker(what, 0.5, 0.5, 1, null); // a plain click: centre, 1x
    const at = stickerFrac(pictureRect(), ev.clientX, ev.clientY);
    if (at) dropSticker(what, at.x, at.y, drag.scale, { x: ev.clientX, y: ev.clientY });
  }
  try {
    btn.setPointerCapture(e.pointerId);
  } catch {}
  btn.addEventListener('pointermove', move);
  btn.addEventListener('pointerup', up);
  btn.addEventListener('pointercancel', cancel);
  document.addEventListener('wheel', wheel, { capture: true, passive: false });
  document.addEventListener('keydown', key, true);
  e.preventDefault();
}
/** One taken away in the middle of its drag: its button is gone, and would never hear the pointer let go. */
export function dropLostDrag(): void {
  if (state.stkDrag && !state.stkDrag.btn.isConnected) state.stkDrag.cancel();
}
