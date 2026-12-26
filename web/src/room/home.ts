import { NAMED_COLORS } from '../shared/colors.ts';
import { ROOM_ID_CHARS, ROOM_ID_LEN, ROOM_ID_PATTERN } from '../shared/limits.gen.ts';
import type { Present } from '../shared/protocol.gen.ts';

const ROOM_PATH = new RegExp(`/room/(${ROOM_ID_PATTERN})/?$`);

export function newRoomId(rand = Math.random): string {
  let s = '';
  for (let i = 0; i < ROOM_ID_LEN; i++)
    s += ROOM_ID_CHARS.charAt(Math.floor(rand() * ROOM_ID_CHARS.length) % ROOM_ID_CHARS.length);
  return s;
}
export function roomIdFrom(pathname: string | null | undefined): string | null {
  return ROOM_PATH.exec(pathname || '')?.[1] ?? null;
}
export function colorSwatches(): { name: string; hex: string }[] {
  return NAMED_COLORS.map(([name, hex]) => ({ name, hex }));
}
export function whoOf(who: Present[] | null | undefined, names: string[] | null | undefined): Present[] {
  return Array.isArray(who) ? who : (names ?? []).map(n => ({ user: n, name: n, pic: '' }));
}
