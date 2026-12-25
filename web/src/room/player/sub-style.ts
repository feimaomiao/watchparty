// How text subtitles look, for the whole room (its meta's subStyle).
// A control moved shows here at once, and goes to the room when it's let go of: the server's
// answer then sets it for everyone.
import { el } from '../dom.ts';
import { SUB_STYLE, subStyle, subStyleVars } from '../settings.ts';
import type { Look } from '../settings.ts';
import { say } from '../shown.ts';
import { R } from '../page/core.ts';
import { send } from '../page/wire.ts';

const BG_SHOWS = 75;
let set = SUB_STYLE, // the room's, or what was just sent to it
  held: Partial<Look> = {}; // what a hand is moving: the rest goes on following the room

function apply(): void {
  const box = el('wp-subbox'),
    look = { ...set, ...held };
  for (const [k, v] of Object.entries(subStyleVars(look))) box.style.setProperty('--wp-sub-' + k, String(v)); // ('' takes it off)
  box.classList.toggle('wp-boxed', look.opacity > 0);
  say(R.shown.bar, { look });
}
export function renderSubStyle(): void {
  set = subStyle(R.roomMeta);
  apply();
}
// a background picked while there is none: one that shows
const shows = (change: Partial<Look>): Partial<Look> =>
  change.bg !== undefined && !set.opacity ? { ...change, opacity: BG_SHOWS } : change;
/** What a hand moves, while it does. */
export function trySubStyle(change: Partial<Look>): void {
  held = shows(change);
  apply();
}
/** Let go of there: for everyone. */
export function setSubStyle(change: Partial<Look>): void {
  set = { ...set, ...shows(change) };
  held = {};
  apply();
  send({ type: 'room-meta', subStyle: set });
}
/** Let go of where it was. */
export function dropSubStyle(): void {
  held = {};
  apply();
}
export function resetSubStyle(): void {
  held = {};
  send({ type: 'room-meta', subStyle: null });
}
