import { dict } from '../shared/dict.ts';
import { parseJson } from '../shared/json.ts';
import { roomSetting } from '../shared/room-settings.ts';
import { number, shape } from '../shared/shape.ts';
import type { Shaped } from '../shared/shape.ts';

// -- a viewer's settings for a room: this browser's, and that room's only --
// Each room keeps its own (2026-11-24; before that every room in a browser shared one value of each):
// {at, v: {key: value}} under wp_room_set:<id>, by the keys those values had before. What's about the
// browser rather than the room stays shared: the sign-in, the volume, the storage copies may take
// (wp_lc_budget_gb: one disk), where they're saved and when watched ones go (wp_lc_store, wp_lc_clean,
// wp_lc_movie_days), and the tests' own knobs.
// Streaming only is the server's, per user per room (copy-pref).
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
  s.at = now;
  try {
    ls.setItem(SET_KEY + id, JSON.stringify(s));
  } catch {}
  if (!was) pruneRoomSettings(ls);
}
// the rooms set longest ago go past SET_ROOMS_MAX (a deleted room's own go when this page hears of it)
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
// A room from before its settings were its own starts with what this browser had for every room;
// one made since (created, s, after `since`, ms: when this browser first ran this) with the defaults.
// -> whether anything was taken over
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
