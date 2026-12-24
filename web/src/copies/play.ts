import { codeOf, thrown } from '../shared/errors.ts';
import type { ItemSource } from '../shared/jellyfin.ts';
import type { CopyRecord, Sound } from './index-file.ts';
import type { Job } from './job.ts';
import { canResume, recState } from './record.ts';

// Whether a download stands aside while the room's player loads item id: one this page started by itself,
// that picks up where it stopped. Not the very copy being loaded, nor one with every byte here.
type Loading = Pick<Job, 'auto' | 'state' | 'itemId'> & { rec?: Pick<CopyRecord, 'kind' | 'ver'> };
export function standsAside(j: Loading | null, id: string): boolean {
  return !!j?.auto && j.state !== 'verifying' && canResume(j.rec) && j.itemId !== String(id).toLowerCase();
}

// -- the party room's player: whether a whole copy plays, and if not why (the `reason` of its play row) --
// o: {enabled (null until config.json answers), idx (the index is read), streamOnly, playOff, rec,
//     downloading, deleted (by hand here), gaveUp (tried out), listed (on the room's list)}. '': it can
interface CopyCase {
  enabled: boolean | null;
  idx: boolean;
  streamOnly: boolean;
  playOff: boolean;
  rec: Pick<CopyRecord, 'stale' | 'complete'> | null | undefined;
  downloading: boolean;
  deleted: boolean;
  gaveUp: boolean;
  listed: boolean;
}
export function copyWhy(o: CopyCase): string {
  if (o.enabled === false) return 'off';
  if (!o.enabled || !o.idx) return 'not-ready';
  if (o.streamOnly) return 'streaming-only';
  if (o.playOff) return 'play-off';
  const state = recState(o.rec);
  if (state === 'done') return '';
  if (o.downloading) return 'downloading';
  if (state !== 'none') return state; // (stale, partial)
  return o.deleted ? 'deleted-here' : o.gaveUp ? 'gave-up' : o.listed ? 'queued' : 'not-listed';
}
// What changed about the file a copy was made of, by its PlaybackInfo source: 'size' (the file itself:
// the copy is stale), 'id' (another source of the item: only not this copy's), '' (nothing)
type Made = Pick<CopyRecord, 'msId' | 'sourceSize'>;
export function sourceDiff(rec: Made, ms: Pick<ItemSource, 'Id' | 'Size'>): '' | 'id' | 'size' {
  if (String(ms.Id).toLowerCase() !== String(rec.msId).toLowerCase()) return 'id';
  return rec.sourceSize && ms.Size && ms.Size !== rec.sourceSize ? 'size' : '';
}
// whether a copy plays the sound asked for (want: a track's index; null or negative: none asked for).
// What it plays is its own track, not Jellyfin's default: a show's sound can be set to another
export function soundFits(
  rec: { audio?: Pick<Sound, 'index'> | null },
  ms: Pick<ItemSource, 'DefaultAudioStreamIndex'>,
  want: number | null | undefined
): boolean {
  return want == null || want < 0 || want === (rec.audio ? rec.audio.index : ms.DefaultAudioStreamIndex);
}
// a copy that can't be read is lost only if a part is the wrong size or isn't there: anything else
// (the folder's permission, a busy disk) may pass, and a stale copy is deleted in 2 days
export function copyGone(e: unknown): boolean {
  return codeOf(e) === 'damaged' || thrown(e).name === 'NotFoundError';
}
// What roomTick serves now: the episodes on the list before its movies, whose first window can be the
// whole movie at the default budget and would starve them. wanted(ep): autoFetch would fetch it.
export function roomOrder<T>(eps: T[], movies: unknown[], wanted: (ep: T) => boolean): 'eps' | 'movies' | '' {
  return eps.some(wanted) ? 'eps' : movies.length ? 'movies' : '';
}
