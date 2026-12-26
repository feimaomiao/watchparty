import { codeOf, thrown } from '../shared/errors.ts';
import type { ItemSource } from '../shared/jellyfin.ts';
import type { CopyRecord, Sound } from './index-file.ts';
import type { Job } from './job.ts';
import { canResume, recState } from './record.ts';

type Loading = Pick<Job, 'auto' | 'state' | 'itemId'> & { rec?: Pick<CopyRecord, 'kind' | 'ver'> };
export function standsAside(j: Loading | null, id: string): boolean {
  return !!j?.auto && j.state !== 'verifying' && canResume(j.rec) && j.itemId !== String(id).toLowerCase();
}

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
  if (state !== 'none') return state;
  return o.deleted ? 'deleted-here' : o.gaveUp ? 'gave-up' : o.listed ? 'queued' : 'not-listed';
}
type Made = Pick<CopyRecord, 'msId' | 'sourceSize'>;
export function sourceDiff(rec: Made, ms: Pick<ItemSource, 'Id' | 'Size'>): '' | 'id' | 'size' {
  if (String(ms.Id).toLowerCase() !== String(rec.msId).toLowerCase()) return 'id';
  return rec.sourceSize && ms.Size && ms.Size !== rec.sourceSize ? 'size' : '';
}
export function soundFits(
  rec: { audio?: Pick<Sound, 'index'> | null },
  ms: Pick<ItemSource, 'DefaultAudioStreamIndex'>,
  want: number | null | undefined
): boolean {
  return want == null || want < 0 || want === (rec.audio ? rec.audio.index : ms.DefaultAudioStreamIndex);
}
export function copyGone(e: unknown): boolean {
  return codeOf(e) === 'damaged' || thrown(e).name === 'NotFoundError';
}
export function roomOrder<T>(eps: T[], movies: unknown[], wanted: (ep: T) => boolean): 'eps' | 'movies' | '' {
  return eps.some(wanted) ? 'eps' : movies.length ? 'movies' : '';
}
