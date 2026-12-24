import { valuesOf } from '../shared/dict.ts';
import type { Item } from '../shared/jellyfin.ts';
import type { CopyRecord, RollRecord } from './index-file.ts';

export function mimeOf(container: string | undefined): string {
  return container === 'mkv' ? 'video/x-matroska' : container === 'webm' ? 'video/webm' : 'video/mp4';
}

function pad3(n: number): string {
  return ('00' + n).slice(-3);
}
export function partName(i: number): string {
  return 'part-' + pad3(i) + '.bin';
}
// a copy's own: one that came in pieces (local-copy-roll.js settle) keeps their names (rec.pre)
export function recPart(rec: Pick<CopyRecord, 'pre'>, i: number): string {
  return rec.pre ? rec.pre + i : partName(i);
}
const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]+/g;
// the copy's folder name: readable in a folder store, unique by the item id
function cleanName(n: string | undefined): string {
  return (n || '')
    .replace(FORBIDDEN, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
}
/** What a name is made of: Jellyfin's item, as far as it goes. */
type Named = Pick<Item, 'Id' | 'Type' | 'Name' | 'SeriesName' | 'ParentIndexNumber' | 'IndexNumber' | 'ProductionYear'>;
export function dirName(item: Named): string {
  let n =
    item.Type === 'Episode' && item.SeriesName
      ? item.SeriesName +
        ' - S' +
        ('0' + (item.ParentIndexNumber || 0)).slice(-2) +
        'E' +
        ('0' + (item.IndexNumber || 0)).slice(-2) +
        ' - ' +
        (item.Name || '')
      : (item.Name || 'Item') + (item.ProductionYear ? ' (' + item.ProductionYear + ')' : '');
  n = cleanName(n).slice(0, 110);
  return (n || 'Item') + ' [' + item.Id.slice(0, 8) + ']';
}
// What a copy is: {kind: 'episode'|'movie', seriesId, series, season, episode, title}. Anything
// not an episode counts as a movie -- kept by default, never swept as an episode.
export type CopyMeta =
  | { kind: 'episode'; seriesId: string | null; series: string; season: number; episode: number; title: string }
  | { kind: 'movie'; title: string };
type Described = Pick<CopyRecord, 'type' | 'seriesId' | 'series' | 'season' | 'episode' | 'title' | 'name'>;
export function copyMeta(rec: Described): CopyMeta {
  if (rec.type === 'Episode')
    return {
      kind: 'episode',
      seriesId: rec.seriesId || null,
      series: rec.series || '',
      season: rec.season || 0,
      episode: rec.episode || 0,
      title: rec.title || ''
    };
  return { kind: 'movie', title: rec.name || '' };
}
// The copies list: movies by name, then series by name -> seasons -> episodes in order.
type Listed = Described & Pick<CopyRecord, 'bytes'>;
interface Season<T> {
  season: number;
  bytes: number;
  rows: { rec: T; episode: number; title: string }[];
}
export function groupCopies<T extends Listed>(recs: T[]) {
  const movies: T[] = [],
    by = new Map<
      string,
      { key: string; name: string; bytes: number; count: number; seasons: Map<number, Season<T>> }
    >();
  for (const rec of recs) {
    const m = copyMeta(rec);
    if (m.kind !== 'episode') {
      movies.push(rec);
      continue;
    }
    const key = cleanName(m.series).toLowerCase();
    const g = by.get(key) ?? { key: key, name: m.series, bytes: 0, count: 0, seasons: new Map<number, Season<T>>() };
    by.set(key, g);
    const s = g.seasons.get(m.season) ?? { season: m.season, bytes: 0, rows: [] };
    g.seasons.set(m.season, s);
    s.rows.push({ rec: rec, episode: m.episode, title: m.title });
    s.bytes += rec.bytes || 0;
    g.bytes += rec.bytes || 0;
    g.count++;
  }
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  for (const g of by.values()) for (const s of g.seasons.values()) s.rows.sort((a, b) => a.episode - b.episode);
  return {
    movies: movies.sort((a, b) => byName(a.name || '', b.name || '')),
    series: [...by.values()]
      .map(g => ({ ...g, seasons: [...g.seasons.values()].sort((a, b) => a.season - b.season) }))
      .sort((a, b) => byName(a.name, b.name))
  };
}
// whether a watched copy is due for deletion: an episode once off screen for graceMs (if clean),
// a movie once off screen for movieMs (0: movies are kept). An outdated copy (the library file
// changed: never played again) goes STALE_MS after it was found out.
export const STALE_MS = 2 * 86400000;
interface DropRules {
  clean: boolean;
  graceMs: number;
  movieMs: number;
  staleMs?: number;
  roomItems?: Record<string, true> | null; // the party rooms are on them
}
type Watched = Pick<CopyRecord, 'itemId' | 'stale' | 'staleAt' | 'watched' | 'seen'> & Described;
export function dueForDrop(rec: Watched, now: number, o: DropRules): boolean {
  if (rec.stale) return !!rec.staleAt && now - rec.staleAt >= (o.staleMs || STALE_MS);
  if (!rec.watched) return false;
  if (o.roomItems?.[rec.itemId]) return false; // a party room is still on it (/copies/rooms)
  const off = now - (rec.seen || rec.watched);
  return copyMeta(rec).kind === 'episode' ? o.clean && off >= o.graceMs : o.movieMs > 0 && off >= o.movieMs;
}
// the record's state for the UI: none | partial | done | stale
export type RecState = 'none' | 'partial' | 'done' | 'stale';
export function recState(rec: Pick<CopyRecord, 'stale' | 'complete'> | null | undefined): RecState {
  if (!rec) return 'none';
  if (rec.stale) return 'stale';
  return rec.complete ? 'done' : 'partial';
}
// a copy played as far as maxPos (s) of duration (s) counts as watched at pct (0..1)
export function watchedEnough(maxPos: number, duration: number, pct: number): boolean {
  return duration > 0 && maxPos >= duration * pct;
}

// A record whose tab died mid-conversion still names its slot booking (rec.lease): the reloaded
// page frees it now instead of waiting out the server's 90 s TTL, during which the dead booking
// reads as someone else's and keeps Download off. -> the /copies/slot body, or null; clears it.
export function reloadFree(rec: Pick<CopyRecord, 'lease'> | null | undefined) {
  const lease = rec?.lease;
  if (rec) delete rec.lease;
  return typeof lease === 'string' && lease
    ? ({ op: 'free', lease: lease, outcome: 'stopped', why: 'page reloaded' } as const)
    : null;
}

// A download that stopped part-way resumes after its last committed part: an original from
// Jellyfin's /Download with a Range header; a conversion from the server's copy cache only from
// that very file (the ver /copies/slot gave: the cache may have fetched it again since, and a
// conversion run twice is not the same bytes); anything else starts over.
export function canResume(rec: Pick<CopyRecord, 'kind' | 'ver'> | null | undefined): boolean {
  return !!rec && (rec.kind === 'original' || !!rec.ver);
}
// prev: the saved record; plan: what this download is now; ver: the server file's, if from the cache
type Partly = Pick<CopyRecord, 'stale' | 'complete' | 'bytes' | 'kind' | 'msId' | 'ver'>;
export function keepPartial(
  prev: Partly | null | undefined,
  plan: { how: string; msId?: string },
  ver: string | null | undefined
): boolean {
  if (!prev || prev.stale || prev.complete || !prev.bytes || prev.kind !== plan.how || prev.msId !== plan.msId)
    return false;
  return plan.how === 'original' || (!!ver && prev.ver === ver);
}
// -> where the bytes come from: { url, range: 'bytes=N-' | undefined, from }; at, to (exclusive): that
// stretch of it, of one that can resume
export interface Stretch {
  url: string;
  range?: string;
  from: number;
}
export function fetchFrom(
  rec: Pick<CopyRecord, 'bytes' | 'kind' | 'ver'>,
  url: string,
  ver?: string | null,
  at?: number,
  to?: number | null
): Stretch {
  if (at == null) at = rec.bytes;
  if (!at && !to) return { url: url, from: 0 };
  if (rec.kind === 'original') return { url: url, range: 'bytes=' + at + '-' + (to ? to - 1 : ''), from: at };
  if (rec.ver && rec.ver === ver)
    return { url: url + '&from=' + at + (to ? '&to=' + to : '') + '&ver=' + encodeURIComponent(ver), from: at };
  return { url: url, from: 0 };
}
/** The bytes a movie in pieces holds. */
export function rollBytes(roll: Partial<Pick<RollRecord, 'init' | 'parts'>>): number {
  let t = roll.init || 0;
  for (const n of valuesOf(roll.parts)) t += n || 0;
  return t;
}
// where the language picked for a series (or a movie) is remembered: the show's sound, set by a
// pick in the room's player (soundPick)
export function langKey(item: Pick<Item, 'Id' | 'SeriesId'>): string {
  return 'wp_lc_lang:' + (item.SeriesId || item.Id);
}
export function itemName(item: Pick<Item, 'Type' | 'SeriesName' | 'Name'>): string | undefined {
  return item.Type === 'Episode' && item.SeriesName ? item.SeriesName + ' — ' + item.Name : item.Name;
}
