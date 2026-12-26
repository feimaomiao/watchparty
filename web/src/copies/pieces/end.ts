import type { RollRecord } from '../index-file.ts';
import { cacheVouches } from '../check.ts';
import { emit, toast } from '../page.ts';
import { copyEvent } from '../report.ts';
import { allHere, wholeRec } from '../roll-plan.ts';
import { wantWhole } from '../settings.ts';
import { askDone, forgetSlot, releaseSlot } from '../slot.ts';
import { st } from '../state.ts';
import { root, saveIndex, savedHere, withLockIfFree } from '../store.ts';
import { sizeText } from '../../shared/size.ts';
import { openNow, partName, pieces, rollLock, rolls } from './state.ts';
import type { Session } from './state.ts';

interface Closing {
  keepBooking?: boolean;
}
export function close(s: Session | null, why?: string | number, how: Closing = {}): void {
  if (!s || s.closed) return;
  s.closed = true;
  clearInterval(s.tick);
  clearInterval(s.ixT);
  s.fetch?.ctrl.abort();
  s.unlock?.();
  if (how.keepBooking && s.job.lease && s.job.file && !s.ix?.done) {
    const t0 = Date.now();
    s.ixP = null;
    keptBookings.set(s.itemId, s);
    s.askDoneT = setInterval(() => {
      askDone(s.job.file ?? '').then(
        j => {
          if (j?.done || !j?.ok || Date.now() - t0 > 4 * 3600000) {
            clearInterval(s.askDoneT);
            if (keptBookings.get(s.itemId) === s) keptBookings.delete(s.itemId);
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
    setTimeout(() => settle(s.itemId), 1000);
  }
  emit();
}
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
      rollLock(id),
      () =>
        root(false).then(dir =>
          dir.getDirectoryHandle(r.dir).then(d =>
            Promise.all(
              c.parts.map((n, i) =>
                d
                  .getFileHandle(partName(i))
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
              const prev = st.idx.copies[id];
              if (prev?.dir && prev.dir !== c.dir) dir.removeEntry(prev.dir, { recursive: true }).catch(() => {});
              st.idx.copies[id] = c;
              delete rolls()[id];
              copyEvent('saved', c, 'whole', null, true);
              return saveIndex().then(() => {
                d.removeEntry('init').catch(() => {});
                toast('Saved ' + c.name + ' (' + sizeText(c.bytes) + '): the whole movie is here.');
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
const isWhole = (r: RollRecord): r is RollRecord & { size: number } => !!r.copy && !!r.ix && allHere(r, pieces.part);

export function settled(id: string): Promise<void> {
  settle(id);
  return settling.get(id) ?? Promise.resolve();
}
export function standAside(): boolean {
  const cur = openNow();
  if (!cur || cur.play || cur.now || !cur.ix?.done) return false;
  close(cur);
  return true;
}

const keptBookings = new Map<string, Session>();
export function forgetKeptBooking(id: string): void {
  const o = keptBookings.get(id);
  if (!o) return;
  keptBookings.delete(id);
  clearInterval(o.askDoneT);
  forgetSlot(o.job);
}
