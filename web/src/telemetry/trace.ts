// ---- startup trace helpers ----
// Where an item change spends its time, per viewer: one "startup" record from the trigger
// (the room's 'trace': a load began) until the item plays. Requests come from Resource Timing
// (passive: nothing is wrapped).
import type { NowItem } from '../room/host.ts';

// "Series S01E02 Title" for episodes, plain Name otherwise — from a Sessions DTO item.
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

// A request URL as a short, id-free path: no origin, no query (api_key), ids -> ":id".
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
// Is `url` on the same origin as one of `bases` (absolute addresses; '' for one not known)? Asked of the
// whole URL, before normPath drops its host. An address is compared as the browser reads it: Jellyfin's
// is as an admin typed it.
export function isFrom(url: string, bases: string[]): boolean {
  const o = originOf(url);
  return !!o && bases.some(b => originOf(b) === o);
}

// The mark a request stands for, '' for a request worth listing but unnamed, null for noise.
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
  // what PlaybackInfo waits on (room-player.js loadItem): the item, and the page's first speed test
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

/** When each thing first happened in a trace, ms from its start. What a row is made of, so no Map. */
export type MarkName =
  `${ResMark}_${'s' | 'e'}` | 'vload' | 'vmeta' | 'vcan' | 'vwait' | 'vplay' | 'tlready' | 'needclick' | 'shown';
export type Marks = { [K in MarkName]?: number };

// First occurrence wins: "when did this FIRST happen" is the question.
export function addMark(marks: Marks, name: MarkName, ms: number): Marks {
  if (!(name in marks) && ms >= 0) marks[name] = Math.round(ms);
  return marks;
}

/** A request in the row: its mark or path, when it went out, how long it took, ms. */
export interface Request {
  p: string;
  s: number;
  d: number;
}
export interface Trace {
  t0: number; // on performance.now()'s clock
  wall: number; // on Date.now()'s
  trigger: string;
  marks: Marks;
  res: Request[];
  segs: number;
  hidden0: boolean;
  held?: boolean;
}
export type TraceEnd = 'done' | 'paused' | 'timeout' | 'superseded' | 'pagehide';

const TRACE_MAX_MS = 60000;
// Done once playing. A load that never plays (a wedge) posts at the 60 s cap. A load into a
// paused room (held) won't play until someone presses play: it's over once it could.
export function traceDone(tr: Pick<Trace, 't0' | 'marks' | 'held'>, nowMs: number): TraceEnd | '' {
  if (nowMs - tr.t0 > TRACE_MAX_MS) return 'timeout';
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
