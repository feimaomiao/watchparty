// A room's id, who is in it, and the colors a viewer is offered.
import type { Present } from '../shared/protocol.gen.ts';

const ID_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789'; // no 0/o/1/l: read aloud or typed, it's unambiguous
export function newRoomId(rand = Math.random): string {
  let s = '';
  for (let i = 0; i < 10; i++) s += ID_CHARS.charAt(Math.floor(rand() * ID_CHARS.length) % ID_CHARS.length);
  return s;
}
export function roomIdFrom(pathname: string | null | undefined): string | null {
  return /\/room\/([a-z0-9]{6,32})\/?$/.exec(pathname || '')?.[1] ?? null;
}
// -- the viewer's own name and color, for the homepage's editor (home/you.tsx). These
// are chat-overlay.js's (its Settings > You), copied because the homepage doesn't load the overlay;
// a test checks the copies agree. --
// The colors offered: the overlay's named ones, once each (only the hex goes to the server).
const COLOR_SWATCHES: readonly (readonly [name: string, hex: string])[] = [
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
