// The picture's last frame, held over the stage while another comes (the next episode, another track, a
// far jump): the new one fades in from it, or the title card does, where there was a cut to black.
import { el } from '../dom.ts';

const FRAME_OUT_MS = 500;
let held: HTMLCanvasElement | null = null;

/** Nothing drawn yet, and an earlier frame stays. */
export function holdFrame(v: HTMLVideoElement | undefined): void {
  if (!v || v.readyState < 2 || !v.videoWidth || !v.clientWidth) return;
  const k = Math.min(1, (v.clientWidth * Math.min(2, window.devicePixelRatio || 1)) / v.videoWidth),
    c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(v.videoWidth * k));
  c.height = Math.max(1, Math.round(v.videoHeight * k));
  c.className = 'wp-frame';
  c.setAttribute('aria-hidden', 'true');
  try {
    const drawn = c.getContext('2d');
    if (!drawn) return;
    drawn.drawImage(v, 0, 0, c.width, c.height);
  } catch {
    return;
  }
  held?.remove();
  held = c;
  el('wp-video').appendChild(c);
}
/** The new picture is here, or none is coming. */
export function dropFrame(): void {
  const c = held;
  if (!c) return;
  held = null;
  c.classList.add('wp-out');
  setTimeout(() => c.remove(), FRAME_OUT_MS);
}
