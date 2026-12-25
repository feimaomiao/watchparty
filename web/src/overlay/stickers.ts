// Stickers and message pop-ups over the movie: where, how big, how long.
import type { At, Box } from './app.ts';
import type { ChatMessage } from './messages.ts';

// Mirrors the server's numbers (watchparty_server.py STICKER_*): the server decides, these
// only drive the drag preview.
export const STICKER_BUDGET = 5,
  STICKER_S_MIN = 0.5,
  STICKER_S_MAX = 2,
  STICKER_S_STEP = 0.25;
export const STICKER_BASE = 0.1; // a 1x sticker is this fraction of the picture's height
export function snapScale(s: unknown): number {
  let v = Number(s);
  if (!isFinite(v)) return 1;
  v = Math.round(v / STICKER_S_STEP) * STICKER_S_STEP;
  return Math.min(STICKER_S_MAX, Math.max(STICKER_S_MIN, v));
}
export function stickerCost(s: number): number {
  return s * s;
}
// The picture inside a <video> box (object-fit: contain letterboxes it), so a sticker sits
// on the same spot of the PICTURE on every screen shape. vw/vh 0 (not loaded) = the box.
export function contentRect(r: Box, vw: number, vh: number): Box {
  if (!(vw > 0 && vh > 0 && r.width > 0 && r.height > 0))
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  const k = Math.min(r.width / vw, r.height / vh),
    w = vw * k,
    h = vh * k;
  return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
}
// Sticker centre (x, y in 0..1 of the picture) and scale -> its square box, kept inside.
export function stickerBox(rect: Box, x: number, y: number, s: number): At & { size: number } {
  const size = Math.max(8, rect.height * STICKER_BASE * s);
  let left = rect.left + x * rect.width - size / 2,
    top = rect.top + y * rect.height - size / 2;
  left = Math.min(rect.left + rect.width - size, Math.max(rect.left, left));
  top = Math.min(rect.top + rect.height - size, Math.max(rect.top, top));
  return { left, top, size };
}
// A drop point (viewport px) -> {x, y} in 0..1 of the picture, or null when outside it.
export function stickerFrac(rect: Box | null, cx: number, cy: number): { x: number; y: number } | null {
  if (!rect || !(rect.width > 0 && rect.height > 0)) return null;
  const x = (cx - rect.left) / rect.width,
    y = (cy - rect.top) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
}
export function toastDurationMs(text: string | null | undefined): number {
  return Math.min(9000, 4000 + 40 * (text ?? '').length);
}
export function toastShouldShow(m: Pick<ChatMessage, 'user' | 'text'>, me: string | null, replay?: boolean): boolean {
  return !replay && !!m.user && m.user !== me && !!(m.text ?? '').trim();
}
