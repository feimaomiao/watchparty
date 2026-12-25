// ---- over the movie: stickers (drag an emote onto the picture) + message pop-ups ----
// One layer fitted to the PICTURE (contentRect of the movie <video>), under all our boxes.
import type { Box } from '../overlay/app.ts';
import { state } from '../overlay/page/core.ts';
import { prefGet } from '../overlay/page/prefs.ts';
import { contentRect, stickerBox } from '../overlay/stickers.ts';
import { host } from '../room/host.ts';
import { valuesOf } from '../shared/dict.ts';
import { movieVideo } from '../shared/movie-video.ts';
import { K, toasts } from './state.ts';

/** Whether what is over the picture is on: 'wp_fx_stickers', 'wp_fx_toasts'. */
export const fxPref = (key: string): boolean => prefGet(key, '1') !== '0';

export function ensureFx(): HTMLElement {
  if (state.fx) return state.fx;
  const f = document.createElement('div');
  f.className = 'wp-fx wp-dark';
  f.setAttribute('aria-hidden', 'true');
  f.innerHTML = '<div class="wp-stickers"></div><div class="wp-toasts"></div>';
  document.body.appendChild(f);
  state.fx = f;
  return f;
}
/** One of its two halves. */
export function fxPart(name: 'wp-stickers' | 'wp-toasts'): HTMLElement {
  const part = ensureFx().querySelector<HTMLElement>('.' + name);
  if (!part) throw new Error('no ' + name + ' over the picture');
  return part;
}

export function pictureRect(): Box | null {
  const v = movieVideo();
  if (!v) return hostPicture();
  const r = v.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return null;
  return contentRect(r, v.videoWidth, v.videoHeight);
}
// No movie: the page's own picture, if it has one (the party room's info view: __wpHost.picture()),
// so stickers land on the lobby too.
function hostPicture(): Box | null {
  const r = host().picture()?.getBoundingClientRect();
  return r && r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
}

const fxBusy = (): boolean => valuesOf(state.stickers).some(st => st.el) || toasts.get().toasts.length > 0;

// Re-fit the layer and everything on it; runs on resize/fullscreen, on every add, and every
// 500 ms while anything is showing (the player moves/resizes the video on its own).
export function placeFx(): void {
  const f = state.fx;
  if (!f) return;
  const r = pictureRect();
  if (!r) {
    f.style.display = 'none';
    return;
  }
  f.style.display = '';
  f.style.left = r.left + 'px';
  f.style.top = r.top + 'px';
  f.style.width = r.width + 'px';
  f.style.height = r.height + 'px';
  const local = { left: 0, top: 0, width: r.width, height: r.height };
  for (const st of valuesOf(state.stickers)) {
    if (!st.el) continue;
    const b = stickerBox(local, st.x ?? 0, st.y ?? 0, st.s ?? 1);
    st.el.style.left = b.left + 'px';
    st.el.style.top = b.top + 'px';
    st.el.style.width = st.el.style.height = b.size + 'px';
    st.el.style.fontSize = b.size * 0.8 + 'px';
  }
  fxPart('wp-toasts').style.bottom = Math.min(16, r.height * 0.7) + 'px';
}
export function fxLoop(): void {
  K.fxTimer ??= setInterval(function () {
    if (fxBusy()) return placeFx();
    clearInterval(K.fxTimer ?? undefined);
    K.fxTimer = null;
  }, 500);
}
