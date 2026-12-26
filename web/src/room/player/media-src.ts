import type { Player } from '../app.ts';
import { R } from '../page/core.ts';

export function setSrc(me: Player, v: HTMLVideoElement, url: string, cors = false): void {
  if (me.srcSet === url) {
    me.early = 'media';
    // (not a timer: a hidden tab's timers run once a second)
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
export function clearSrc(me: Player, v: HTMLVideoElement): void {
  if (!me.srcSet) return;
  me.srcSet = '';
  v.removeAttribute('src');
  v.removeAttribute('crossorigin');
  v.load();
}
