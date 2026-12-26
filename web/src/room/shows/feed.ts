import type { Item } from '../../shared/jellyfin.ts';
import type { CopyStateIn } from '../../shared/protocol.gen.ts';
import { copyFeed, downloadPlan } from '../shows.ts';
import { episodesOf, feedN, infoOf } from './ahead.ts';
import { R } from '../page/core.ts';

const queued = new Map<string, Item | null>();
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
export function feedCopies(): void {
  const lc = window.__wpLocalCopy;
  if (!lc) return;
  const n = feedN(),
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
export function sendCopyState(): void {
  const { P, TL } = R;
  if (!P || TL?.item !== P.item) return;
  const { state, eta } = R.sayHealth(false),
    budget = window.__wpLocalCopy?.budget() ?? 0;
  if (R.send({ type: 'copy-state', item: P.item, budget, ...here(), state, eta })) R.sayHealth(true);
}
