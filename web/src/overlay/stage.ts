// Pure call (spec 2026-10-10): the call takes the main screen.
import type { Box } from './app.ts';

// Where each camera goes on the stage, as rects inside it (W x H). Everyone: the grid whose
// 16:9 pictures come out biggest, centred, a short last row centred too. Speaker: the first
// camera as large as fits above a one-row strip of the others.
const STAGE_PAD = 12,
  STAGE_GAP = 8;
interface Grid {
  cols: number;
  rows: number;
  w: number;
  h: number;
}
function fitGrid(n: number, W: number, H: number, gap: number): Grid | null {
  let best: Grid | null = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const w = Math.min((W - gap * (cols - 1)) / cols, (((H - gap * (rows - 1)) / rows) * 16) / 9);
    if (w > 0 && (!best || w > best.w + 0.5)) best = { cols, rows, w, h: (w * 9) / 16 };
  }
  return best;
}
export function stageRects(n: number, W: number, H: number, speaker?: boolean): Box[] {
  const out: Box[] = [],
    P = STAGE_PAD,
    G = STAGE_GAP,
    iw = W - 2 * P,
    ih = H - 2 * P;
  if (!(n > 0) || iw <= 0 || ih <= 0) return out;
  const R = Math.round;
  const grid = function (count: number, x0: number, y0: number, aw: number, ah: number): void {
    const g = fitGrid(count, aw, ah, G);
    if (!g) return;
    const tw = g.cols * g.w + (g.cols - 1) * G,
      th = g.rows * g.h + (g.rows - 1) * G;
    const left = x0 + (aw - tw) / 2,
      top = y0 + (ah - th) / 2;
    for (let k = 0; k < count; k++) {
      const r = Math.floor(k / g.cols),
        c = k % g.cols;
      const inRow = r === g.rows - 1 ? count - r * g.cols : g.cols;
      const rowLeft = left + (tw - (inRow * g.w + (inRow - 1) * G)) / 2;
      out.push({ left: R(rowLeft + c * (g.w + G)), top: R(top + r * (g.h + G)), width: R(g.w), height: R(g.h) });
    }
  };
  if (!speaker || n === 1) {
    grid(n, P, P, iw, ih);
    return out;
  }
  const stripH = Math.max(72, Math.min(200, R(ih * 0.2)));
  grid(1, P, P, iw, ih - stripH - G);
  const sw = Math.min((stripH * 16) / 9, (iw - G * (n - 2)) / (n - 1)),
    sh = (sw * 9) / 16;
  const x = P + (iw - ((n - 1) * sw + (n - 2) * G)) / 2,
    y = P + ih - stripH + (stripH - sh) / 2;
  for (let i = 1; i < n; i++) out.push({ left: R(x + (i - 1) * (sw + G)), top: R(y), width: R(sw), height: R(sh) });
  return out;
}
// A camera on its way from one place to another (overlay-call.js flyTiles): its box p (0..1) of the
// way, quick at first and easing in.
export function flyBox(from: Box, to: Box, p: number): Box {
  const e = 1 - Math.pow(1 - Math.min(1, Math.max(0, p)), 3),
    at = (k: keyof Box): number => from[k] + (to[k] - from[k]) * e;
  return { left: at('left'), top: at('top'), width: at('width'), height: at('height') };
}
