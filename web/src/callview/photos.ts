// ---- call photos: the shutter on a tile, the saved file, the pop-ups ----
import type { PhotoOfMe } from '../call/types.ts';
import { O } from './from-overlay.ts';
import { callNotify } from './page.ts';
import { V } from './state.ts';
import type { Tile } from './types.ts';
import { noPhoto } from './words.ts';

/** Why a photo didn't come, from takePhoto's rejection (call-photos.ts PhotoError); '' when it doesn't say. */
const reasonOf = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'reason' in e && typeof e.reason === 'string' ? e.reason : '';

export function shootTile(t: Tile, shutter: HTMLButtonElement): void {
  const c = window.__wpCall;
  if (!c?.takePhoto || shutter.disabled) return;
  t.el.classList.remove('wp-tile--flash');
  void t.el.offsetWidth;
  t.el.classList.add('wp-tile--flash');
  setTimeout(() => t.el.classList.remove('wp-tile--flash'), 450);
  const who = t.label.textContent || 'them';
  c.takePhoto(t.key).then(
    function (shot) {
      const name = shot.name || who,
        url = savePhoto(shot.blob, O.photoFileName(name, new Date()));
      photoCard(url, 'Photo of ' + name + ' saved', shot.w + '×' + shot.h);
      callNotify('Photo of ' + name + ' saved (' + shot.w + '×' + shot.h + ')', 'photo_camera');
    },
    (e: unknown) => callNotify(noPhoto(who, reasonOf(e)), 'photo_camera')
  );
}
// Someone took a photo of me: I see what they got (the subject always knows).
export function onPhotoEvent(ev: PhotoOfMe): void {
  if (ev.kind !== 'of-me' || !ev.blob) return;
  photoCard(keepUrl(URL.createObjectURL(ev.blob)), ev.by + ' took a photo of you', ev.w + '×' + ev.h);
  callNotify(ev.by + ' took a photo of you', 'photo_camera');
}
// blob: URLs of this session's photos, newest last; the oldest are released past a dozen.
function keepUrl(url: string): string {
  V.shotUrls.push(url);
  for (const old of V.shotUrls.splice(0, V.shotUrls.length - 12)) URL.revokeObjectURL(old);
  return url;
}
function savePhoto(blob: Blob, filename: string): string {
  const url = keepUrl(URL.createObjectURL(blob)),
    a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  return url;
}
function shotBox(): HTMLElement {
  if (V.shotBox) return V.shotBox;
  const box = (V.shotBox = document.createElement('div'));
  box.className = 'wp-shots wp-dark';
  box.setAttribute('aria-live', 'polite');
  return document.body.appendChild(box);
}
function photoCard(url: string, text: string, sub: string): void {
  const box = shotBox(),
    card = document.createElement('div'),
    img = document.createElement('img'),
    txt = document.createElement('div');
  card.className = 'wp-shot';
  img.src = url;
  img.alt = text;
  img.title = 'Open the photo';
  img.addEventListener('click', () => window.open(url, '_blank'));
  txt.className = 'wp-shot-text';
  txt.textContent = text;
  const s2 = document.createElement('div');
  s2.className = 'wp-shot-sub';
  s2.textContent = sub;
  txt.appendChild(s2);
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'wp-shot-x';
  x.setAttribute('data-wp-icon', 'close');
  x.setAttribute('aria-label', 'Dismiss');
  x.addEventListener('click', () => card.remove());
  card.append(img, txt, x);
  box.appendChild(card);
  while (box.children.length > 3) box.firstChild?.remove();
  setTimeout(() => card.remove(), 8000);
}
