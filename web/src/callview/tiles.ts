// ---- tiles: one per camera (people, then you) ----
import { dict } from '../shared/dict.ts';
import { O, state } from './from-overlay.ts';
import { dropAllBoxes, dropBox } from './boxes.ts';
import { flyEnd } from './glide.ts';
import { reattach } from './page.ts';
import { shootTile } from './photos.ts';
import { V } from './state.ts';
import { SELF } from './types.ts';
import type { Tile } from './types.ts';

export function makeTile(key: string, self: boolean): Tile {
  const d = document,
    el = d.createElement('div');
  el.className = 'wp-tile' + (self ? ' wp-tile--self' : '');
  const v = d.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.autoplay = true; // audio plays from call.js, in the tab
  if (self) v.setAttribute('data-wp', 'callself');
  const label = d.createElement('span');
  label.className = 'wp-tile-name';
  const note = d.createElement('span');
  note.className = 'wp-tile-note';
  // the resize corner: shown only in the video tab, where the pictures are dragged (popDrag)
  const grip = d.createElement('span');
  grip.className = 'wp-tile-size';
  grip.title = 'Drag to resize';
  el.append(v, label, note, grip);
  const t: Tile = {
    key,
    el,
    video: v,
    label,
    note,
    buttons: null,
    pip: false,
    user: null,
    shownAt: 0,
    frames: null,
    rvfc: 0,
    popZ: 0,
    fly: null,
    box: null
  };
  armFrames(t);
  if (!self) t.buttons = addButtons(t);
  // In the browser's own picture-in-picture window the tile's box or section hides entirely,
  // and comes back when that window closes. Never moved or re-attached meanwhile: either
  // would end the picture-in-picture.
  v.addEventListener('enterpictureinpicture', function () {
    t.pip = true;
    O.relayout();
  });
  v.addEventListener('leavepictureinpicture', function () {
    t.pip = false;
    O.relayout();
  });
  return t;
}

interface ButtonLook {
  name: string; // data-wp
  cls?: string;
  icon?: string; // none: renderCall gives it one
  title?: string;
  label: string;
  hidden?: boolean;
}
function tileButton(t: Tile, look: ButtonLook, does: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'wp-tile-pip' + (look.cls ? ' ' + look.cls : '');
  b.setAttribute('data-wp', look.name);
  if (look.icon) b.setAttribute('data-wp-icon', look.icon);
  if (look.title) b.title = look.title;
  if (look.hidden) b.hidden = true;
  b.setAttribute('aria-label', look.label);
  b.addEventListener('click', does);
  return t.el.appendChild(b);
}
function addButtons(t: Tile): Tile['buttons'] {
  const who = (): string => t.user || t.key;
  // pin (always in this viewer's rotation) and, in Speaker view, keep-large
  const spot = tileButton(t, { name: 'spot', cls: 'wp-tile-spot', label: 'Keep large', hidden: true }, function () {
    state.camSpot = state.camSpot === who() ? null : who();
    O.relayout();
  });
  const pin = tileButton(t, { name: 'pin', cls: 'wp-tile-pin', icon: 'push_pin', label: 'Pin' }, function () {
    O.setCamPick(who(), O.camPicks()[who()] === 'pin' ? '' : 'pin');
  });
  // call photos: shown only while everyone in the call allows them (renderCall)
  const photo = 'Take a photo';
  const shot = tileButton(
    t,
    { name: 'shot', cls: 'wp-tile-shot', icon: 'photo_camera', title: photo, label: photo, hidden: true },
    () => shootTile(t, shot)
  );
  const pip = 'Picture-in-picture';
  tileButton(t, { name: 'pip', icon: 'picture_in_picture_alt', title: pip, label: pip }, function () {
    if (t.video.requestPictureInPicture) t.video.requestPictureInPicture().then(null, () => {});
  });
  // turn the picture a quarter clockwise (a sideways camera); only on this viewer's screen
  tileButton(
    t,
    {
      name: 'turn',
      cls: 'wp-tile-turn',
      icon: 'rotate_right',
      title: 'Rotate this camera (only for you)',
      label: 'Rotate this camera'
    },
    () => O.setCamTurn(who(), (O.camTurn(who()) + 90) % 360)
  );
  return { pin, spot, shot };
}
// Painted-frame counter for the watchdog (null where requestVideoFrameCallback is missing:
// then "stuck" is never judged). ONE callback per arm: it counts the next painted frame and
// stops; checkTiles re-arms every check. A callback re-armed on every frame of every tile (self
// view included) cost ~5x the main-thread time, for a number read once per POLL_MS.
export function armFrames(t: Tile): void {
  const v = t.video;
  if (!('requestVideoFrameCallback' in v)) {
    t.frames = null;
    return;
  }
  t.frames ??= 0;
  if (t.rvfc) v.cancelVideoFrameCallback(t.rvfc);
  t.rvfc = v.requestVideoFrameCallback(function () {
    t.rvfc = 0;
    t.frames = (t.frames ?? 0) + 1;
  });
}
export function dropTile(key: string): void {
  const t = V.callTiles[key];
  if (t) {
    if (t.video === document.pictureInPictureElement) document.exitPictureInPicture().then(null, () => {});
    flyEnd(t);
    t.video.srcObject = null;
    t.el.remove();
    delete V.callTiles[key];
    delete V.tileBad[key]; // checkTiles counts this tile's frames; the next one starts at 0
  }
  dropBox(key);
}
export function dropAllTiles(): void {
  for (const k of Object.keys(V.callTiles)) dropTile(k);
  dropAllBoxes();
}
// Put a tile in its place; only when that changed (a move pauses the video: re-attach it).
// before: what comes after it there, null for nothing; undefined: its order doesn't matter.
export function homeTile(t: Tile, parent: HTMLElement, before?: HTMLElement | null): void {
  if (t.pip) return; // never disturb a picture-in-picture video
  if (t.el.parentNode === parent && (before === undefined || t.el.nextSibling === before)) return;
  parent.insertBefore(t.el, before ?? null);
  reattach(t.video);
}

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
