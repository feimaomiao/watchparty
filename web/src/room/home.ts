// The homepage's rooms and pictures, and a room's id.
import type { Item } from '../shared/jellyfin.ts';
import type { Present, ShowWire } from '../shared/protocol.gen.ts';
import { clamp } from './numbers.ts';
import { ago, itemTitle } from './words.ts';

const ID_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789'; // no 0/o/1/l: read aloud or typed, it's unambiguous
export function newRoomId(rand = Math.random): string {
  let s = '';
  for (let i = 0; i < 10; i++) s += ID_CHARS.charAt(Math.floor(rand() * ID_CHARS.length) % ID_CHARS.length);
  return s;
}
export function roomIdFrom(pathname: string | null | undefined): string | null {
  return /\/room\/([a-z0-9]{6,32})\/?$/.exec(pathname || '')?.[1] ?? null;
}
// -- the viewer's own name and color, for the homepage's editor (room-home.js startProfile). These
// are chat-overlay.js's (its Settings > You), copied because the homepage doesn't load the overlay;
// a test checks the copies agree. --
// The colors offered: the overlay's named ones, once each (only the hex goes to the server).
const COLOR_SWATCHES: [name: string, hex: string][] = [
  ['red', '#ff4d4d'],
  ['orange', '#ff9f40'],
  ['yellow', '#ffd93d'],
  ['green', '#4caf50'],
  ['teal', '#1abc9c'],
  ['cyan', '#33d6e0'],
  ['blue', '#5b9cff'],
  ['purple', '#b07cff'],
  ['magenta', '#ff5cc8'],
  ['pink', '#ff8fc7'],
  ['brown', '#c08457'],
  ['white', '#ffffff'],
  ['gray', '#b0b4ba'],
  ['lime', '#9ccc65'],
  ['gold', '#ffca28']
];
export function colorSwatches(): { name: string; hex: string }[] {
  return COLOR_SWATCHES.map(([name, hex]) => ({ name, hex }));
}
// Who's in a room, each with whose the name is and their picture: the server's `who`, or (a server from
// before it) the names alone.
export function whoOf(who: Present[] | null | undefined, names: string[] | null | undefined): Present[] {
  return Array.isArray(who) ? who : (names ?? []).map(n => ({ user: n, name: n, pic: '' }));
}
// The square of a w x h picture that becomes an account picture: around (cx, cy), 1/zoom of its short
// side, kept inside it (so cx, cy come back moved when it would have stuck out).
export function cropSquare(
  w: number,
  h: number,
  zoom: number,
  x: number,
  y: number
): Record<'x' | 'y' | 'side' | 'cx' | 'cy', number> {
  const side = Math.min(w, h) / Math.max(1, zoom || 1),
    half = side / 2,
    cx = clamp(x, half, w - half),
    cy = clamp(y, half, h - half);
  return { x: cx - half, y: cy - half, side, cx, cy };
}
/** A room of the homepage's list. */
export interface Card {
  item?: string | null;
  phase?: string;
  shows?: ShowWire[];
  people: string[];
  active: number; // when it was last used, s
}
/** What Jellyfin has said of the items on it, by id: a plain object of room-home.js's. */
type Items = Readonly<Record<string, Item | null | undefined>>;

// what a room holds, by name: the item on, else its shows ('' while Jellyfin's names are still coming)
function roomOn(card: Card, items: Items): string {
  if (card.item && items[card.item]) return itemTitle(items[card.item]);
  const names = (card.shows ?? []).map(x => items[x.series || x.movie || '']?.Name).filter(Boolean);
  return names.length > 2 ? names.slice(0, 2).join(', ') + ' and ' + (names.length - 2) + ' more' : names.join(', ');
}
// the homepage list's line under a room's name: who's in it and what's on, or what it holds and when
// it was last used
export function cardLine(card: Card, items: Items, nowS: number): string {
  const on = card.item && items[card.item] ? itemTitle(items[card.item]) : '';
  if (card.people.length)
    return card.people.join(', ') + ' here' + (on ? (card.phase === 'playing' ? ' · watching ' : ' · on ') + on : '');
  const holds = roomOn(card, items) || (card.shows?.length ? '' : 'Nothing on yet');
  return (holds ? holds + ' · ' : '') + 'used ' + ago(nowS - card.active);
}
const HERO_DOING: ReadonlyMap<string, string> = new Map([
  ['playing', 'Watching '],
  ['paused', 'Paused on '],
  ['loading', 'Starting '],
  ['starting', 'Starting '],
  ['waiting', 'Starting ']
]);
// the homepage's featured room (room-home.js featureRoom), in sentences: what's on (the line under its
// name), and who's in it or when it was last used
export function heroLines(card: Card, items: Items, nowS: number): { live: boolean; who: string; on: string } {
  const on = card.item && items[card.item] ? itemTitle(items[card.item]) : '',
    ppl = card.people,
    live = ppl.length > 0;
  const names = ppl.length > 1 ? ppl.slice(0, -1).join(', ') + ' and ' + ppl[ppl.length - 1] : ppl[0];
  return {
    live,
    who: live
      ? names + (ppl.length > 1 ? ' are here' : ' is here')
      : 'No one here · last used ' + ago(nowS - card.active),
    on: on
      ? (!live ? 'Left off at ' : (HERO_DOING.get(card.phase ?? '') ?? 'On ')) + on
      : roomOn(card, items) || (card.shows?.length ? '' : 'Nothing on yet')
  };
}
