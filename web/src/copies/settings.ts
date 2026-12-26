import { host } from '../room/host.ts';
import type { Host, Link } from '../room/host.ts';
import { valuesOf } from '../shared/dict.ts';
import { GB } from '../shared/size.ts';
import { lsGet, lsSet } from '../shared/storage.ts';
import { SMALL_BPS } from '../shared/small-quality.ts';
import { qualityPref } from './profile.ts';
import type { Level, Quality } from './profile.ts';
import { rollBytes } from './record.ts';
import { PART } from './sink.ts';
import type { ShareParams } from './spare.ts';
import { st } from './state.ts';

function ofRoom(k: string): Host | null {
  const h = host();
  return h.roomSetting(k) ? h : null;
}
export function pref(k: string, d: string): string {
  const h = ofRoom(k);
  return h ? h.pref(k, d) : (lsGet(k) ?? d);
}
const prefNumber = (k: string): number => +pref(k, '0') || 0;
export function setPref(k: string, v: string): void {
  const h = ofRoom(k);
  if (h) h.setPref(k, v);
  else lsSet(k, v);
}
export const TEST_PREFS = {
  partSize: 'wp_lc_partsize',
  levelCap: 'wp_lc_cap',
  stallMs: 'wp_lc_stall_ms',
  shareCalmMs: 'wp_lc_share_calm_ms',
  roomQuietMs: 'wp_lc_room_quiet_ms'
} as const;
export type StoreKind = 'folder' | 'browser';
export function storeKind(): StoreKind {
  return pref('wp_lc_store', 'browser') === 'folder' ? 'folder' : 'browser';
}
export function streamOnly(): boolean {
  return host().streamOnly() ?? true;
}
export function setStreamOnly(on: boolean): void {
  host().setStreamOnly(on);
}
export function playCopies(): boolean {
  return !streamOnly() && pref('wp_lc_play', 'copy') !== 'stream';
}
export function partSize(): number {
  const n = prefNumber(TEST_PREFS.partSize);
  return n >= 1048576 ? n : PART;
}
export function levelPick(): Level {
  return qualityPref(pref('wp_lc_quality', 'auto'));
}
export function quality(): Quality {
  return levelPick() === 0 ? 'full' : 'small';
}
const AHEAD_DEFAULT = 2;
export function ahead(): number {
  return streamOnly() ? 0 : aheadSet();
}
function aheadSet(): number {
  const v = pref('wp_lc_ahead', '');
  if (v === '') return AHEAD_DEFAULT;
  const n = Math.floor(+v);
  return n >= 0 && n <= 9 ? n : AHEAD_DEFAULT;
}
export function shareOn(): boolean {
  return pref('wp_lc_stream_share', 'on') !== 'off';
}
const BUDGET_GB_DEFAULT = 10,
  quota = { at: 0, bytes: 0 };
export const canEstimate = (): boolean => !!navigator.storage?.estimate;
export function budgetSet(): number {
  const g = +pref('wp_lc_budget_gb', String(BUDGET_GB_DEFAULT));
  return g > 0 && g <= 100000 ? g : BUDGET_GB_DEFAULT;
}
export function budget(): number {
  const b = budgetSet() * GB,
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
export function usedBytes(): number {
  let t = 0;
  for (const r of valuesOf(st.idx?.copies))
    t += st.job?.itemId === r.itemId && st.job.sink ? st.job.sink.bytes() : r.bytes || 0;
  return t + rollHeld();
}
function rollHeld(): number {
  let t = 0;
  for (const r of valuesOf(st.idx?.rolls)) t += rollBytes(r);
  return t;
}
export function movieMs(): number {
  const d = prefNumber('wp_lc_movie_days');
  return d > 0 ? d * 86400000 : 0;
}
export function smallBps(itemId: string): number {
  const n = prefNumber(TEST_PREFS.levelCap);
  if (n >= 1e5) return n;
  const p = levelPick();
  if (p !== 'auto') return p || SMALL_BPS;
  return keptLevel(itemId) || autoBps();
}
export function autoBps(): number {
  const lk = link();
  return lk && lk.auto > 0 ? lk.auto : SMALL_BPS;
}
export function link(): Link | null {
  try {
    return host().link();
  } catch {
    return null;
  }
}
function keptLevel(itemId: string): number {
  const id = String(itemId || '').toLowerCase(),
    r = st.idx?.rolls[id],
    c = st.idx?.copies[id];
  return r?.level || r?.cap || (c && !c.complete && !c.stale && (c.level || c.cap)) || 0;
}
export function linkSample(bps: number, src: 'copy' | 'pieces'): void {
  try {
    host().linkSample(bps, src);
  } catch {}
}
const SHARE: ShareParams = {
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
  const calmMs = prefNumber(TEST_PREFS.shareCalmMs);
  return { ...SHARE, calmMs: calmMs > 0 ? calmMs : SHARE.calmMs };
}
export function cleanOn(): boolean {
  return pref('wp_lc_clean', 'on') !== 'off';
}
export function wantWhole(itemId: string): boolean {
  return pref('wp_lc_whole:' + String(itemId).toLowerCase(), '') === 'on';
}
