import { codeOf } from '../shared/errors.ts';
import type { CopyStatus, ListItem } from './app.ts';
import { autoFetch, autoWanted } from './ahead.ts';
import { download, stop } from './download.ts';
import type { Stopped } from './download.ts';
import { emit, isCopyUrl, part, playerVideo, toast } from './page.ts';
import { movieHow, wholeOnly } from './plans.ts';
import { roomOrder } from './play.ts';
import { recState, rollBytes } from './record.ts';
import { copyEvent } from './report.ts';
import { ahead, playCopies, pref, setPref, setStreamOnly, streamOnly } from './settings.ts';
import { LC, deletedHere, resolved, room, share, st, token, tries } from './state.ts';
import { saveIndex } from './store.ts';
import { slotText } from './words.ts';

export function prefChanged(): void {
  if (streamOnly()) {
    stop('stream-only');
    stopWaiting();
    room.waited = false;
  }
  share.retryAt = 0;
  emit();
}
function stopWaiting(): void {
  clearTimeout(room.waitT);
  room.waitT = undefined;
}
// the budget changed (its controls): what didn't fit before is tried again
export function budgetChanged(): void {
  tries.clear();
  LC.rollForget?.();
  emit();
}
// a movie in pieces deleted (the copies dialog): its parts, its record
export function removeRoll(itemId: string): Promise<void> {
  const id = String(itemId || '').toLowerCase(),
    r = st.idx?.rolls[id];
  const rec = r ? { itemId: id, name: r.name || '', bytes: rollBytes(r) } : null;
  return part('roll')
    .then(() => LC.rollRemove?.(itemId))
    .then(() => {
      if (rec) copyEvent('deleted', rec, 'hand');
    });
}

// -- in a party room (room.js; spec 2026-10-30 §12): the room's Up next list downloads ahead --
// The items of the list (room.js: the next ahead() episodes of each show) that aren't saved here, one at a time, whenever this page
// isn't streaming (paused, nothing on, or playing a copy) for ROOM_QUIET_MS. A stream starting
// pauses it (the capture listener above: pauseAuto); it resumes from its last part.
export const ROOM_EVERY_MS = 5000,
  ROOM_QUIET_MS = 15000;
export function roomStreaming(): boolean {
  const v = playerVideo();
  return !!(v && !v.paused && !isCopyUrl(v.currentSrc || v.src));
}
export function roomTick(): void {
  if (roomStreaming()) {
    room.quietAt = Date.now();
    return;
  }
  if (!st.enabled || !st.idx || st.job || room.busy || streamOnly() || !token()) return;
  if (Date.now() - room.quietAt < (+pref('wp_lc_room_quiet_ms', '0') || ROOM_QUIET_MS)) return;
  // the list's movies come in pieces (local-copy-roll.js: the first window of each, or all of it), one
  // that plays as it is whole; the episodes whole, as many as are kept ahead (none: movies still come)
  const movies = playCopies() ? room.list.filter(x => x.Type === 'Movie' && !savedHere(x.Id)) : [];
  const eps = ahead() > 0 ? room.list.filter(x => x.Type !== 'Movie') : [];
  const first = roomOrder(eps, movies, autoWanted);
  // (a movie's pieces coming in: one thing at a time, though an episode due stops a fill ahead)
  if (LC.rollBusy?.() && !(first === 'eps' && LC.rollYield?.())) return;
  let asIs: ListItem | null = null;
  if (first === 'movies') {
    if (!LC.rollPrefetch) {
      part('roll').then(null, () => {});
      return;
    } // (loaded: on the next tick)
    for (const x of movies) {
      const how = movieHow(x.Id);
      if (wholeOnly(x.Id)) {
        if (autoWanted(x)) {
          asIs = x;
          break;
        }
      } else if (how === 'convert' && LC.rollPrefetch(x, x.pos || 0)) return;
    }
  }
  if (first !== 'eps' && !asIs) return;
  const wanted = asIs ? [asIs] : eps,
    still = asIs ? () => !streamOnly() && !roomStreaming() : () => ahead() > 0 && !roomStreaming();
  room.busy = true;
  const more = (): Promise<unknown> => autoFetch(wanted, still).then(r => (r === 'more' && still() ? more() : r));
  const over = () => {
    room.busy = false;
  };
  more().then(over, over);
}
export function savedHere(id: string): boolean {
  return recState(st.idx?.copies[String(id).toLowerCase()]) === 'done';
}
export function setWhole(itemId: string, on: boolean): void {
  const id = String(itemId).toLowerCase();
  setPref('wp_lc_whole:' + id, on ? 'on' : 'off');
  if (on && liftMark(id)) void saveIndex();
  tries.delete(id);
  LC.rollForget?.(id);
  emit();
}
// Download now (Settings, Shows): the first item of the list not saved here, downloaded at once
// as if picked by hand -- no quiet wait, and a stream doesn't pause it. The same item already coming
// down ahead just stops being pausable. Nothing else holds it back (10-31): Streaming only is turned
// off for this user in the room (they asked for copies), and items of the list deleted here by hand
// (idx.done) count too, their marks lifted so downloading ahead fetches the rest. The server's one
// conversion slot it waits for: someone else's, it books again every NOW_WAIT_MS, starting by itself.
function roomNext(): string | null {
  const playing = LC.rollPlaying?.();
  for (const x of room.list) {
    const id = String(x.Id).toLowerCase();
    if (savedHere(id)) continue;
    if (x.Type !== 'Movie') return id;
    const how = movieHow(id);
    if (wholeOnly(id)) return id;
    // in pieces, one movie at a time: not while the player has one (it fetches its own ahead)
    if (how === 'convert' && playCopies() && !playing && !LC.rollFilled?.(id)) return id;
  }
  return null;
}
const roomItem = (id: string): ListItem | undefined => room.list.find(x => String(x.Id).toLowerCase() === id);
/** It may come by itself again, though it was deleted here. -> whether it was */
function liftMark(id: string): boolean {
  if (!st.idx || !deletedHere(id)) return false;
  st.idx.done[id] = -Date.now();
  return true;
}
function liftRoomMarks(): Promise<void> {
  const lifted = room.list.filter(x => liftMark(String(x.Id).toLowerCase())).length;
  return lifted ? saveIndex() : resolved();
}
// -> {can, why: '' | off | downloading | waiting (for the slot) | none (all saved, or no list) | streamonly (on: Download now turns it off)}
export function nowState(): { can: boolean; why: string } {
  if (!st.enabled || !st.idx) return { can: false, why: 'off' };
  if (st.job) return { can: !!st.job.auto, why: 'downloading' };
  if (room.waitT !== undefined) return { can: false, why: 'waiting' };
  const fill = LC.rollFill?.(); // (a movie's pieces coming in ahead)
  if (fill) return { can: !fill.now, why: 'downloading' };
  if (!roomNext()) return { can: false, why: 'none' };
  return { can: true, why: streamOnly() ? 'streamonly' : '' };
}
const NOW_WAIT_MS = 10000;
export function downloadNow(): Promise<Stopped | null> {
  stopWaiting();
  if (streamOnly()) setStreamOnly(false);
  const j = st.job;
  if (j) {
    // (ahead, or alongside a stream: now as if by hand, full speed)
    const was = j.auto;
    j.auto = false;
    j.share = false;
    if (was) emit();
    return liftRoomMarks().then(() => (was ? null : 'busy'));
  }
  const fill = LC.rollFill?.(),
    id = fill ? fill.itemId : roomNext();
  if (!id || streamOnly()) return resolved('none');
  const item = roomItem(id),
    movie = item?.Type === 'Movie' && !wholeOnly(id) ? item : null;
  return liftRoomMarks()
    .then((): Promise<Stopped | null> =>
      movie ? part('roll').then(() => LC.rollNow?.(movie, movie.pos || 0)) : download(id, false)
    )
    .then(
      r => {
        if (r === 'slot' && !streamOnly()) {
          st.note = 'Waiting for the server: ' + slotText(st.slot) + ' Download now starts it by itself.';
          if (!room.waited) toast(st.note); // (once a wait, not every retry)
          room.waited = true;
          room.waitT = setTimeout(() => {
            room.waitT = undefined;
            void downloadNow();
          }, NOW_WAIT_MS);
          emit();
        } else room.waited = false;
        return r;
      },
      (e: unknown) => {
        if (codeOf(e) === 'busy') return downloadNow();
        throw e;
      }
    ); // (one came down ahead meanwhile)
}
// this browser's copy of an item: {state: done|partial|stale|downloading|none, pct}
export function copyStatus(itemId: string): CopyStatus {
  const id = String(itemId || '').toLowerCase(),
    job = st.job?.itemId === id ? st.job : null;
  if (job) {
    const target = job.rec ? job.rec.expected || job.rec.estimate : 0;
    return {
      state: 'downloading',
      pct: target ? Math.min(99, Math.floor(((job.sink ? job.sink.bytes() : 0) / target) * 100)) : null
    };
  }
  const rec = st.idx?.copies[id],
    state = recState(rec);
  if (!rec || state !== 'partial') return { state: state, pct: state === 'done' ? 100 : null };
  const have = rec.parts.reduce((a, b) => a + b, 0),
    want = rec.expected || rec.estimate || 0;
  return { state: 'partial', pct: want ? Math.min(99, Math.floor((have / want) * 100)) : null };
}
