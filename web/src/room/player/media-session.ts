// What the system shows of the item that plays (media keys, a headset, a lock screen), and what its buttons do.
import type { Player } from '../app.ts';
import { imageUrl, infoArt } from '../info.ts';
import { R } from '../page/core.ts';

export function setMediaSession({ info }: Player): void {
  if (!('mediaSession' in navigator) || !info) return;
  const on = navigator.mediaSession;
  try {
    const src = imageUrl(R.JF, infoArt(info).thumb, 512);
    on.metadata = new MediaMetadata({
      title: info.Name,
      artist: info.SeriesName || '',
      ...(src && { artwork: [{ src }] })
    });
    on.setActionHandler('play', () => R.mediaKey('play'));
    on.setActionHandler('pause', () => R.mediaKey('pause'));
    on.setActionHandler('seekbackward', () => R.seekRoom(R.curPos() - 10));
    on.setActionHandler('seekforward', () => R.seekRoom(R.curPos() + 10));
  } catch {}
  try {
    on.setActionHandler('nexttrack', () => R.playNext());
  } catch {} // (one that doesn't know it keeps the others)
}
