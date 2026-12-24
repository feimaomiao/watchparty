// Skip Intro, and the countdown to what comes next.
import type { Item, readSegments } from '../shared/jellyfin.ts';
import type { Shaped } from '../shared/shape.ts';
import type { Timeline } from './app.ts';
import { dropHeld, targetPos } from './timeline.ts';
import { epLabel } from './words.ts';

// -- skip and up next (spec 2026-11-06) --
type Segment = NonNullable<Shaped<typeof readSegments>['Items']>[number];
/** A stretch of the item the Skip button offers to pass, s. */
export interface Span {
  type: string;
  label: string;
  start: number;
  end: number;
}
type On = Timeline | null | undefined;

const SEG_LABEL: ReadonlyMap<string, string> = new Map([
  ['Intro', 'Skip Intro'],
  ['Recap', 'Skip Recap'],
  ['Outro', 'Skip Credits'],
  ['Preview', 'Skip Preview']
]);
const SEG_MIN_S = 2; // a shorter segment isn't worth a button
const SEG_JOIN_S = 2; // a Preview this close after an Outro is one span with it
const SKIP_LEFT_S = 2; // this close to the item's end there's nothing left to skip
const TAIL_S = 2; // a span ending this close to the item's end reaches it
const UPNEXT_S = 15; // the countdown (timeline.py's next_at is where it ends)
const AUTO_LEFT_S = 1; // a deadline this close to the end: tl-ended moves the room, no auto
// Jellyfin's MediaSegments Items -> [{type, label, start, end}] in seconds, sorted. end: the item's
// (0 = unknown: nothing to clamp to).
export function parseSegments(items: Segment[] | null | undefined, end: number): Span[] {
  const out: Span[] = [],
    merged: Span[] = [];
  for (const x of items ?? []) {
    const label = SEG_LABEL.get(x.Type);
    if (!label) continue;
    const s = x.StartTicks / 1e7,
      e = end > 0 ? Math.min(x.EndTicks / 1e7, end) : x.EndTicks / 1e7;
    if (e - s >= SEG_MIN_S) out.push({ type: x.Type, label, start: s, end: e });
  }
  out.sort((a, b) => a.start - b.start);
  for (const x of out) {
    const last = merged.at(-1);
    if (last && last.type === 'Outro' && x.type === 'Preview' && x.start <= last.end + SEG_JOIN_S)
      last.end = Math.max(last.end, x.end);
    else merged.push(x);
  }
  return merged;
}
// Whether nothing worth staying for comes after this span: Intro and Recap never are that.
function reachesEnd(seg: Span, end: number): boolean {
  return seg.type !== 'Intro' && seg.type !== 'Recap' && seg.end >= end - TAIL_S;
}
// The Skip button at room position pos, half-open spans: {label, act: 'seek' | 'next', to}, or null.
// queued: a press on the tail moves the room on; else it goes to the end and the last second plays out.
export function skipAction(
  segs: Span[],
  pos: number,
  end: number,
  queued: boolean
): { label: string; act: 'seek' | 'next'; to: number } | null {
  if (!(end > 0) || end - pos < SKIP_LEFT_S) return null;
  const x = segs.find(s => pos >= s.start && pos < s.end);
  if (!x) return null;
  const tail = reachesEnd(x, end);
  return { label: x.label, act: tail && queued ? 'next' : 'seek', to: tail ? end : x.end };
}
// Where the countdown starts: the span reaching the end, else UPNEXT_S before it (null: end unknown).
export function upNextStart(segs: Span[], end: number): number | null {
  if (!(end > 0)) return null;
  return segs.find(s => reachesEnd(s, end))?.start ?? Math.max(0, end - UPNEXT_S);
}
export function upNextDeadline(start: number, end: number): number {
  return Math.min(start + UPNEXT_S, end);
}
// The position to arm (tl-next arm), or null for not now: only inside the countdown. A seek past
// its deadline arms nothing, or the room would jump at once; the item plays out and tl-ended moves it.
export function upNextArm(tl: On, now: number, segs: Span[], end: number): number | null {
  if (!tl || tl.phase !== 'playing' || tl.nextAt != null || tl.stay || !tl.queue?.length) return null;
  const start = upNextStart(segs, end);
  if (start === null) return null;
  const dl = upNextDeadline(start, end),
    pos = targetPos(tl, now);
  return pos >= start && pos < dl ? dl : null;
}
// The up-next panel at server time now: {text, title, go, cancel, auto}, or null for none. The count is
// the server's number against the room's position, so a pause or a stall freezes it. next: the queued
// item's details, if they're in. auto: say tl-next auto now (never past a viewer who dropped: refused).
export interface NextView {
  text: string;
  title: string;
  go: string;
  cancel: boolean;
  auto: boolean;
}
export function upNextView(tl: On, now: number, end: number, next: Item | null | undefined): NextView | null {
  if (!tl || !tl.item || !tl.queue?.length) return null;
  const title = !next ? '' : next.Type === 'Episode' ? epLabel(next) : next.Name || '';
  if (tl.phase === 'paused' && tl.why === 'ended')
    return { text: 'Up next', title, go: 'Play next', cancel: false, auto: false };
  if (tl.nextAt == null) return null;
  const left = tl.nextAt - targetPos(tl, now),
    n = Math.max(0, Math.ceil(left));
  return {
    text: n ? 'Up next in ' + n : 'Up next',
    title,
    go: 'Play now',
    cancel: true,
    auto:
      left <= 0 && (tl.phase === 'playing' || tl.phase === 'waiting') && !dropHeld(tl) && end - tl.nextAt >= AUTO_LEFT_S
  };
}
// The next item made ready before the room is on it (room-player.js, aheadTick). aheadDue: from AHEAD_S
// before the countdown to it can start; a pause there keeps what's ready but starts nothing.
const AHEAD_S = 60;
export function aheadDue(tl: On, pos: number, start: number | null): boolean {
  return !!tl?.queue?.length && start !== null && pos >= start - AHEAD_S;
}
// Whether the connection can carry the next file beside what plays now, which comes first. here: what plays is
// on this disk; left: s to its end; ahead: s of it loaded; link: the connection as usually measured (0:
// unknown), now: as measured just now (0: not); need: the higher of the two files' rates, bits/s.
const AHEAD_BANK_S = 8,
  AHEAD_LINK = 3;
export function aheadFits(o: {
  here: boolean;
  left: number;
  ahead: number;
  link: number;
  now: number;
  need: number;
}): boolean {
  if (o.here || o.left - o.ahead <= 0.5) return true;
  const link = o.now > 0 ? Math.min(o.now, o.link || o.now) : o.link;
  return o.ahead >= AHEAD_BANK_S && o.need > 0 && link >= AHEAD_LINK * o.need;
}
