import { readIndexAnswer } from '../index-file.ts';
import type { RollRecord } from '../index-file.ts';
import { cacheVouches } from '../check.ts';
import { emit, toast } from '../page.ts';
import { copyEvent } from '../report.ts';
import { allHere, wholeRec } from '../roll-plan.ts';
import { wantWhole } from '../settings.ts';
import { releaseSlot } from '../slot.ts';
import { st } from '../state.ts';
import { root, saveIndex, savedHere, withLockIfFree } from '../store.ts';
import { fmtBytes } from '../words.ts';
import { openNow, pieces, rolls, ticketUrl } from './state.ts';
import type { Session } from './state.ts';

// keep: the movie goes on as a stream here (the room went past what's converted), so the booking
// that holds the server's fetch from Jellyfin stays until the server has it all -- the others
// watching it in pieces need the rest. Otherwise it's freed now (a closed tab lets it lapse).
export function close(s: Session | null, why?: string | number, keep?: boolean): void {
  if (!s || s.closed) return;
  s.closed = true;
  clearInterval(s.tick);
  clearInterval(s.ixT);
  s.fetch?.ctrl.abort();
  s.unlock?.();
  if (keep && s.job.lease && s.job.file && !s.ix?.done) {
    const t0 = Date.now();
    s.ixP = null;
    lingering.set(s.itemId, s);
    s.linger = setInterval(() => {
      fetch(ticketUrl(s, '/copies/index') + '&from=999999999', { cache: 'no-store' })
        .then(r => r.json())
        .then(
          (said: unknown) => {
            const j = readIndexAnswer(said);
            if (j?.done || !j?.ok || Date.now() - t0 > 4 * 3600000) {
              clearInterval(s.linger);
              if (lingering.get(s.itemId) === s) lingering.delete(s.itemId);
              releaseSlot(s.job, 'done');
            }
          },
          () => {}
        );
    }, 15000);
  } else releaseSlot(s.job, why ? 'stopped' : 'done');
  if (pieces.cur === s) pieces.cur = null;
  if (s.rec && s.owner) {
    s.rec.used = Date.now();
    void saveIndex();
    setTimeout(() => settle(s.itemId), 1000); // (its lock is let go a moment later)
  }
  emit();
}
// All of a movie this viewer wants whole is here: it's a whole copy from now on (idx.copies), played
// from disk with no server, and no longer one that rolls. The server's word that these bytes are that
// file, whole, stands (cacheVouches: the index as it was when the server had all of it). Every part is
// looked at once more; one that isn't what the record says is fetched again. -> whether it's under way
// (settling: its promise)
export const settling = new Map<string, Promise<void>>();
export function settle(itemId: string): boolean {
  const id = String(itemId || '').toLowerCase(),
    r = rolls()[id];
  if (!r || settling.has(id) || !isWhole(r) || !wantWhole(id)) return false;
  if (openNow()?.itemId === id || st.job?.itemId === id || savedHere(id)) return false;
  const c = wholeRec(r, pieces.part, Date.now());
  if (!cacheVouches(r.ix, c, (r.runTicks || 0) / 1e7)) return false;
  settling.set(
    id,
    withLockIfFree(
      'wp-lc-roll:' + id,
      () =>
        root(false).then(dir =>
          dir.getDirectoryHandle(r.dir).then(d =>
            Promise.all(
              c.parts.map((n, i) =>
                d
                  .getFileHandle('p' + i)
                  .then(h => h.getFile())
                  .then(
                    f => f.size === n,
                    () => false
                  )
              )
            ).then(ok => {
              if (!st.idx || rolls()[id] !== r || openNow()?.itemId === id) return;
              if (ok.includes(false)) {
                ok.forEach((here, i) => {
                  if (!here) delete r.parts[i];
                });
                delete r.full;
                return saveIndex();
              }
              const prev = st.idx.copies[id]; // (part of a whole copy, from before: not needed)
              if (prev?.dir && prev.dir !== c.dir) dir.removeEntry(prev.dir, { recursive: true }).catch(() => {});
              st.idx.copies[id] = c;
              delete rolls()[id];
              copyEvent('saved', c, 'whole', null, true);
              return saveIndex().then(() => {
                d.removeEntry('init').catch(() => {});
                toast('Saved ' + c.name + ' (' + fmtBytes(c.bytes) + '): the whole movie is here.');
              });
            })
          )
        ),
      undefined
    )
      .then(null, () => {})
      .then(() => {
        settling.delete(id);
        emit();
      })
  );
  return true;
}
/** Every part of it is here, and what it takes to make a copy's record of it. */
const isWhole = (r: RollRecord): r is RollRecord & { size: number } => !!r.copy && !!r.ix && allHere(r, pieces.part);

/** As much of it as is here, a whole copy if that is all of it: once this is through. */
export function settled(id: string): Promise<void> {
  settle(id);
  return settling.get(id) ?? Promise.resolve();
}
// An episode is due (roomTick): a movie's fill ahead stops, what's here stays, and it picks up after.
// Only once the server holds the whole conversion: until then the slot is taken anyway, and freeing
// the booking would stop the server's fetch and cost the parts. -> whether it stopped.
export function standAside(): boolean {
  const cur = openNow();
  if (!cur || cur.play || cur.now || !cur.ix?.done) return false;
  close(cur);
  return true;
}

// A booking kept for a conversion going on with nobody fetching (close's keep): the next open of that
// movie here books it again and the server hands the fetch over (taken over). This one lets go of it
// without a word, so the two don't each book it back from the other every renewal.
const lingering = new Map<string, Session>();
export function handOver(id: string): void {
  const o = lingering.get(id);
  if (!o) return;
  lingering.delete(id);
  clearInterval(o.linger);
  clearInterval(o.job.renewT);
  o.job.lease = null;
}
