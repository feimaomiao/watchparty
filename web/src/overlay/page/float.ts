import { wheelSteps } from '../../shared/wheel.ts';
import type { DragOptions, SavedPos, View } from '../app.ts';
import { state } from './core.ts';
import { within } from './find.ts';
import { prefGet, prefSet } from './prefs.ts';
import { FLOAT_MARGIN, floatFrac } from '../places.ts';

export function contain(el: HTMLElement, scrollSel?: string): void {
  for (const evt of ['keydown', 'keyup', 'keypress']) el.addEventListener(evt, e => e.stopPropagation());
  el.addEventListener(
    'wheel',
    function (e) {
      e.stopPropagation();
      if (!(scrollSel && within(e, scrollSel))) e.preventDefault();
    },
    { passive: false }
  );
}
const isSlider = (e: Element): e is HTMLInputElement => 'type' in e && e.type === 'range';
const carried = new WeakMap<HTMLInputElement, number>();
export function wheelRange(el: HTMLElement, sel: string): void {
  el.addEventListener(
    'wheel',
    function (e) {
      const r = within(e, sel);
      if (!r || !isSlider(r) || r.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      const w = wheelSteps(carried.get(r) ?? 0, e.deltaY || e.deltaX, e.deltaMode);
      carried.set(r, w.acc);
      if (!w.steps) return;
      const lo = +r.min || 0,
        hi = r.max === '' ? 100 : +r.max,
        v = Math.max(lo, Math.min(hi, +r.value + w.steps * (e.shiftKey ? 1 : 5)));
      if (String(v) === r.value) return;
      r.value = String(v);
      r.dispatchEvent(new Event('input', { bubbles: true }));
    },
    { passive: false }
  );
}
export const NO_DRAG = 'button, select, input, label, a, textarea, .wp-call-q';
export function dragBox(e: PointerEvent, el: HTMLElement, o: DragOptions, done: (rect: DOMRect) => void): void {
  e.stopPropagation();
  const r = el.getBoundingClientRect(),
    x0 = e.clientX,
    y0 = e.clientY;
  let moved = false;
  const M = FLOAT_MARGIN;
  function move(ev: PointerEvent): void {
    const dx = ev.clientX - x0,
      dy = ev.clientY - y0;
    if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    if (!moved) {
      moved = true;
      el.classList.add('wp-box--drag');
    }
    const v = o.view ? o.view() : floatView(),
      lo = v.x0 + M,
      hi = v.x0 + v.w - M;
    if (o.resize) {
      const to = o.left ? r.width - dx : r.width + dx,
        w = o.width ? o.width(to, v.w) : to;
      el.style.width = w + 'px';
      if (o.left) el.style.left = Math.max(lo, r.right - w) + 'px';
      if (o.height) el.style.height = o.height(r.height + dy, v.h - r.top - M) + 'px';
    } else {
      el.style.left = Math.min(hi - r.width, Math.max(lo, r.left + dx)) + 'px';
      el.style.top = Math.min(v.h - el.offsetHeight - M, Math.max(M, r.top + dy)) + 'px';
    }
  }
  function up(): void {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    el.classList.remove('wp-box--drag');
    if (moved) done(el.getBoundingClientRect());
  }
  try {
    el.setPointerCapture(e.pointerId);
  } catch {}
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  e.preventDefault();
}
export function columnWidth(): number {
  if (!document.body.classList.contains('wp-open')) return 0;
  const c = state.camcol,
    el = c?.classList.contains('wp-in-call') ? c : state.panel;
  return el ? el.getBoundingClientRect().width : 0;
}
export function floatView(): View {
  const c = columnWidth();
  return {
    x0: document.body.classList.contains('wp-side-left') ? c : 0,
    w: Math.max(0, window.innerWidth - c),
    h: window.innerHeight
  };
}
export function wholeView(): View {
  return { x0: 0, w: window.innerWidth, h: window.innerHeight };
}
export function savedPos(key: string): SavedPos | null {
  const [fx, fy, ...more] = (prefGet(key, null) ?? '').split(',');
  return fx && fy !== undefined ? [fx, fy, ...more] : null;
}
export function savePos(key: string, el: HTMLElement, more?: string | number): void {
  const q = el.getBoundingClientRect(),
    v = floatView();
  const fr = floatFrac(q.left, q.top, q.width, q.height, v.w, v.h, v.x0);
  prefSet(key, fr.fx.toFixed(4) + ',' + fr.fy.toFixed(4) + (more ? ',' + more : ''));
}
