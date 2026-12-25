// Where the chat, the cameras and what floats go.
import type { At, Layout, LayoutPrefs, Mode } from './app.ts';

// ---- per-viewer layout (localStorage; never synced to the other viewers) ----
// Chat and video each pick Sidebar or Floating, independently:
//   chat  sidebar = the docked panel; float = a see-through box over the movie (in and out
//                   of calls). The chat can also be switched off during a call.
//   video sidebar = one column section per camera; float = one draggable window per camera.
// The sidebar docks on the side of the screen the chat button was last dragged to.
const modeOf = (kept: string | undefined): Mode => (kept === 'float' ? 'float' : 'sidebar');
export function effectiveLayout(prefs: Partial<LayoutPrefs> | null, inCall: boolean): Layout {
  const cm = modeOf(prefs?.chatMode);
  const vm = modeOf(prefs?.videoMode);
  const chat = !inCall || prefs?.chat !== false; // chat can only be off in a call
  // pure call: the cameras take the main screen (the stage) instead of the video layout, which
  // is kept for when it's switched off
  return {
    chat,
    chatMode: cm,
    videoMode: vm,
    chatFloat: chat && cm === 'float',
    pure: inCall && !!prefs?.pure
  };
}
// Positions are stored as fractions of the free space (0 = left/top edge, 1 = right/bottom
// edge) of the area over the movie (x0 = where it starts, past a left column), so a box
// keeps its corner through window resizes, fullscreen and the column moving sides.
export const FLOAT_MARGIN = 8;
export function floatPlace(
  fx: string | number,
  fy: string | number,
  w: number,
  h: number,
  vw: number,
  vh: number,
  x0 = 0
): At {
  const M = FLOAT_MARGIN,
    cl = (v: string | number): number => Math.min(1, Math.max(0, Number(v) || 0));
  return {
    left: Math.round(x0 + M + cl(fx) * Math.max(0, vw - w - 2 * M)),
    top: Math.round(M + cl(fy) * Math.max(0, vh - h - 2 * M))
  };
}
export function floatFrac(
  left: number,
  top: number,
  w: number,
  h: number,
  vw: number,
  vh: number,
  x0 = 0
): { fx: number; fy: number } {
  const M = FLOAT_MARGIN,
    fw = vw - w - 2 * M,
    fh = vh - h - 2 * M;
  const cl = (v: number): number => Math.min(1, Math.max(0, v));
  return { fx: fw > 0 ? cl((left - x0 - M) / fw) : 0, fy: fh > 0 ? cl((top - M) / fh) : 0 };
}
type Kept = string | number | undefined; // a size as it was kept: none, or not a number, is the default
export function chatWidth(w: Kept, vw: number): number {
  // 260 px up to half the window (640 px cap)
  const max = Math.max(260, Math.min(640, Math.round(vw * 0.5)));
  return Math.min(max, Math.max(260, Math.round(Number(w) || 340)));
}
export function chatHeight(h: Kept, room: number): number {
  // 200 px up to the room available
  return Math.max(200, Math.min(Math.max(200, Math.round(room)), Math.round(Number(h) || 420)));
}
export function floatWidth(w: Kept, vw: number): number {
  // 200 px up to 60% of the window (960 px cap)
  const max = Math.max(200, Math.min(960, Math.round(vw * 0.6)));
  return Math.min(max, Math.max(200, Math.round(Number(w) || 320)));
}
