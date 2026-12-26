import type { Present } from '../shared/protocol.gen.ts';

const ID_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';
export function newRoomId(rand = Math.random): string {
  let s = '';
  for (let i = 0; i < 10; i++) s += ID_CHARS.charAt(Math.floor(rand() * ID_CHARS.length) % ID_CHARS.length);
  return s;
}
export function roomIdFrom(pathname: string | null | undefined): string | null {
  return /\/room\/([a-z0-9]{6,32})\/?$/.exec(pathname || '')?.[1] ?? null;
}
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
export function whoOf(who: Present[] | null | undefined, names: string[] | null | undefined): Present[] {
  return Array.isArray(who) ? who : (names ?? []).map(n => ({ user: n, name: n, pic: '' }));
}
