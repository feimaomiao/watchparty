// The file a load's <video> plays.
import type { Player } from '../app.ts';
import { R } from '../page/core.ts';

/**
 * Sets it. A <video> loading that very file already (ahead.ts) keeps what it has, and says again what it said before
 * anyone listened. `cors`: Jellyfin's file, read by the volume boost (Jellyfin allows any origin).
 */
export function setSrc(me: Player, v: HTMLVideoElement, url: string, cors = false): void {
  if (me.srcSet === url) {
    me.early = 'media';
    // (not a timer: a hidden tab's run once a second, and the start's own then just missed the next)
    void Promise.resolve().then(() => {
      if (R.P === me && v.readyState >= 1 && !me.meta) v.dispatchEvent(new Event('loadedmetadata'));
      if (R.P === me && v.readyState >= 3 && !me.played) v.dispatchEvent(new Event('canplay'));
    });
    return;
  }
  clearSrc(me, v);
  if (cors) v.crossOrigin = 'anonymous';
  v.src = url;
}
/** Whatever it was loading ahead of time isn't what plays. */
export function clearSrc(me: Player, v: HTMLVideoElement): void {
  if (!me.srcSet) return;
  me.srcSet = '';
  v.removeAttribute('src');
  v.removeAttribute('crossorigin');
  v.load();
}
