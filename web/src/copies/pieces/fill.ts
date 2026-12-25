import { codeOf } from '../../shared/errors.ts';
import type { Item } from '../../shared/jellyfin.ts';
import type { RollStatus } from '../app.ts';
import { emit, toast } from '../page.ts';
import { rollBytes } from '../record.ts';
import { allHere } from '../roll-plan.ts';
import { playCopies, streamOnly, wantWhole } from '../settings.ts';
import { st } from '../state.ts';
import { root, saveIndex } from '../store.ts';
import { explain } from '../words.ts';
import { close, settle } from './end.ts';
import { loop } from './fetch.ts';
import { info, open } from './open.ts';
import { noCache, openNow, pieces, rolls, shareOf } from './state.ts';

// What was asked for lately and didn't come (when).
const tried = new Map<string, number>();

// The room's list (room.js), its movies: each one's first window downloaded ahead while this
// page is quiet, one at a time (roomTick asks). Its booking is held until the server has the whole
// conversion (freed sooner, the server would stop fetching it from Jellyfin, and the parts here
// would be of a file that's gone). -> true while one is coming in.
// A movie that can't come in pieces here (Jellyfin plays it as is, the server's slot or cache busy)
// isn't asked again for PREFETCH_RETRY_MS, nor one filled lately for PREFETCH_AGAIN_MS: either
// would hold the room's other movies and episodes back, and book the server's slot every tick.
const PREFETCH_RETRY_MS = 10 * 60000,
  PREFETCH_AGAIN_MS = 60 * 60000;
export function prefetch(item: Item, pos: number): boolean {
  const cur = openNow();
  if (cur) return !!cur.fetch || cur.bursting;
  if (item?.Type !== 'Movie' || !playCopies() || streamOnly()) return false;
  const id = String(item.Id).toLowerCase(),
    now = Date.now();
  if ((st.idx?.done?.[id] ?? 0) > 0) return false; // (deleted here: not by itself again)
  if (settle(id)) return true;
  if (filled(id)) return false;
  if (now - (tried.get(id) ?? 0) < PREFETCH_RETRY_MS) return false;
  void fill(id, pos, false);
  return true;
}
// what was wanted of it came in lately: all of it, the window, or (all of it wanted) as much as the
// storage takes -- which, changed since, may take the rest
export function filled(id: string): boolean {
  const r = rolls()[id];
  if (!r?.full) return false;
  if (wantWhole(id) && !allHere(r, pieces.part)) return (r.nofit ?? 0) > shareOf(r);
  return Date.now() - r.full < PREFETCH_AGAIN_MS;
}
// -> null once it's coming in, or the code of what stopped it
function fill(id: string, pos: number, now: boolean): Promise<string | number | null> {
  tried.set(id, Date.now());
  const p = open(id, { pos: pos || 0, now: now }),
    s = pieces.cur?.itemId === id ? pieces.cur : null;
  return p.then(sx => {
    if (!sx) {
      const e = s?.error,
        code = codeOf(e) || 'error';
      if (code === 'nocache') noCache.add(id);
      if (now && code !== 'slot')
        toast("This movie can't download now: " + (e ? explain(e) : 'try again in a moment.'));
      return code;
    }
    tried.delete(id);
    noCache.delete(id);
    watchFill(sx.itemId);
    return null;
  });
}
let fillT: number | undefined;
function watchFill(id: string): void {
  clearInterval(fillT);
  fillT = setInterval(() => {
    const cur = openNow();
    // full: done, the link is free again
    if (cur?.itemId !== id || cur.play) {
      clearInterval(fillT);
      return;
    }
    if (cur.full) {
      tried.set(id, Date.now());
      clearInterval(fillT);
      close(cur, 'full');
      return;
    } // (no more comes: not left open, holding every other movie off)
    if (cur.ix?.done && cur.last && !cur.last.want.length && cur.rec?.init && !cur.fetch) {
      cur.rec.full = Date.now();
      if (wantWhole(id) && !cur.last.whole) cur.rec.nofit = cur.last.need;
      else delete cur.rec.nofit;
      clearInterval(fillT);
      close(cur);
    }
  }, 2000);
}
// Download now: at once, while streaming too -> null, or the code of what stopped it ('slot': the server's busy)
export function fillNow(item: Item, pos: number): Promise<string | number | null> {
  const id = String(item.Id).toLowerCase(),
    cur = openNow();
  if (cur?.itemId === id) {
    cur.now = true;
    loop(cur);
    emit();
    return Promise.resolve(null);
  }
  if (settle(id)) return Promise.resolve(null);
  return fill(id, pos, true);
}
// what was tried is tried again (the storage or the pick changed); id: that movie only
export function forget(id?: string): void {
  if (id) tried.delete(id);
  else tried.clear();
  let n = 0;
  for (const [k, r] of Object.entries(rolls()))
    if ((!id || k === id) && r.full) {
      delete r.full;
      delete r.nofit;
      n++;
    }
  if (n) void saveIndex();
  if (id) settle(id);
}
// the movie's state for Settings, Shows
export function status(itemId: string): RollStatus | null {
  const id = String(itemId || '').toLowerCase(),
    r = rolls()[id],
    cur = openNow();
  if (cur?.itemId === id) {
    const i = info(cur),
      last = cur.last;
    return {
      held: i.held,
      aheadS: i.aheadS,
      open: true,
      fetching: i.fetching,
      size: cur.ix?.size ?? 0,
      need: last ? last.need : 0,
      nofit: !!last && wantWhole(id) && !last.whole,
      all: allHere(cur.rec, pieces.part)
    };
  }
  return r
    ? {
        held: rollBytes(r),
        aheadS: 0,
        open: false,
        fetching: false,
        size: r.size || 0,
        need: r.nofit || r.size || 0,
        nofit: (r.nofit ?? 0) > shareOf(r),
        all: allHere(r, pieces.part)
      }
    : null;
}
// Rolling copies of movies not opened for ROLL_KEEP_DAYS go (a movie half-watched long ago).
const ROLL_KEEP_MS = 14 * 86400000,
  SWEEP_MS = 30000;
let sweeping = false;
/** Looked at once a page, a while after the first need of a movie in pieces: a room that has none deletes none. */
export function sweepSoon(): void {
  if (sweeping) return;
  sweeping = true;
  setTimeout(sweep, SWEEP_MS);
}
function sweep(): void {
  if (!st.idx) return;
  const gone = Object.entries(rolls()).filter(
    ([k, r]) => pieces.cur?.itemId !== k && Date.now() - (r.used || r.added || 0) > ROLL_KEEP_MS
  );
  if (!gone.length) return;
  root(false).then(
    dir => {
      for (const [k, r] of gone) {
        dir.removeEntry(r.dir, { recursive: true }).catch(() => {});
        delete rolls()[k];
      }
      void saveIndex();
      emit();
    },
    () => {}
  );
}
// a movie in pieces deleted here (room-list.ts, the window's Delete)
export function removePieces(itemId: string): Promise<void> {
  const id = String(itemId || '').toLowerCase(),
    r = rolls()[id];
  if (pieces.cur?.itemId === id) close(pieces.cur, 'stopped');
  if (!r || !st.idx) return Promise.resolve();
  st.idx.done[id] = Date.now(); // (not downloaded ahead again by itself)
  return root(false)
    .then(
      dir => dir.removeEntry(r.dir, { recursive: true }).catch(() => {}),
      () => {}
    )
    .then(() => {
      delete rolls()[id];
      void saveIndex();
      emit();
    });
}
