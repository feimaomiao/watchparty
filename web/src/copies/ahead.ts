import type { Item } from '../shared/jellyfin.ts';
import { download, stop } from './download.ts';
import { toast } from './page.ts';
import { canResume, itemName, recState } from './record.ts';
import { streamOnly } from './settings.ts';
import { deletedHere, jobNow, resolved, st, tries, triesOf, untry } from './state.ts';
import { withLockIfFree } from './store.ts';

// -- automatic downloads (the room's list, alongside a stream): one at a time across tabs (a lock),
// each item tried NEXT_TRIES times at most (a failure that can't pass, NEXT_HARD: not again now).
// Never fetched by themselves: copies deleted here, watched or by hand (idx.done).
export const NEXT_TRIES = 2;
const NEXT_HARD = new Set<unknown>(['refuse', 'space', 'forbidden', 'permission', 'nofolder', 'unsupported', 'budget']);
// The first of eps that isn't saved, deleted here, or tried out, downloaded automatically while
// still() holds. -> 'none' (nothing to do, or stopped), 'more' (one saved: look again), 'later'.
export function autoWanted(ep: Item): boolean {
  const id = String(ep.Id).toLowerCase();
  return !(recState(st.idx?.copies[id]) === 'done' || deletedHere(id) || triesOf(id) >= NEXT_TRIES);
}
type Fetched = 'none' | 'more' | 'later';
export function autoFetch(eps: Item[], still: () => boolean, shared?: boolean): Promise<Fetched> {
  const ep = eps.find(autoWanted);
  if (!ep) return resolved<Fetched>('none');
  if (st.job) return resolved<Fetched>('later');
  const id = String(ep.Id).toLowerCase();
  return resolved().then(() =>
    streamOnly()
      ? 'none'
      : withLockIfFree<Fetched, Fetched>(
          'wp-lc-auto',
          () => {
            if (!still() || st.job) return 'later';
            tries.set(id, triesOf(id) + 1);
            toast(
              shared ? 'Downloading ahead alongside the stream: ' + itemName(ep) : 'Downloading ahead: ' + itemName(ep)
            );
            const had = heldOf(id),
              dl = download(id, true);
            const j = jobNow();
            if (shared && j?.itemId === id) j.share = true; // (download sets st.job at once)
            return dl.then(code => {
              if (!code) return 'more';
              if (code === 'stopped' || code === 'streamonly') return 'none';
              if (code === 'slot' || code === 'slotdown' || code === 'elsewhere') {
                untry(id);
                return 'later';
              }
              if (NEXT_HARD.has(code)) {
                toast('Not downloaded ahead — ' + st.note);
                return 'none';
              }
              if (heldOf(id) > had) untry(id); // it got further (kept to resume): not a wasted try
              return 'later';
            });
          },
          'later'
        )
  );
}
function heldOf(id: string): number {
  const r = st.idx?.copies[id];
  return r && !r.complete ? r.bytes || 0 : 0;
}

// An automatic download gives the bandwidth back to a stream: stopped, its committed parts kept to
// resume later when it can, and not counted as one of its NEXT_TRIES (a pause/play or two would
// otherwise give an episode up for good). Verifying: every byte is already here.
export function pauseAuto(): void {
  const j = st.job;
  if (!j?.auto || j.state === 'verifying') return;
  untry(j.itemId);
  stop('stream');
  toast(
    canResume(j.rec)
      ? "Paused downloading ahead: you're streaming. It picks up where it stopped."
      : "Stopped downloading ahead: you're streaming now."
  );
}
