import { host } from '../room/host.ts';
import type { Host, Link } from '../room/host.ts';
import { valuesOf } from '../shared/dict.ts';
import { lsGet, lsSet } from '../shared/storage.ts';
import { SMALL_BPS, qualityPref } from './profile.ts';
import type { Level, Quality } from './profile.ts';
import { rollBytes } from './record.ts';
import { PART } from './sink.ts';
import type { ShareParams } from './spare.ts';
import { st } from './state.ts';

// a party room's setting is that room's alone (room.js keeps it); anything else, this browser's
function ofRoom(k: string): Host | null {
  const h = host();
  return h.roomSetting(k) ? h : null;
}
export function pref(k: string, d: string): string {
  const h = ofRoom(k);
  return h ? h.pref(k, d) : (lsGet(k) ?? d);
}
/** One that is a number: 0 where it isn't set (or is no number). */
const prefNumber = (k: string): number => +pref(k, '0') || 0;
export function setPref(k: string, v: string): void {
  const h = ofRoom(k);
  if (h) h.setPref(k, v);
  else lsSet(k, v);
}
export type StoreKind = 'folder' | 'browser';
export function storeKind(): StoreKind {
  return pref('wp_lc_store', 'browser') === 'folder' ? 'folder' : 'browser';
}
// Streaming only (off by default): no download of any kind starts (by hand, ahead, alongside a
// stream, the room's list), and no copy plays. The other settings are left as they were, for when
// it's turned off; copies already saved stay listed. Each user's own choice for that party room
// (room.js; not known until it has joined: nothing starts till then).
export function streamOnly(): boolean {
  return host().streamOnly() ?? true;
}
export function setStreamOnly(on: boolean): void {
  host().setStreamOnly(on); // (room.js calls prefChanged)
}
export function playCopies(): boolean {
  return !streamOnly() && pref('wp_lc_play', 'copy') !== 'stream';
}
// smaller parts for tests only (e2e_room's downloads, e2e_sim/downloads_bad_link.js)
export function partSize(): number {
  const n = prefNumber('wp_lc_partsize');
  return n >= 1048576 ? n : PART;
}
export function levelPick(): Level {
  return qualityPref(pref('wp_lc_quality', 'auto'));
}
// 'full' (the original) or 'small' (a level: smallBps)
export function quality(): Quality {
  return levelPick() === 0 ? 'full' : 'small';
}
// episodes kept downloaded ahead (wp_lc_ahead 0-9).
// 2 by default since 2026-10-28: on a ~5 Mbps link one copy takes most of an episode to come down,
// so with only the next one kept, any slow spell meant streaming it
const AHEAD_DEFAULT = 2;
export function ahead(): number {
  return streamOnly() ? 0 : aheadSet();
}
function aheadSet(): number {
  // (the setting itself, for the dialog)
  const v = pref('wp_lc_ahead', '');
  if (v === '') return AHEAD_DEFAULT;
  const n = Math.floor(+v);
  return n >= 0 && n <= 9 ? n : AHEAD_DEFAULT;
}
// also while streaming, when the stream can spare it (wp_lc_stream_share, on by default since
// 2026-11-14; shareTick). Off, a viewer who streamed one episode only got the next during pauses,
// so streamed that one too and never caught up (a viewer, Show A S2E9/E10: each copy cut by the play).
// room.js reads the same pref for its checkbox: keep the default the same there.
export function shareOn(): boolean {
  return pref('wp_lc_stream_share', 'on') !== 'off';
}
// What party copies may use (wp_lc_budget_gb, the copies dialog and the room's panel; 10 GB by
// default): all of this browser's, every party room's together (shared browser storage). A movie held in pieces (local-copy-roll.js) keeps as much of itself
// as the rest leaves, and downloading ahead stops short of it once the viewer has picked a size. Never more than ~80% of what the
// browser lets this site keep (navigator.storage.estimate, a folder store aside).
const BUDGET_GB_DEFAULT = 10,
  quota = { at: 0, bytes: 0 };
/** navigator.storage says how much this site may keep. */
export const canEstimate = (): boolean => !!navigator.storage?.estimate;
export function budgetSet(): number {
  const g = +pref('wp_lc_budget_gb', String(BUDGET_GB_DEFAULT));
  return g > 0 && g <= 100000 ? g : BUDGET_GB_DEFAULT;
}
export function budget(): number {
  const b = budgetSet() * 1073741824,
    now = Date.now();
  if (storeKind() === 'browser' && canEstimate() && now - quota.at > 60000) {
    quota.at = now;
    navigator.storage.estimate().then(
      e => {
        quota.bytes = e.quota ? e.quota * 0.8 : 0;
      },
      () => {}
    );
  }
  return storeKind() === 'browser' && quota.bytes > 0 ? Math.min(b, quota.bytes) : b;
}
// bytes the copies here hold: whole ones (as far as they got) and movies in pieces
export function usedBytes(): number {
  let t = 0;
  for (const r of valuesOf(st.idx?.copies))
    t += st.job?.itemId === r.itemId && st.job.sink ? st.job.sink.bytes() : r.bytes || 0;
  return t + rollHeld();
}
// bytes the movies in pieces hold (idx.rolls: local-copy-roll.js), whether or not that part is loaded
export function rollHeld(): number {
  let t = 0;
  for (const r of valuesOf(st.idx?.rolls)) t += rollBytes(r);
  return t;
}
// watched movies: deleted after wp_lc_movie_days (0, the default: kept)
export function movieMs(): number {
  const d = prefNumber('wp_lc_movie_days');
  return d > 0 ? d * 86400000 : 0;
}
// The level a capped copy of this item gets, bits/s: the one picked, else Auto's (room.js linkSummary:
// the highest the connection usually carries, at most 5 Mbps) -- except that an item with a copy or
// a movie in pieces begun keeps the level it began at: another level is another conversion, and
// its parts would be thrown away. wp_lc_cap: a lower one, for tests only (the throwaway's movies
// are ~1 Mbps).
export function smallBps(itemId: string): number {
  const n = prefNumber('wp_lc_cap');
  if (n >= 1e5) return n;
  const p = levelPick();
  if (p !== 'auto') return p || SMALL_BPS; // (0, the original: no cap is used)
  return keptLevel(itemId) || autoBps();
}
export function autoBps(): number {
  const lk = link();
  return lk && lk.auto > 0 ? lk.auto : SMALL_BPS;
}
// the connection to the server as this browser measured it (room.js linkSummary), or null
export function link(): Link | null {
  try {
    return host().link();
  } catch {
    return null;
  }
}
// the level a begun copy or movie in pieces of this item is at (0: none, or none recorded)
function keptLevel(itemId: string): number {
  const id = String(itemId || '').toLowerCase(),
    r = st.idx?.rolls[id],
    c = st.idx?.copies[id];
  return r?.level || r?.cap || (c && !c.complete && !c.stale && (c.level || c.cap)) || 0;
}
// A measurement of the connection (room.js linkSample), bits/s; only from what it alone held back
export function linkSample(bps: number, src: 'copy' | 'pieces'): void {
  try {
    host().linkSample(bps, src);
  } catch {}
}
// -- ahead while streaming (wp_lc_stream_share, on by default): the room's list's episodes (not the
// one this tab streams), one at a time, while shareGate says the stream can spare the connection -- checked
// every SHARE_EVERY_MS; a stall, a seek out of the bank or a new stream stops it at once (the
// committed parts stay: it resumes from them through the server's copy cache). A spell is
// reported to /telemetry (copyshare) so a party shows whether it helped or hurt.
export const SHARE = {
  calmMs: 60000,
  tailS: 3,
  startS: 400,
  stopS: 240,
  minStartS: 120,
  startFrac: 0.8,
  plateauMs: 90000,
  riseS: 2,
  fallS: 45,
  fallWindowMs: 60000,
  frac: 0.5,
  floorBps: 5e5,
  maxBps: 1e7
};
export function shareParams(): ShareParams {
  // (test-sized by tests/e2e_room/room.js)
  const calmMs = prefNumber('wp_lc_share_calm_ms');
  return {
    calmMs: calmMs > 0 ? calmMs : SHARE.calmMs,
    tailS: SHARE.tailS,
    startS: SHARE.startS,
    stopS: SHARE.stopS,
    minStartS: SHARE.minStartS,
    startFrac: SHARE.startFrac,
    plateauMs: SHARE.plateauMs,
    fallS: SHARE.fallS,
    frac: SHARE.frac,
    floorBps: SHARE.floorBps,
    maxBps: SHARE.maxBps
  };
}
export function cleanOn(): boolean {
  return pref('wp_lc_clean', 'on') !== 'off';
}
// Whole (Settings, Shows; New room): this viewer's pick for this movie in this room
// (wp_lc_whole:<id>): all of it comes down and stays, instead of as much as fits ahead of the room.
export function wantWhole(itemId: string): boolean {
  return pref('wp_lc_whole:' + String(itemId).toLowerCase(), '') === 'on';
}
