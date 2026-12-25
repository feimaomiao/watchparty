// What this browser keeps: settings of the room it is in (kept.ts) or of every room, and how good its connection to
// the server was (link.ts).
import { parseJson } from '../../shared/json.ts';
import { roomSetting } from '../../shared/room-settings.ts';
import { lsGet, lsSet } from '../../shared/storage.ts';
import { R } from './core.ts';
import type { Host, Link } from '../host.ts';
import { roomSettingGet, roomSettingPut } from '../kept.ts';
import { linkAdd, linkStandIn, linkSummary, readSamples } from '../link.ts';
import type { Sample } from '../link.ts';

export function pref<D extends string | null>(k: string, d: D): string | D {
  try {
    return roomSetting(k) ? roomSettingGet(localStorage, R.roomId, k, d) : (lsGet(k) ?? d);
  } catch {
    return d;
  }
}
export function setPref(k: string, v: string | null): void {
  if (roomSetting(k)) setPrefOf(R.roomId, k, v);
  else lsSet(k, v);
}
export function setPrefOf(room: string | null, k: string, v: string | null): void {
  try {
    roomSettingPut(localStorage, room, k, v, Date.now());
  } catch {}
}
// a room made by this browser just now: its settings start empty (nothing to take over, whatever the clocks say)
export const freshRoom = (id: string): void => setPrefOf(id, 'wp_lc_ahead', null);

// the connection to the server (linkSummary): this browser's, every room's -- not a room setting
const LINK_KEY = 'wp_link';
const samples = (): Sample[] => readSamples(parseJson(lsGet(LINK_KEY))) ?? [];
// a measurement, bits/s; src: 'copy' (a download), 'pieces' (a movie in pieces), 'test' (the stream's)
export const linkSample: Host['linkSample'] = (bps, src) => {
  if (bps > 0) lsSet(LINK_KEY, JSON.stringify(linkAdd(samples(), { t: Date.now(), bps, src })));
};
export const link = (): Link => linkSummary(samples(), Date.now());
export const standIn = (): number => linkStandIn(samples(), Date.now());
