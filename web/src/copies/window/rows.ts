import type { CopyRecord, RollRecord } from '../index-file.ts';
import { copyMeta, groupCopies, recState, rollBytes } from '../record.ts';
import { sizeText } from '../../shared/size.ts';

export interface CopyRow {
  readonly kind: 'copy';
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly about: string;
  readonly inGroup: boolean;
  readonly mark: 'watched' | 'unwatched' | '';
}
export interface GroupRow {
  readonly kind: 'group';
  readonly key: string;
  readonly label: string;
  readonly about: string;
  readonly inGroup: boolean;
  readonly ids: readonly string[];
  readonly seriesId: string | null;
}
export type Row = CopyRow | GroupRow;
export interface RollRow {
  readonly key: string;
  readonly id: string;
  readonly name: string;
  readonly about: string;
}

export interface Now {
  readonly at: number;
  readonly downloading: string | null;
  readonly onScreen: (id: string) => boolean;
  readonly episodeMs: number;
  readonly movieMs: number;
}

export function watchedNote(rec: CopyRecord, now: Now): string {
  if (!rec.watched) return '';
  const wait = copyMeta(rec).kind === 'episode' ? now.episodeMs : now.movieMs;
  if (!wait || now.onScreen(rec.itemId)) return ' · watched';
  const left = Math.max(0, wait - (now.at - (rec.seen || rec.watched))) / 1000;
  return (
    ' · watched, deleted in ' +
    (left >= 2 * 86400
      ? Math.round(left / 86400) + ' days'
      : left >= 5400
        ? Math.round(left / 3600) + ' h'
        : Math.max(1, Math.round(left / 60)) + ' min')
  );
}

function copyRow(rec: CopyRecord, label: string, inGroup: boolean, now: Now): CopyRow {
  const state = recState(rec),
    live = now.downloading === rec.itemId;
  return {
    kind: 'copy',
    key: 'copy:' + rec.itemId,
    id: rec.itemId,
    label: label,
    title: rec.name || label,
    about: live
      ? 'downloading'
      : state === 'done'
        ? sizeText(rec.bytes) + watchedNote(rec, now)
        : state === 'stale'
          ? 'outdated'
          : 'stopped at ' + sizeText(rec.bytes),
    inGroup: inGroup,
    mark: state !== 'done' || live ? '' : rec.watched ? 'unwatched' : 'watched'
  };
}

const two = (n: number): string => ('0' + n).slice(-2);

export function copyRows(copies: CopyRecord[], now: Now): Row[] {
  const { movies, series } = groupCopies(copies),
    rows: Row[] = movies.map(rec => copyRow(rec, rec.name || '', false, now));
  for (const s of series) {
    const all = s.seasons.flatMap(se => se.rows.map(r => r.rec));
    rows.push({
      kind: 'group',
      key: 'series:' + s.key,
      label: s.name,
      about: s.count + ' episode' + (s.count === 1 ? '' : 's') + ' · ' + sizeText(s.bytes),
      inGroup: false,
      ids: all.map(rec => rec.itemId),
      seriesId: all.find(rec => rec.seriesId)?.seriesId ?? null
    });
    for (const se of s.seasons) {
      if (s.seasons.length > 1)
        rows.push({
          kind: 'group',
          key: 'season:' + s.key + ':' + se.season,
          label: 'Season ' + se.season,
          about: se.rows.length + ' · ' + sizeText(se.bytes),
          inGroup: true,
          ids: se.rows.map(r => r.rec.itemId),
          seriesId: null
        });
      for (const r of se.rows)
        rows.push(
          copyRow(r.rec, 'S' + two(se.season) + 'E' + two(r.episode) + (r.title ? ' · ' + r.title : ''), true, now)
        );
    }
  }
  return rows;
}

export const rollRows = (rolls: readonly RollRecord[]): RollRow[] =>
  rolls.map(r => ({
    key: 'roll:' + r.itemId,
    id: r.itemId,
    name: r.name || '',
    about: 'in pieces: ' + sizeText(rollBytes(r))
  }));

export function totalText(copies: number, rolls: readonly RollRecord[], used: number, may: number): string {
  const rolled = rolls.reduce((sum, r) => sum + rollBytes(r), 0),
    movies = rolls.length + ' movie' + (rolls.length === 1 ? '' : 's');
  return (
    `${copies} cop${copies === 1 ? 'y' : 'ies'}, ${sizeText(used - rolled)}` +
    (rolls.length ? `; ${movies} in pieces, ${sizeText(rolled)}` : '') +
    ` (party copies may use ${sizeText(may)}).`
  );
}
