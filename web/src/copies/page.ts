import { mayBeMovie } from '../shared/movie-video.ts';
import { st } from './state.ts';

export function playerVideo(): HTMLVideoElement | null {
  for (const v of document.querySelectorAll('video'))
    if (!v.srcObject && (v.currentSrc || v.src) && mayBeMovie(v)) return v;
  return null;
}
export function isCopyUrl(u: string | null | undefined): boolean {
  const bare = (u || '').split('#')[0];
  return Object.values(st.urls).some(x => x.url === bare);
}

export function roomStreaming(): boolean {
  const v = playerVideo();
  return !!(v && !v.paused && !isCopyUrl(v.currentSrc || v.src));
}

const isVideo = (x: EventTarget | null): x is HTMLVideoElement => !!x && 'tagName' in x && x.tagName === 'VIDEO';
export function movieOf(e: Event): HTMLVideoElement | null {
  const v = e.target;
  return isVideo(v) && (v.currentSrc || v.src) && mayBeMovie(v) ? v : null;
}
export function videoOn(url: string): HTMLVideoElement | null {
  for (const v of document.querySelectorAll('video')) if ((v.currentSrc || v.src || '').split('#')[0] === url) return v;
  return null;
}

const listeners = new Set<() => void>();
export function onChange(heard: () => void): () => void {
  const once = () => heard();
  listeners.add(once);
  return () => void listeners.delete(once);
}
export function throwLater(e: unknown): void {
  setTimeout(() => {
    throw e;
  }, 0);
}
export function emit(): void {
  for (const f of [...listeners]) {
    try {
      f();
    } catch (e) {
      throwLater(e);
    }
  }
}
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string | null,
  text?: string | null
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
let toastT: number | undefined;
export function toast(msg: string, icon?: string): void {
  if (window.__wpNotice) {
    window.__wpNotice.show(msg, 'lc', icon);
    return;
  }
  const t = document.querySelector<HTMLElement>('.wp-lc-toast') ?? document.body.appendChild(el('div', 'wp-lc-toast'));
  t.textContent = msg;
  t.style.opacity = '1';
  clearTimeout(toastT);
  toastT = setTimeout(() => {
    t.style.opacity = '0';
  }, 5000);
}
