// ---- call photos: the shutter on a tile, the saved file, the pop-ups ----
import type { PhotoOfMe } from '../call/types.ts';
import { O } from './from-overlay.ts';
import { mountShots } from './mount.tsx';
import { callNotify } from './page.ts';
import { addShot } from './shots.ts';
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
function photoCard(url: string, text: string, size: string): void {
  mountShots();
  addShot(url, text, size);
}
