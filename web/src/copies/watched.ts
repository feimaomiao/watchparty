import { host } from '../room/host.ts';
import { thrown } from '../shared/errors.ts';
import { dict } from '../shared/dict.ts';
import { flag, listOf, shape, text } from '../shared/shape.ts';
import { stop } from './download.ts';
import type { CopyRecord } from './index-file.ts';
import { emit, toast, videoOn } from './page.ts';
import { copyMeta, dueForDrop, watchedEnough } from './record.ts';
import { copyEvent } from './report.ts';
import { cleanOn, movieMs } from './settings.ts';
import { BASE, resolved, st, token } from './state.ts';
import { revoke, root, saveIndex } from './store.ts';

// -- watched copies: an episode played from its copy past the watched line is deleted once no
// player has shown it for GRACE_MS (wp_lc_clean=off: not marked, kept); a movie is marked too,
// and deleted after movieMs() (kept by default). Coming back to it within that plays the copy and
// restarts the wait. The mark and when it was last on screen are saved in the index, so a tab
// closed at the end of the night deletes it at its next start, and a reload mid-episode (back on
// screen in seconds) keeps it. Marked or unmarked by hand too, from the copies list.
export const WATCHED_PCT = 0.9; // Jellyfin's own "played" line (MaxResumePct, 90 by default)
export const WATCH_TICK_MS = 1500,
  GRACE_MS = 10 * 60000,
  SEEN_EVERY_MS = 60000,
  SERVED_MS = 30000;
const dropping = new Set<string>(); // itemIds: a delete is under way
const dropFailed = new Set<string>(); // its failed delete was reported (sweepWatched retries every tick)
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
      // (one miss: a gap between src swaps isn't leaving)
      st.watch = null;
      if (rec?.watched) {
        rec.seen = now;
        void saveIndex();
      } // the grace period starts now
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
// on screen, or served moments ago and about to show (st.playing stays the last one served)
export function onScreen(itemId: string, now: number): boolean {
  return st.watch?.id === itemId || (itemId === st.playing && now - (st.playingAt || 0) < SERVED_MS);
}
/** The player goes on to `itemId`: what it is done with takes no room any more (joined() in store.ts). */
export function giveBack(itemId: string): void {
  for (const [id, { url }] of Object.entries(st.urls))
    if (id !== itemId && id !== st.job?.itemId && !videoOn(url)) revoke(id); // (a job's: its check plays it, off the page)
}
// What the party rooms this viewer may join are on (/copies/rooms, every ROOMS_EVERY_MS): a watched
// copy of one stays (2026-11-26: a room left on an episode a viewer had watched; their copy of it
// went from another room's page at the next start, then the room streamed it). The sweep waits
// for the first answer, at most ROOMS_WAIT_MS: a room's own player asks for its copy only after
// Jellyfin's PlaybackInfo, which can come after the sweep's first tick.
const ROOMS_EVERY_MS = 2 * 60000,
  ROOMS_WAIT_MS = 30000;
const readRooms = shape({ items: listOf(text) }, { ok: flag });
interface RoomsOn {
  items: Record<string, true> | null; // by itemId; null until heard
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
// watched copies off screen long enough (also the ones from an earlier sitting)
function sweepWatched(now: number): void {
  if (!st.idx) return;
  askRooms(now);
  if (roomsOn.items === null && now - roomsOn.since < ROOMS_WAIT_MS) return;
  const o = { clean: cleanOn(), graceMs: GRACE_MS, movieMs: movieMs(), roomItems: roomsOn.items };
  for (const [k, r] of Object.entries(st.idx.copies))
    if (!dropping.has(k) && !onScreen(k, now) && dueForDrop(r, now, o)) dropWatched(r);
}
// (an outdated copy isn't marked deleted here: episodes ahead may fetch the new file)
function dropWatched(rec: CopyRecord): void {
  if (st.job?.itemId === rec.itemId) return;
  const stale = !!rec.stale;
  const u = st.urls[rec.itemId];
  if (u && videoOn(u.url)) return; // on screen again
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
        if (now && now.added === rec.added) delete st.idx?.copies[rec.itemId]; // (not a newer copy of it)
        if (st.idx && !stale) st.idx.done[rec.itemId] = Date.now();
        copyEvent('deleted', rec, stale ? 'stale' : 'watched', null, true);
        toast(
          stale
            ? 'Deleted your outdated copy of ' + rec.name + ' (the library file changed).'
            : 'Deleted your copy of ' + rec.name + ': watched.'
        );
        return saveIndex().then(emit);
      },
      (e: unknown) => {
        // no access now (a folder): kept, marked, tried again later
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
// Delete copies (one, a season, a series): the store's root once (a folder store may ask for
// permission, and only right after the click), the index once. A copy deleted by hand isn't
// downloaded ahead again (idx.done; a room's listed movie comes by itself too).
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
    idx.done[rec.itemId] = Date.now();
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
// marked watched by hand (it then goes like one watched: an episode after the grace period if
// "delete once watched" is on, a movie after its days), or unmarked (kept)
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
