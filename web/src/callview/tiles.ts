import { relayout } from '../overlay/page/asks.ts';
import { state } from '../overlay/page/core.ts';
import { camPicks, camTurn, setCamPick, setCamTurn } from '../overlay/page/prefs.ts';
import { dropAllBoxes, dropBox } from './boxes.ts';
import { flyEnd } from './glide.ts';
import { reattach } from './page.ts';
import { shootTile } from './photos.ts';
import { V } from './state.ts';
import type { Tile } from './types.ts';

export function makeTile(key: string, self: boolean): Tile {
  const d = document,
    el = d.createElement('div');
  el.className = 'wp-tile' + (self ? ' wp-tile--self' : '');
  const v = d.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.autoplay = true;
  if (self) v.setAttribute('data-wp', 'callself');
  const label = d.createElement('span');
  label.className = 'wp-tile-name';
  const note = d.createElement('span');
  note.className = 'wp-tile-note';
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
    frames: 'uncounted',
    rvfc: 0,
    popZ: 0,
    fly: null,
    box: null
  };
  armFrames(t);
  if (!self) t.buttons = addButtons(t);
  // Never moved or re-attached while in picture-in-picture: either would end it.
  v.addEventListener('enterpictureinpicture', function () {
    t.pip = true;
    relayout();
  });
  v.addEventListener('leavepictureinpicture', function () {
    t.pip = false;
    relayout();
  });
  return t;
}

interface ButtonLook {
  name: string;
  cls?: string;
  icon?: string;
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
  const spot = tileButton(t, { name: 'spot', cls: 'wp-tile-spot', label: 'Keep large', hidden: true }, function () {
    state.camSpot = state.camSpot === who() ? null : who();
    relayout();
  });
  const pin = tileButton(t, { name: 'pin', cls: 'wp-tile-pin', icon: 'push_pin', label: 'Pin' }, function () {
    setCamPick(who(), camPicks()[who()] === 'pin' ? '' : 'pin');
  });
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
  tileButton(
    t,
    {
      name: 'turn',
      cls: 'wp-tile-turn',
      icon: 'rotate_right',
      title: 'Rotate this camera (only for you)',
      label: 'Rotate this camera'
    },
    () => setCamTurn(who(), (camTurn(who()) + 90) % 360)
  );
  return { pin, spot, shot };
}
// One requestVideoFrameCallback per arm: re-arming on every frame of every tile cost ~5x the main-thread time.
export function armFrames(t: Tile): void {
  const v = t.video;
  if (!('requestVideoFrameCallback' in v)) {
    t.frames = 'uncounted';
    return;
  }
  if (t.frames === 'uncounted') t.frames = 0;
  if (t.rvfc) v.cancelVideoFrameCallback(t.rvfc);
  t.rvfc = v.requestVideoFrameCallback(function () {
    t.rvfc = 0;
    t.frames = t.frames === 'uncounted' ? 1 : t.frames + 1;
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
    delete V.tileBad[key];
  }
  dropBox(key);
}
export function dropAllTiles(): void {
  for (const k of Object.keys(V.callTiles)) dropTile(k);
  dropAllBoxes();
}
export function homeTile(t: Tile, parent: HTMLElement, before?: HTMLElement | null): void {
  if (t.pip) return;
  if (t.el.parentNode === parent && (before === undefined || t.el.nextSibling === before)) return;
  parent.insertBefore(t.el, before ?? null);
  reattach(t.video);
}
