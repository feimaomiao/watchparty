// What this browser downloads ahead (local-copy.js), and what it tells the room it holds.
import type { Item } from '../../shared/jellyfin.ts';
import type { CopyStateIn } from '../../shared/protocol.gen.ts';
import { copyFeed, downloadPlan } from '../shows.ts';
import { aheadN, episodesOf, infoOf } from './ahead.ts';
import { R } from './from-room.ts';

// The room's queue is ids: each one's item (a movie must come in pieces, never whole) is looked up once, and goes on the
// list when it is known.
const queued = new Map<string, Item | null>(); // null while asked
function queuedItems(n: number, itemOf: (id: string) => Promise<Item>): Item[] {
  const out: Item[] = [];
  for (const id of (R.TL?.queue ?? []).slice(0, n)) {
    const it = queued.get(id);
    if (it) out.push(it);
    if (it !== undefined) continue;
    queued.set(id, null);
    itemOf(id).then(
      found => {
        queued.set(id, found);
        feedCopies();
      },
      () => queued.delete(id)
    );
  }
  return out;
}
/**
 * The list's movies (their start, or where the room is in the one on now), what is queued, then the shows' episodes: at
 * least each one's next, which Download now picks from. Downloading ahead by itself still needs aheadN().
 */
export function feedCopies(): void {
  const lc = window.__wpLocalCopy;
  if (!lc) return;
  const n = Math.max(1, aheadN()),
    movies = R.SHOWS.flatMap(({ movie }) =>
      movie
        ? { Id: movie, Type: 'Movie', Name: infoOf(movie)?.Name ?? '', pos: R.TL?.item === movie ? R.curPos() : 0 }
        : []
    ),
    plan = downloadPlan(
      R.SHOWS.map(x => episodesOf(x, n)),
      n
    );
  lc.setRoomList(
    copyFeed<Item & { pos?: number }>(
      movies,
      queuedItems(n, id => lc.getItem(id)),
      plan,
      n
    )
  );
}

/** How much of it this page has, past where it is: a movie in pieces, a whole copy, or what a stream has buffered. */
function here(): Pick<CopyStateIn, 'mode' | 'ahead' | 'held'> {
  const { P } = R,
    v = P?.v;
  if (!P || !v) return { mode: 'stream', ahead: 0, held: 0 };
  if (P.roll) {
    const { aheadS, held } = P.roll.info();
    return { mode: 'pieces', ahead: aheadS, held };
  }
  if (P.copy) return { mode: 'copy', ahead: Math.max(0, (P.duration || v.duration || 0) - v.currentTime), held: 0 };
  let ahead = 0;
  for (let k = 0; k < v.buffered.length; k++)
    if (v.buffered.start(k) <= v.currentTime + 0.25 && v.currentTime < v.buffered.end(k))
      ahead = v.buffered.end(k) - v.currentTime;
  return { mode: 'stream', ahead, held: 0 };
}
/** For everyone's Settings, Shows: what this page holds of what the room plays, and how its player is doing. */
export function sendCopyState(): void {
  const { P, TL } = R;
  if (!P || TL?.item !== P.item) return;
  const { state, eta } = R.sayHealth(false),
    budget = window.__wpLocalCopy?.budget() ?? 0;
  if (R.send({ type: 'copy-state', item: P.item, budget, ...here(), state, eta })) R.sayHealth(true);
}
