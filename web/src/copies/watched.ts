import { host } from '../room/host.ts';
import { thrown } from '../shared/errors.ts';
import { dict } from '../shared/dict.ts';
import { flag, listOf, shape, text } from '../shared/shape.ts';
import { stop } from './download.ts';
import { markDeleted } from './index-file.ts';
import type { CopyRecord } from './index-file.ts';
import { emit, toast, videoOn } from './page.ts';
import { copyMeta, dueForDrop, watchedEnough } from './record.ts';
import { copyEvent } from './report.ts';
import { cleanOn, movieMs } from './settings.ts';
import { BASE, resolved, st, token } from './state.ts';
import { revoke, root, saveIndex } from './store.ts';

export const WATCHED_PCT = 0.9;
export const WATCH_TICK_MS = 1500,
  GRACE_MS = 10 * 60000,
  SEEN_EVERY_MS = 60000,
  SERVED_MS = 30000;
const dropping = new Set<string>();
const dropFailed = new Set<string>();
export function watchTick(): void {
  const w = st.watch,
    now = Date.now();
  if (w) {
    const v = videoOn(w.url),
      rec = st.idx?.copies[w.id];
    if (v) {
      w.miss = 0;
      if (v.currentTime > w.max) w.max = v.currentTime;
      if (v.duration > 0 && isFinite(v.duration)) w.dur = v.duration;
      if (rec && !rec.watched && (w.episode ? cleanOn() : true) && watchedEnough(w.max, w.dur, WATCHED_PCT)) {
        rec.watched = rec.seen = now;
        void saveIndex();
        emit();
        copyEvent('watched', rec, 'played', null, true);
      } else if (rec?.watched && now - (rec.seen || 0) >= SEEN_EVERY_MS) {
        rec.seen = now;
        void saveIndex();
      }
    } else if (++w.miss >= 2) {
      st.watch = null;
      if (rec?.watched) {
        rec.seen = now;
        void saveIndex();
      }
    }
  }
  if (!st.watch) {
    const id = st.playing,
      u = id && st.urls[id],
      wr = id && st.idx?.copies[id];
    if (id && u && wr && videoOn(u.url))
      st.watch = { id: id, url: u.url, max: 0, dur: 0, miss: 0, episode: copyMeta(wr).kind === 'episode' };
  }
  sweepWatched(now);
}
export function onScreen(itemId: string, now: number): boolean {
  return st.watch?.id === itemId || (itemId === st.playing && now - (st.playingAt || 0) < SERVED_MS);
}
export function giveBack(itemId: string): void {
  for (const [id, { url }] of Object.entries(st.urls))
    if (id !== itemId && id !== st.job?.itemId && !videoOn(url)) revoke(id);
}
const ROOMS_EVERY_MS = 2 * 60000,
  ROOMS_WAIT_MS = 30000;
const readRooms = shape({ items: listOf(text) }, { ok: flag });
interface RoomsOn {
  items: Record<string, true> | null;
  at: number;
  busy: boolean;
  since: number;
}
const roomsOn: RoomsOn = { items: null, at: 0, busy: false, since: Date.now() };
function askRooms(now: number): void {
  if (roomsOn.busy || (roomsOn.at && now - roomsOn.at < ROOMS_EVERY_MS) || !token()) return;
  roomsOn.busy = true;
  void fetch(BASE + '/copies/rooms', {
    method: 'POST',
    body: JSON.stringify({ token: token(), user: host().user() || '' }),
    cache: 'no-store'
  })
    .then((r): unknown => (r.ok ? r.json() : null))
    .then(
      x => {
        const j = readRooms(x);
        if (!j?.ok) return;
        const m = dict<true>();
        for (const id of j.items) m[id.toLowerCase()] = true;
        roomsOn.items = m;
      },
      () => {}
    )
    .then(() => {
      roomsOn.busy = false;
      roomsOn.at = Date.now();
    });
}
const awaitingRooms = (now: number): boolean => roomsOn.items === null && now - roomsOn.since < ROOMS_WAIT_MS;
function sweepWatched(now: number): void {
  if (!st.idx) return;
  askRooms(now);
  if (awaitingRooms(now)) return;
  const o = { clean: cleanOn(), graceMs: GRACE_MS, movieMs: movieMs(), roomItems: roomsOn.items };
  for (const [k, r] of Object.entries(st.idx.copies))
    if (!dropping.has(k) && !onScreen(k, now) && dueForDrop(r, now, o)) dropWatched(r);
}
function dropWatched(rec: CopyRecord): void {
  if (st.job?.itemId === rec.itemId) return;
  const stale = !!rec.stale;
  const u = st.urls[rec.itemId];
  if (u && videoOn(u.url)) return;
  dropping.add(rec.itemId);
  revoke(rec.itemId);
  void root(false)
    .then(r =>
      r.removeEntry(rec.dir, { recursive: true }).catch((e: unknown) => {
        if (thrown(e).name !== 'NotFoundError') throw e;
      })
    )
    .then(
      () => {
        const now = st.idx?.copies[rec.itemId];
        if (now && now.added === rec.added) delete st.idx?.copies[rec.itemId];
        if (st.idx && !stale) markDeleted(st.idx.done, rec.itemId);
        copyEvent('deleted', rec, stale ? 'stale' : 'watched', null, true);
        toast(
          stale
            ? 'Deleted your outdated copy of ' + rec.name + ' (the library file changed).'
            : 'Deleted your copy of ' + rec.name + ': watched.'
        );
        return saveIndex().then(emit);
      },
      (e: unknown) => {
        if (!dropFailed.has(rec.itemId)) {
          dropFailed.add(rec.itemId);
          copyEvent('not-deleted', rec, stale ? 'stale' : 'watched', e, true);
        }
      }
    )
    .then(() => {
      dropping.delete(rec.itemId);
    });
}
export function remove(itemId: string): Promise<void> {
  return removeMany([itemId]);
}
export function removeMany(ids: string[], seriesId?: string | null): Promise<void> {
  const idx = st.idx,
    recs = ids.map(id => idx?.copies[id]).filter(rec => rec !== undefined);
  if (!idx || !recs.length) return resolved();
  if (st.job && ids.includes(st.job.itemId)) stop('delete');
  for (const rec of recs) {
    revoke(rec.itemId);
    delete idx.copies[rec.itemId];
    markDeleted(idx.done, rec.itemId);
  }
  const why = seriesId ? 'series' : recs.length > 1 ? 'season' : 'hand';
  return root(true)
    .then(
      r =>
        Promise.all(
          recs.map(rec =>
            r.removeEntry(rec.dir, { recursive: true }).then(
              () => copyEvent('deleted', rec, why),
              (e: unknown) => {
                if (thrown(e).name === 'NotFoundError') copyEvent('deleted', rec, why);
                else copyEvent('not-deleted', rec, why, e);
              }
            )
          )
        ),
      (e: unknown) => {
        for (const rec of recs) copyEvent('not-deleted', rec, why, e);
      }
    )
    .then(saveIndex)
    .then(emit, emit);
}
export function markWatched(itemId: string, on: boolean): void {
  const rec = st.idx?.copies[itemId];
  if (!rec) return;
  if (on) rec.watched = rec.seen = Date.now();
  else {
    delete rec.watched;
    delete rec.seen;
  }
  void saveIndex();
  emit();
  copyEvent(on ? 'watched' : 'unwatched', rec, 'hand');
}
