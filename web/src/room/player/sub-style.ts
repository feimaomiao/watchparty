import { el } from '../dom.ts';
import { SUB_STYLE, subStyle, subStyleVars } from '../settings.ts';
import type { Look } from '../settings.ts';
import { say } from '../shown.ts';
import { R } from '../page/core.ts';
import { send } from '../page/wire.ts';

const BG_SHOWS = 75;
let set = SUB_STYLE,
  held: Partial<Look> = {};

function apply(): void {
  const box = el('wp-subbox'),
    look = { ...set, ...held };
  for (const [k, v] of Object.entries(subStyleVars(look))) box.style.setProperty('--wp-sub-' + k, String(v));
  box.classList.toggle('wp-boxed', look.opacity > 0);
  say(R.shown.bar, { look });
}
export function renderSubStyle(): void {
  set = subStyle(R.roomMeta);
  apply();
}
const shows = (change: Partial<Look>): Partial<Look> =>
  change.bg !== undefined && !set.opacity ? { ...change, opacity: BG_SHOWS } : change;
export function trySubStyle(change: Partial<Look>): void {
  held = shows(change);
  apply();
}
export function setSubStyle(change: Partial<Look>): void {
  set = { ...set, ...shows(change) };
  held = {};
  apply();
  send({ type: 'room-meta', subStyle: set });
}
export function dropSubStyle(): void {
  held = {};
  apply();
}
export function resetSubStyle(): void {
  held = {};
  send({ type: 'room-meta', subStyle: null });
}
