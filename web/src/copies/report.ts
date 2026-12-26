import { host } from '../room/host.ts';
import { codeOf, thrown } from '../shared/errors.ts';
import { GB } from '../shared/size.ts';
import { cutsNote } from './cuts.ts';
import { heldSummary, storageRow } from './held.ts';
import type { CopyRecord } from './index-file.ts';
import type { Job } from './job.ts';
import type { Plan } from './plans.ts';
import { itemName } from './record.ts';
import { budgetSet, canEstimate, link, storeKind, usedBytes } from './settings.ts';
import { BASE, resolved, st } from './state.ts';
import { explain, kbps } from './words.ts';

/** A row's own fields: one that is null isn't sent. */
type Fields = Record<string, string | number | boolean | null | undefined>;
type RowType = 'copyshare' | 'copy' | 'copyevent' | 'copies' | 'storage';
export function shareReport(action: string, fields: Fields, type: RowType = 'copyshare'): void {
  const rec = { type: type, action: action, ts: new Date().toISOString(), user: host().user() || null, ...fields };
  const body = JSON.stringify(rec, (_, v: unknown) => v ?? undefined);
  try {
    if (navigator.sendBeacon?.(BASE + '/telemetry', body)) return;
  } catch {}
  try {
    fetch(BASE + '/telemetry', { method: 'POST', body: body, keepalive: true }).catch(() => {}); // (a row the network lost)
  } catch {}
}
/** Bytes as a row's MB, to one place. */
const mb1 = (b: number | null | undefined): number | null => (b == null ? null : Math.round(b / 1e5) / 10);
// One row per download run (/telemetry, type copy), so a failure in a viewer's browser reaches the
// server with its reason (2026-11-09: a viewer's left no trace; Jellyfin logs only that one began).
type RunEnd = 'done' | 'stopped' | 'failed';
export function copyReport(job: Job, plan: Plan | undefined, outcome: RunEnd, e?: unknown): void {
  const rec = job.rec,
    usual = link()?.usual;
  const secs = (Date.now() - job.t0) / 1000,
    got = rec && job.from != null ? rec.bytes - job.from : null;
  try {
    shareReport(
      outcome,
      {
        item: rec ? rec.name : plan ? itemName(plan.item) : '',
        itemId: job.itemId,
        how: plan ? plan.how : '',
        source: job.file ? job.source : plan?.how === 'convert' ? 'jellyfin-direct' : 'jellyfin',
        reason: e ? String(codeOf(e) || thrown(e).name || 'error') : null,
        detail: e ? explain(e) : null,
        mb: mb1(rec?.bytes),
        fromMb: mb1(job.from),
        expectMb: mb1(rec && (rec.expected || rec.estimate)),
        durationMs: Math.round(secs * 1000),
        rateKbps: got && got > 0 && secs > 1 ? Math.round((got * 8) / secs / 1000) : null,
        retries: job.drops || 0,
        stalls: job.stalls || 0,
        cuts: job.cuts?.length ? cutsNote(job.cuts) : null,
        proto: job.proto || null,
        waitMs: job.waitMs || null,
        paced: !!job.paced,
        // the level it came at (0: the original's), whether Auto picked it, and the connection then
        levelKbps: plan ? (plan.quality === 'small' ? kbps(plan.bps) : 0) : null,
        level: plan ? (plan.auto ? 'auto' : 'set') : null,
        linkKbps: usual ? kbps(usual) : null,
        auto: !!job.auto,
        hidden: !!document.hidden,
        startHidden: !!job.hidden0,
        serverCheck: !!job.serverCheck,
        stopBy: outcome === 'stopped' ? job.stopBy : null
      },
      'copy'
    );
  } catch {}
  heldSoon();
}
// -- what changes the copies held, and what's held (2026-11-11: the 11-10 night's deletes left no
// trace, and a second browser profile looked like the same browser) --
// copyEvent: action deleted | not-deleted | watched | unwatched | cleaned (start-up: a partial that
// can't resume, an orphaned folder), reason (watched, stale, hand, season, series, played, ...),
// auto: done by itself, not a click.
const EVENTS_MAX = 60;
let eventsSent = 0; // a page's copyevent rows (a start-up sweep of many orphans)
type CopyAction = 'deleted' | 'not-deleted' | 'watched' | 'unwatched' | 'cleaned' | 'saved';
export function copyEvent(
  action: CopyAction,
  rec: Partial<Pick<CopyRecord, 'name' | 'itemId' | 'bytes'>>,
  reason: string,
  e?: unknown,
  auto?: boolean
): void {
  heldSoon();
  if (++eventsSent > EVENTS_MAX) return;
  const name = thrown(e).name;
  const row = {
    item: rec.name || '',
    itemId: rec.itemId || null,
    reason: reason,
    mb: mb1(rec.bytes),
    store: storeKind(),
    auto: !!auto,
    detail: e ? (name && name !== 'Error' ? name + ': ' : '') + explain(e) : null
  };
  try {
    shareReport(action, row, 'copyevent');
  } catch {}
}
// copies: at start (once the index is read) and a few minutes after a change, at most every HELD_MS
const HELD_MS = 5 * 60000,
  HELD_AFTER_MS = 60000,
  held: { t?: number; at: number; started: boolean } = { at: 0, started: false };
export function heldSoon(reason?: 'start'): void {
  if (reason === 'start') {
    if (held.started) return;
    held.started = true;
    heldReport('start');
    return;
  }
  if (!held.started || held.t) return;
  held.t = setTimeout(
    () => {
      held.t = undefined;
      heldReport('change');
    },
    Math.max(HELD_AFTER_MS, held.at + HELD_MS - Date.now())
  );
}
const orNothing = <T>(p: Promise<T>): Promise<T | null> => p.then(null, () => null);
function heldReport(reason: 'start' | 'change'): void {
  if (!st.idx) return;
  held.at = Date.now();
  const sum = heldSummary(st.idx.copies, st.idx.rolls),
    mb = (b: number | undefined) => (b ? Math.round(b / 1e6) : null);
  void Promise.all([canEstimate() ? orNothing(navigator.storage.estimate()) : null, persisted()]).then(
    ([est, kept]) => {
      try {
        shareReport(
          'held',
          {
            reason: reason,
            deviceId: host().deviceId(),
            store: storeKind(),
            copies: sum.copies,
            complete: sum.complete,
            partials: sum.partials,
            stales: sum.stales,
            watchedN: sum.watchedN,
            rolls: sum.rolls,
            mb: mb1(sum.bytes),
            held: sum.held,
            budgetMb: mb(budgetSet() * GB),
            usedMb: mb(est?.usage),
            quotaMb: mb(est?.quota),
            persisted: kept
          },
          'copies'
        );
      } catch {}
    }
  );
}
/** The browser won't throw this site's storage away by itself. */
function persisted(): Promise<boolean> {
  return navigator.storage?.persisted ? navigator.storage.persisted().then(null, () => false) : resolved(false);
}
// What the browser lets this site keep, and what's in use (navigator.storage.estimate: the whole site's,
// every room and tab of it, not one page's): a `storage` row. freeMb: what's left of that; copiesMb: what
// the party copies hold; budgetMb: what the viewer lets them take (Storage for copies); leftMb: what
// they may still take, the smaller of the two. reason: start | used (it moved by STORAGE_STEP_MB, or an
// hour went by: looked at every STORAGE_EVERY_MS) | full (a download had no room).
export const STORAGE_EVERY_MS = 10 * 60000,
  STORAGE_STEP_MB = 50,
  STORAGE_MAX_MS = 3600000,
  storageLast: { at: number; used: number | null; fullAt: number } = { at: 0, used: null, fullAt: 0 };
export function storageReport(reason: 'start' | 'used' | 'full'): Promise<void> {
  if (!canEstimate()) return resolved();
  if (reason === 'full') {
    if (Date.now() - storageLast.fullAt < 60000) return resolved();
    storageLast.fullAt = Date.now();
  }
  return Promise.all([navigator.storage.estimate(), persisted()])
    .then(([est, kept]) => {
      const row = storageRow(est, usedBytes(), budgetSet() * GB, storeKind());
      if (
        reason === 'used' &&
        storageLast.used != null &&
        Math.abs((row.usedMb ?? 0) - storageLast.used) < STORAGE_STEP_MB &&
        Date.now() - storageLast.at < STORAGE_MAX_MS
      )
        return;
      storageLast.at = Date.now();
      storageLast.used = row.usedMb;
      const about = { reason: reason, deviceId: host().deviceId(), store: storeKind(), persisted: kept };
      shareReport('storage', { ...row, ...about }, 'storage');
    })
    .then(null, () => {});
}
