// ---- cameras glide to their new place (column or windows <-> half screen <-> pure call) ----
// What moves is a stand-in: a canvas over the page showing the tile's picture, frame by frame. The
// tile itself can't: the stage and the column both clip it, and moving its <video> blanks it until it
// is attached again. It is in its new place at once, see-through until the stand-in lands on it, so
// clicks, sizes and the watchdog read what's true.
import type { Box } from '../overlay/app.ts';
import { currentLayout } from '../overlay/page/prefs.ts';
import { flyBox } from '../overlay/stage.ts';
import { boxOf } from './boxes.ts';
import { FLY_MS, HIDE_MS, onScreen, setOff, step } from './flight.ts';
import type { CamPlace } from './flight.ts';
import { slotEl } from './stage.ts';
import { V } from './state.ts';
import { SELF } from './types.ts';
import type { Flight, Tile } from './types.ts';
import { popWin } from './video-tab.ts';

export function camPlace(): CamPlace {
  const lay = currentLayout();
  return popWin() ? 'tab' : lay.pure ? 'pure' : slotEl() ? 'slot' : lay.videoMode;
}
const boxFrom = (r: Box): Box => ({ left: r.left, top: r.top, width: r.width, height: r.height });
function flyDraw(t: Tile, f: Flight): boolean {
  const v = t.video,
    c = f.el;
  if (!(v.readyState >= 2 && v.videoWidth > 0)) return f.drawn; // (attaching again: the last picture stays)
  const w = Math.min(v.videoWidth, 1280),
    h = Math.round((w * v.videoHeight) / v.videoWidth);
  // as its tile shows it: a camera this viewer turned (data-turn), you as in a mirror
  const turn = Number(t.el.getAttribute('data-turn')) || 0,
    cw = turn % 180 ? h : w,
    ch = turn % 180 ? w : h;
  if (c.width !== cw || c.height !== ch) {
    c.width = cw;
    c.height = ch;
  }
  const g = c.getContext('2d');
  if (!g) return f.drawn;
  g.setTransform(1, 0, 0, 1, cw / 2, ch / 2);
  g.rotate((turn * Math.PI) / 180);
  if (t.key === SELF) g.scale(-1, 1);
  g.drawImage(v, -w / 2, -h / 2, w, h);
  f.drawn = true;
  return true;
}
export function flyEnd(t: Tile): void {
  const f = t.fly;
  if (!f) return;
  t.fly = null;
  cancelAnimationFrame(f.raf);
  f.hide?.cancel();
  f.el.remove();
}
function standIn(from: Box): Flight {
  const el = document.createElement('canvas');
  el.className = 'wp-fly';
  el.setAttribute('aria-hidden', 'true');
  return { el, raf: 0, hide: null, drawn: false, from, box: from, w: from.width, h: from.height };
}
// Before the layout changes: each camera on screen, with its picture and the box it is in. One still on
// its way sets off again from where it has got to.
export function flyFrom(place: CamPlace): Tile[] {
  const was = V.camPlace,
    out: Tile[] = [];
  V.camPlace = place;
  if (!was || was === place) return out;
  const still =
    was === 'tab' ||
    place === 'tab' ||
    document.hidden ||
    !('animate' in Element.prototype) ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const t of Object.values(V.callTiles)) {
    const seen = t.fly ? t.fly.box : t.el.getBoundingClientRect();
    if (still || t.pip) {
      flyEnd(t);
      continue;
    }
    const r = seen.width > 1 ? seen : t.box; // its old place is gone already: where it was last seen
    if (!r || !onScreen(r, innerWidth, innerHeight)) {
      flyEnd(t);
      continue;
    }
    const f = t.fly ?? standIn(boxFrom(r));
    if (!t.fly && !flyDraw(t, f)) continue; // no picture to carry
    cancelAnimationFrame(f.raf);
    f.from = f.box = boxFrom(r);
    t.fly = f;
    out.push(t);
  }
  return out;
}
// After it: each one glides to wherever its tile is now, read on every frame (a panel may still be
// sliding in, and the stage lays out again for its new size).
export function flyTo(list: Tile[]): void {
  // (you last, so on top: you're the small one over the stage)
  list.sort((a, b) => Number(a.key === SELF) - Number(b.key === SELF));
  for (const t of list) {
    const f = t.fly,
      to = t.el.getBoundingClientRect();
    if (!f || V.callTiles[t.key] !== t || t.pip || !(to.width > 1)) flyEnd(t);
    else fly(t, f, to);
  }
}
function fly(t: Tile, f: Flight, to: Box): void {
  f.hide?.cancel();
  // (it ends by itself, whatever happens to the rest: a camera is never left invisible)
  const hide = (f.hide = (boxOf(t.key)?.el ?? t.el).animate([{ opacity: 0 }, { opacity: 0 }], HIDE_MS));
  f.w = to.width;
  f.h = to.height;
  f.el.style.width = f.w + 'px';
  f.el.style.height = f.h + 'px';
  f.el.classList.toggle('wp-fly--self', t.key === SELF);
  let way = setOff(performance.now());
  f.el.style.opacity = '';
  flyPut(f, f.from);
  if (!f.el.isConnected) document.body.appendChild(f.el);
  const frame = function (): void {
    const now = step(way, performance.now(), t.video.readyState >= 2),
      r = t.el.getBoundingClientRect();
    way = now.way;
    if (t.pip || !t.el.isConnected || !(r.width > 1)) return flyEnd(t);
    flyDraw(t, f);
    flyPut(f, flyBox(f.from, r, way.at / FLY_MS));
    if (now.lands) hide.cancel(); // the tile shows, under it
    if (now.fade >= 1) return flyEnd(t);
    f.el.style.opacity = String(1 - now.fade);
    f.raf = requestAnimationFrame(frame);
  };
  f.raf = requestAnimationFrame(frame);
}
function flyPut(f: Flight, b: Box): void {
  f.box = b;
  f.el.style.transform =
    'translate(' + b.left + 'px,' + b.top + 'px) scale(' + b.width / f.w + ',' + b.height / f.h + ')';
}
// Where each camera is, for the next change (flyFrom: its place may be gone by then).
export function noteBoxes(): void {
  for (const t of Object.values(V.callTiles)) {
    const r = t.el.getBoundingClientRect();
    if (r.width > 1) t.box = r;
  }
}
