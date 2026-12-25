// ---- video windows (Floating video): one per camera, remembered per person ----
import type { At, CamBox, View } from '../overlay/app.ts';
import { state } from '../overlay/page/core.ts';
import { NO_DRAG, contain, dragBox, floatView, savePos, savedPos } from '../overlay/page/float.ts';
import { FLOAT_MARGIN, floatPlace, floatWidth } from '../overlay/places.ts';
import { dict } from '../shared/dict.ts';
import { reportDisplaySize } from './display-size.ts';
import { hit } from './page.ts';
import { SELF, SPK } from './types.ts';
import type { Tile } from './types.ts';

export const boxOf = (key: string): CamBox | undefined => state.boxes[key];

interface BoxOptions {
  width?: number; // a first-timer's
  /** Where a first-timer goes: w x h in the area over the movie. */
  defaultAt(w: number, h: number, v: View): At;
}
// A reusable box: drag from anywhere but its controls, resize from the corner grip, placed
// by fractions of the area over the movie.
function makeBox(key: string, o: BoxOptions): CamBox {
  const el = document.createElement('div');
  el.className = 'wp-float wp-vbox wp-dark'; // .wp-float: movieVideo() skips videos inside
  el.setAttribute('data-box', key);
  const grip = document.createElement('div');
  grip.className = 'wp-box-size';
  grip.title = 'Drag to resize';
  el.appendChild(grip);
  contain(el);
  const prefKey = 'wp_box_' + key;
  function place(): void {
    if (el.classList.contains('wp-box--drag') || !el.parentNode) return;
    const v = floatView(),
      pos = savedPos(prefKey);
    const w = floatWidth(pos?.[2] || o.width || 320, v.w);
    el.style.width = w + 'px';
    const h = el.offsetHeight || Math.round((w * 9) / 16);
    const at = pos ? floatPlace(pos[0], pos[1], w, h, v.w, v.h, v.x0) : o.defaultAt(w, h, v);
    el.style.left = at.left + 'px';
    el.style.top = at.top + 'px';
    // resize grip on the side facing the middle, so it never sits against an edge
    el.classList.toggle('wp-box--grip-left', at.left + w / 2 > v.x0 + v.w / 2);
  }
  el.addEventListener('pointerdown', function (e) {
    const resize = e.target === grip;
    if (e.button !== 0 || (!resize && hit(e, NO_DRAG))) return;
    dragBox(
      e,
      el,
      { resize, left: el.classList.contains('wp-box--grip-left'), width: (w, room) => floatWidth(w, room) },
      function (q) {
        savePos(prefKey, el, Math.round(q.width));
        place();
        if (resize) reportDisplaySize(); // a bigger window may want a sharper picture
      }
    );
  });
  document.body.appendChild(el);
  return { key, el, grip, place };
}
// Window for a tile. People stack down the right of the movie (top-right first); your own
// camera starts bottom-left.
export function tileBox(t: Tile, index: number): CamBox {
  const self = t.key === SELF;
  return (state.boxes[t.key] ??= makeBox(self ? 'self' : 'peer:' + (t.user || t.key), {
    defaultAt(w, h, v) {
      const M = FLOAT_MARGIN;
      if (self) return { left: v.x0 + 16, top: Math.max(M, v.h - h - 110) };
      return { left: Math.max(v.x0 + M, v.x0 + v.w - w - 16), top: Math.min(v.h - h - M, 72 + index * (h + 12)) };
    }
  }));
}
export function dropBox(key: string): void {
  const bx = state.boxes[key];
  if (!bx) return;
  bx.el.remove();
  delete state.boxes[key];
}
export function dropAllBoxes(): void {
  for (const k of Object.keys(state.boxes)) dropBox(k);
  state.boxes = dict();
}
// Speaker view, Floating: ONE window holding the large picture and the strip (a grid inside).
export type SpeakerBox = CamBox & { inner: HTMLElement };
const hasGrid = (b: CamBox | undefined): b is SpeakerBox => !!b?.inner;
export function speakerBox(): SpeakerBox {
  const had = boxOf(SPK);
  if (hasGrid(had)) return had;
  const made = makeBox('speaker', {
    width: 480,
    // top-left of the movie: the pill and the per-person windows live on the right
    defaultAt: (_w, h, v) => ({
      left: v.x0 + 16,
      top: Math.min(Math.max(FLOAT_MARGIN, v.h - h - FLOAT_MARGIN), 72)
    })
  });
  made.el.classList.add('wp-vbox--speaker');
  const inner = document.createElement('div');
  inner.className = 'wp-call-grid wp-call-grid--speaker';
  made.el.insertBefore(inner, made.grip);
  const bx = { ...made, inner, fresh: true };
  state.boxes[SPK] = bx;
  return bx;
}
