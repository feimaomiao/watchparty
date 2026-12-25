// How text subtitles look, for the whole room (its meta's subStyle).
// A control moved shows here at once, and goes to the room when it's let go of: the server's
// answer then sets it for everyone.
import { el } from '../dom.ts';
import { subStyle, subStyleVars } from '../settings.ts';
import type { Look } from '../settings.ts';
import { say } from '../shown.ts';
import { R, send } from './from-room.ts';

const BG_SHOWS = 75;
let draft = false; // a control is being moved: a frame from the room meanwhile doesn't pull it from under the hand

function apply(look: Look): void {
  const box = el('wp-subbox');
  for (const [k, v] of Object.entries(subStyleVars(look))) box.style.setProperty('--wp-sub-' + k, String(v)); // ('' takes it off)
  box.classList.toggle('wp-boxed', look.opacity > 0);
  say(R.shown.bar, { look });
}
export function renderSubStyle(): void {
  if (!draft) apply(subStyle(R.roomMeta));
}
/** What a hand moves, while it does. */
export function trySubStyle(change: Partial<Look>): void {
  draft = true;
  const look = { ...R.shown.bar.get().look, ...change };
  // a background picked while there is none: one that shows
  if (change.bg !== undefined && !look.opacity) look.opacity = BG_SHOWS;
  apply(subStyle({ subStyle: look }));
}
/** Let go of there: for everyone. */
export function setSubStyle(change: Partial<Look>): void {
  trySubStyle(change);
  draft = false;
  send({ type: 'room-meta', subStyle: R.shown.bar.get().look });
}
/** Let go of where it was. */
export function dropSubStyle(): void {
  if (!draft) return;
  draft = false;
  renderSubStyle();
}
export function resetSubStyle(): void {
  draft = false;
  send({ type: 'room-meta', subStyle: null });
}
