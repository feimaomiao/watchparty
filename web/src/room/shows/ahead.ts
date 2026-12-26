import { readItems, type Item } from '../../shared/jellyfin.ts';
import type { ShowWire } from '../../shared/protocol.gen.ts';
import { healPlayedNext, keyOf } from '../shows.ts';
import { R } from '../page/core.ts';

const OLD_MS = 600000;
const infos = new Map<string, Item>();
const next = new Map<string, { from: string; n: number; episodes: readonly Item[]; at: number }>();

export function aheadN(): number {
  const lc = window.__wpLocalCopy;
  if (lc) return lc.ahead();
  const v = R.pref('wp_lc_ahead', ''),
    n = v === '' ? 2 : Math.floor(+v);
  return n >= 0 && n <= 9 ? n : 2;
}
export const feedN = (): number => Math.max(1, aheadN());
export const infoOf = (key: string): Item | undefined => infos.get(key);
export function nameOf(key: string): string {
  const it = infos.get(key);
  if (!it) return '…';
  return (it.Name ?? '') + (it.Type === 'Movie' && it.ProductionYear ? ` (${it.ProductionYear})` : '');
}
export function episodesOf(x: ShowWire, n = aheadN()): readonly Item[] {
  const known = x.series ? next.get(x.series) : undefined;
  return known && known.from === x.next ? known.episodes.slice(0, n) : [];
}

const episodesFrom = async (series: string, from: string, more: string): Promise<readonly Item[]> =>
  readItems(await R.jf(`/Shows/${series}/Episodes?userId=${R.A?.user}&startItemId=${from}&${more}`))?.Items ?? [];
const nextIs = (series: string, episode: string) => R.send({ type: 'shows', op: 'next', series, next: episode });

export async function advanceShow(series: string, episode: string, by: number): Promise<void> {
  const show = R.showOf(series);
  if (!show) return;
  if (!by) {
    if (show.next !== episode) nextIs(series, episode);
    return;
  }
  try {
    const e = (await episodesFrom(series, episode, 'limit=2&fields='))[by];
    if (e && show.next !== e.Id) nextIs(series, e.Id);
  } catch {}
}

const healed = new Set<string>();
function heal(x: ShowWire & { series: string }, episodes: readonly Item[]) {
  const show = R.showOf(x.series),
    key = `${x.series}:${x.next}`;
  if (show?.next !== x.next || healed.has(key)) return;
  const to = healPlayedNext(episodes, show, R.TL?.item);
  if (!to) return;
  healed.add(key);
  if ('id' in to) nextIs(x.series, to.id);
  else void advanceShow(x.series, to.after, 1);
}

export async function lookUp(list: readonly ShowWire[]): Promise<void> {
  const me = R.A?.user;
  if (!me) return;
  const n = feedN(),
    unknown = list.map(keyOf).filter(key => !infos.has(key));
  async function names() {
    if (!unknown.length) return;
    for (const it of readItems(await R.jf(`/Items?userId=${me}&Ids=${unknown.join(',')}`))?.Items ?? [])
      infos.set(it.Id, it);
  }
  async function episodes(x: ShowWire) {
    const { series, next: from } = x,
      known = series ? next.get(series) : undefined;
    if (!series || !from) return;
    if (known?.from === from && known.n >= n && Date.now() - known.at < OLD_MS) return;
    const all = await episodesFrom(series, from, `limit=${Math.max(2, n)}&fields=MediaSources`);
    if (R.showOf(series)?.next !== from) return;
    next.set(series, { from, n, episodes: all, at: Date.now() });
    heal({ ...x, series }, all);
  }
  await Promise.allSettled([names(), ...list.map(episodes)]);
}
