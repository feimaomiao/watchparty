import { dict } from '../shared/dict.ts';
import { parseJson } from '../shared/json.ts';
import { roomSetting } from '../shared/room-settings.ts';
import { number, shape } from '../shared/shape.ts';
import type { Shaped } from '../shared/shape.ts';

export const SET_KEY = 'wp_room_set:',
  SET_ROOMS_MAX = 60;
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
const values = (x: unknown): Record<string, unknown> | undefined => (isObject(x) ? x : undefined);
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const readKept = shape({ v: values }, { at: number });

function roomSettings(ls: Store, id: string): Shaped<typeof readKept> | null {
  try {
    return readKept(parseJson(ls.getItem(SET_KEY + id))) ?? null;
  } catch {
    return null;
  }
}
export function roomSettingGet<D extends string | null>(
  ls: Store,
  id: string | null | undefined,
  k: string,
  d: D
): string | D {
  const v = id ? roomSettings(ls, id)?.v[k] : undefined;
  return typeof v === 'string' ? v : d;
}
export function roomSettingPut(
  ls: Store,
  id: string | null | undefined,
  k: string,
  v: string | null,
  now: number
): void {
  if (!id) return;
  const was = roomSettings(ls, id),
    s = was ?? { v: dict<string>() };
  if (v === null) delete s.v[k];
  else s.v[k] = String(v);
  keep(ls, id, s, now);
  if (!was) pruneRoomSettings(ls);
}
export function startRoomSettingsEmpty(ls: Store, id: string, now: number): void {
  keep(ls, id, { v: dict<string>() }, now);
  pruneRoomSettings(ls);
}
function keep(ls: Store, id: string, s: Shaped<typeof readKept>, now: number): void {
  s.at = now;
  try {
    ls.setItem(SET_KEY + id, JSON.stringify(s));
  } catch {}
}
function pruneRoomSettings(ls: Store): void {
  const all = [];
  try {
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k?.startsWith(SET_KEY)) all.push({ k, at: roomSettings(ls, k.slice(SET_KEY.length))?.at || 0 });
    }
    all.sort((a, b) => b.at - a.at);
    for (const x of all.slice(SET_ROOMS_MAX)) ls.removeItem(x.k);
  } catch {}
}
export function seedRoomSettings(
  ls: Store,
  id: string | null | undefined,
  created: number,
  since: number,
  now: number
): boolean {
  if (!id || roomSettings(ls, id) || !(since > 0) || (created > 0 && created * 1000 >= since)) return false;
  const v = dict<string>();
  try {
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && roomSetting(k)) v[k] = String(ls.getItem(k));
    }
    ls.setItem(SET_KEY + id, JSON.stringify({ at: now, v }));
  } catch {
    return false;
  }
  return Object.keys(v).length > 0;
}
