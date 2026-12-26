import type { NowItem } from '../room/host.ts';

const pad2 = (n: number): string => (n < 10 ? '0' : '') + n;
export function itemLabel(it: Omit<NowItem, 'Id'> | null | undefined): string {
  if (!it) return '';
  const name = it.Name || '';
  if (it.SeriesName) {
    const se =
      it.ParentIndexNumber != null && it.IndexNumber != null
        ? 'S' + pad2(it.ParentIndexNumber) + 'E' + pad2(it.IndexNumber) + ' '
        : '';
    return (it.SeriesName + ' ' + se + name).replace(/\s+/g, ' ').trim();
  }
  return name;
}

export function normPath(url: string): string {
  return url
    .replace(/\?[^]*$/, '')
    .replace(/^[a-z]+:\/\/[^/]*/i, '')
    .replace(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi, ':id')
    .slice(0, 60);
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}
export function isFrom(url: string, bases: string[]): boolean {
  const o = originOf(url);
  return !!o && bases.some(b => originOf(b) === o);
}

const RES_RULES = [
  [/\/PlaybackInfo$/i, 'pbinfo'],
  [/\/Sessions\/Playing\/Stopped$/i, 'stopped'],
  [/\/Sessions\/Playing\/Progress$/i, null],
  [/\/Sessions\/Playing$/i, 'started'],
  [/\/Videos\/ActiveEncodings/i, 'encdel'],
  [/\/master\.m3u8$/i, 'master'],
  [/\/main\.m3u8$/i, 'main'],
  [/\/hls1\/.*\/-?\d+\.(mp4|m4s|ts)$/i, 'seg'],
  [/\/Videos\/:id\/stream(\.\w+)?$/i, 'stream'],
  [/\/MediaSegments\//i, 'mseg'],
  [/\/Users\/:id\/Items\/:id$/i, 'item'],
  [/\/Playback\/BitrateTest$/i, 'btest'],
  [/\/Subtitles\//i, 'subs'],
  [/\/Images\//i, null],
  [/\/(telemetry|healthz)$/i, null]
] as const;
type ResMark = NonNullable<(typeof RES_RULES)[number][1]>;
export function resMark(path: string): ResMark | '' | null {
  for (const [rule, name] of RES_RULES) if (rule.test(path)) return name;
  return '';
}

export type MarkName =
  `${ResMark}_${'s' | 'e'}` | 'vload' | 'vmeta' | 'vcan' | 'vwait' | 'vplay' | 'tlready' | 'needclick' | 'shown';
export type Marks = { [K in MarkName]?: number };

export function addMark(marks: Marks, name: MarkName, ms: number): Marks {
  if (!(name in marks) && ms >= 0) marks[name] = Math.round(ms);
  return marks;
}

export interface Request {
  p: string;
  s: number;
  d: number;
}
export interface Trace {
  t0Perf: number;
  wallMs: number;
  trigger: string;
  marks: Marks;
  res: Request[];
  segs: number;
  hidden0: boolean;
  held?: boolean;
}
export type TraceEnd = 'done' | 'paused' | 'timeout' | 'superseded' | 'pagehide';

const TRACE_MAX_MS = 60000;
export function traceDone(tr: Pick<Trace, 't0Perf' | 'marks' | 'held'>, nowPerf: number): TraceEnd | '' {
  if (nowPerf - tr.t0Perf > TRACE_MAX_MS) return 'timeout';
  if (tr.held && 'vcan' in tr.marks) return 'paused';
  if ('vplay' in tr.marks) return 'done';
  return '';
}

export function resString(list: Request[]): string {
  let out = '';
  for (const r of list) {
    const piece = r.p + '@' + r.s + '+' + r.d;
    if (out.length + piece.length + 1 > 1800) break;
    out += (out ? ';' : '') + piece;
  }
  return out;
}
