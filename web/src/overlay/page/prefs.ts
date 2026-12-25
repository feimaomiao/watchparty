import { dict } from '../../shared/dict.ts';
import { parseJson } from '../../shared/json.ts';
import { number, text } from '../../shared/shape.ts';
import type { Reader } from '../../shared/shape.ts';
import { lsGet, lsSet } from '../../shared/storage.ts';
import type { Layout, LayoutPrefs } from '../app.ts';
import { effectiveLayout } from '../places.ts';
import { O, state } from './core.ts';

// ---- layout (see effectiveLayout): where the chat and the cameras go ----
export function prefGet(key: string, otherwise: string): string;
export function prefGet(key: string, otherwise: null): string | null;
export function prefGet(key: string, otherwise: string | null): string | null {
  return lsGet(key) ?? otherwise;
}
export const prefSet = (key: string, value: string): void => lsSet(key, value);

export function layoutPrefs(): LayoutPrefs {
  const mx = Number(prefGet('wp_cam_max', '4'));
  return {
    chatMode: prefGet('wp_chat_mode', 'sidebar'),
    videoMode: prefGet('wp_video_mode', 'sidebar'),
    chat: prefGet('wp_chat', '1') !== '0',
    self: prefGet('wp_selfview', '1') !== '0',
    view: prefGet('wp_video_view', 'everyone') === 'speaker' ? 'speaker' : 'everyone',
    camMax: CAM_MAX.includes(mx) ? mx : 4,
    pick: camPicks(),
    // pure call is the CALL's mode, not a per-viewer setting (10-10)
    pure: !!state.callSnap?.roomPure?.on
  };
}
/** What is kept by user name, of one kind. */
function perPerson<T>(key: string, one: Reader<T>): Record<string, T> {
  const kept = parseJson(lsGet(key)),
    all = dict<T>();
  if (typeof kept === 'object' && kept !== null)
    for (const [user, v] of Object.entries(kept)) {
      const got = one(v);
      if (got !== undefined) all[user] = got;
    }
  return all;
}
// How many cameras the rotation shows (0 = all) and per-person Pin / Hide, by user name.
export const CAM_MAX: readonly number[] = [1, 2, 3, 4, 6, 0];
export const camPicks = (): Record<string, string> => perPerson('wp_cam_pick', text);
export function setCamPick(user: string, v: string): void {
  const o = camPicks();
  if (v === 'pin' || v === 'hide') o[user] = v;
  else delete o[user];
  prefSet('wp_cam_pick', JSON.stringify(o));
  if (v === 'hide' && state.camSpot === user) state.camSpot = null;
  O.relayout();
}
// How far this viewer turned someone's picture, clockwise (0, 90, 180 or 270), by user name: for a
// camera that is mounted sideways or upside down. Only on this viewer's screen; nothing is sent.
const camTurns = (): Record<string, number> => perPerson('wp_cam_turn', number);
export function camTurn(user: string): number {
  const v = camTurns()[user];
  return v === 90 || v === 180 || v === 270 ? v : 0;
}
export function setCamTurn(user: string, deg: number): void {
  const o = camTurns();
  if (deg) o[user] = deg;
  else delete o[user];
  prefSet('wp_cam_turn', JSON.stringify(o));
  O.relayout();
}
export function currentLayout(): Layout {
  return effectiveLayout(layoutPrefs(), !!state.callSnap?.inCall);
}
// Messages count as seen only when the chat is on screen (see-through counts).
export function chatVisible(): boolean {
  return state.open && currentLayout().chat;
}
export function sidePref(): 'left' | 'right' {
  return prefGet('wp_side', 'right') === 'left' ? 'left' : 'right';
}

export function chatAlpha(): number {
  const a = Number(prefGet('wp_chat_alpha', '0.42'));
  return isFinite(a) ? Math.min(0.95, Math.max(0.1, a)) : 0.42;
}
export function applyChatAlpha(): void {
  document.body.style.setProperty('--wp-chat-alpha', String(chatAlpha()));
}
// The dock keeps out of the movie: gone dockIdleMs() after the mouse stops, back when it moves or
// a message arrives. One size whenever it shows (no small pill that grows on hover: at the right
// and bottom edges the growth had to go left/up and pulled the pill out from under the mouse).
// The delay (or never) is the viewer's pick in Settings > Hide these controls.
// Held up while it's in use (hovered, settings / Call menu open, keyboard focus in it, dragging,
// or the browser wants a click to enable call audio).
// Settings > Hide these controls: '3' / '10' = hide after that many seconds, '0' = never
export function dockIdleMs(): number {
  const v = prefGet('wp_dock_hide', '3');
  return v === '0' ? 0 : v === '10' ? 10000 : 3000;
}
