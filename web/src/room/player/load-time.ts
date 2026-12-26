import { parseJson } from '../../shared/json.ts';
import { number, shape } from '../../shared/shape.ts';
import type { Reader, Shaped } from '../../shared/shape.ts';
import type { Player } from '../app.ts';
import { usualLoad } from '../loading.ts';
import { pref, setPref } from '../page/prefs.ts';

const KEY = 'wp_room_load',
  MAX_MS = 60000;
type How = 'copy' | 'file' | 'stream';
const how: Reader<How> = x => (x === 'copy' || x === 'file' || x === 'stream' ? x : undefined);
const readLoads = shape({}, { copy: number, file: number, stream: number, last: how });

let loads: Shaped<typeof readLoads> | null = null;
const kept = (): Shaped<typeof readLoads> => (loads ??= readLoads(parseJson(pref(KEY, ''))) ?? {});
const howOf = (p: Player): How | undefined =>
  p.stage !== 'media' ? kept().last : p.copy ? 'copy' : p.kind === 'file' ? 'file' : 'stream';

export function usualLoadMs(p: Player): number {
  const as = howOf(p);
  return (as && kept()[as]) || 0;
}
export function loadTook(p: Player): void {
  if (p.hadPicture) return;
  p.hadPicture = true;
  if (p.hidden0 || document.hidden || p.tries || p.early === 'media') return;
  const m = kept(),
    as = howOf(p);
  if (!as) return;
  m[as] = usualLoad(m[as] ?? 0, Math.min(MAX_MS, Date.now() - p.t0));
  m.last = as;
  setPref(KEY, JSON.stringify(m));
}
