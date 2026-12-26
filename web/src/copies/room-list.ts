import { codeOf } from '../shared/errors.ts';
import { liftDeletion } from './index-file.ts';
import type { CopyStatus, ListItem, NowState } from './app.ts';
import { autoFetch, autoWanted } from './ahead.ts';
import { download, stop } from './download.ts';
import type { Stopped } from './download.ts';
import { emit, roomStreaming, toast } from './page.ts';
import { standAside } from './pieces/end.ts';
import { fillNow, filled, forget, prefetch, removePieces, sweepSoon } from './pieces/fill.ts';
import { fetching, filling, playingPieces } from './pieces/state.ts';
import { movieHow, wholeOnly } from './plans.ts';
import { roomOrder } from './play.ts';
import { recState, rollBytes } from './record.ts';
import { copyEvent } from './report.ts';
import { TEST_PREFS, ahead, playCopies, pref, setPref, setStreamOnly, streamOnly } from './settings.ts';
import { deletedHere, resolved, room, share, st, token, tries } from './state.ts';
import { saveIndex, savedHere } from './store.ts';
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
export function budgetChanged(): void {
  tries.clear();
  forget();
  emit();
}
export function removeRoll(itemId: string): Promise<void> {
  const id = String(itemId || '').toLowerCase(),
    r = st.idx?.rolls[id];
  const rec = r ? { itemId: id, name: r.name || '', bytes: rollBytes(r) } : null;
  sweepSoon();
  return removePieces(itemId).then(() => {
    if (rec) copyEvent('deleted', rec, 'hand');
  });
}

export const ROOM_EVERY_MS = 5000,
  ROOM_QUIET_MS = 15000;
export function roomTick(): void {
  if (roomStreaming()) {
    room.quietAt = Date.now();
    return;
  }
  if (!st.enabled || !st.idx || st.job || room.busy || streamOnly() || !token()) return;
  if (Date.now() - room.quietAt < (+pref(TEST_PREFS.roomQuietMs, '0') || ROOM_QUIET_MS)) return;
  const movies = playCopies() ? room.list.filter(x => x.Type === 'Movie' && !savedHere(x.Id)) : [];
  const eps = ahead() > 0 ? room.list.filter(x => x.Type !== 'Movie') : [];
  const first = roomOrder(eps, movies, autoWanted);
  if (fetching() && !(first === 'eps' && standAside())) return;
  let asIs: ListItem | null = null;
  if (first === 'movies') {
    sweepSoon();
    for (const x of movies) {
      const how = movieHow(x.Id);
      if (wholeOnly(x.Id)) {
        if (autoWanted(x)) {
          asIs = x;
          break;
        }
      } else if (how === 'convert' && prefetch(x, x.pos || 0)) return;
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
export function setWhole(itemId: string, on: boolean): void {
  const id = String(itemId).toLowerCase();
  setPref('wp_lc_whole:' + id, on ? 'on' : 'off');
  if (on && liftMark(id)) void saveIndex();
  tries.delete(id);
  forget(id);
  emit();
}
function roomNext(): string | null {
  const playing = playingPieces();
  for (const x of room.list) {
    const id = String(x.Id).toLowerCase();
    if (savedHere(id)) continue;
    if (x.Type !== 'Movie') return id;
    const how = movieHow(id);
    if (wholeOnly(id)) return id;
    if (how === 'convert' && playCopies() && !playing && !filled(id)) return id;
  }
  return null;
}
const roomItem = (id: string): ListItem | undefined => room.list.find(x => String(x.Id).toLowerCase() === id);
function liftMark(id: string): boolean {
  if (!st.idx || !deletedHere(id)) return false;
  liftDeletion(st.idx.done, id);
  return true;
}
function liftRoomMarks(): Promise<void> {
  const lifted = room.list.filter(x => liftMark(String(x.Id).toLowerCase())).length;
  return lifted ? saveIndex() : resolved();
}
export function nowState(): NowState {
  if (!st.enabled || !st.idx) return { can: false, why: 'off' };
  if (st.job) return { can: !!st.job.auto, why: 'downloading' };
  if (room.waitT !== undefined) return { can: false, why: 'waiting' };
  const fill = filling();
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
    const was = j.auto;
    j.auto = false;
    j.share = false;
    if (was) emit();
    return liftRoomMarks().then(() => (was ? null : 'busy'));
  }
  const fill = filling(),
    id = fill ? fill.itemId : roomNext();
  if (!id || streamOnly()) return resolved('none');
  const item = roomItem(id),
    movie = item?.Type === 'Movie' && !wholeOnly(id) ? item : null;
  if (movie) sweepSoon();
  return liftRoomMarks()
    .then((): Promise<Stopped | null> => (movie ? fillNow(movie, movie.pos || 0) : download(id, false)))
    .then(
      r => {
        if (r === 'slot' && !streamOnly()) {
          st.note = 'Waiting for the server: ' + slotText(st.slot) + ' Download now starts it by itself.';
          if (!room.waited) toast(st.note);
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
    );
}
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
