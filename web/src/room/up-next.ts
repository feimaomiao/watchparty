import type { Item, readSegments } from '../shared/jellyfin.ts';
import type { Shaped } from '../shared/shape.ts';
import type { Timeline } from './app.ts';
import { dropHeld, targetPos } from './timeline.ts';
import { epLabel } from './words.ts';

type Segment = NonNullable<Shaped<typeof readSegments>['Items']>[number];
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
const SEG_MIN_S = 2;
const SEG_JOIN_S = 2;
const SKIP_LEFT_S = 2;
const TAIL_S = 2;
const UPNEXT_S = 15;
const AUTO_LEFT_S = 1;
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
function reachesEnd(seg: Span, end: number): boolean {
  return seg.type !== 'Intro' && seg.type !== 'Recap' && seg.end >= end - TAIL_S;
}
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
export function upNextStart(segs: Span[], end: number): number | null {
  if (!(end > 0)) return null;
  return segs.find(s => reachesEnd(s, end))?.start ?? Math.max(0, end - UPNEXT_S);
}
export function upNextDeadline(start: number, end: number): number {
  return Math.min(start + UPNEXT_S, end);
}
export function upNextArm(tl: On, now: number, segs: Span[], end: number): number | null {
  if (!tl || tl.phase !== 'playing' || tl.nextAt != null || tl.stay || !tl.queue?.length) return null;
  const start = upNextStart(segs, end);
  if (start === null) return null;
  const dl = upNextDeadline(start, end),
    pos = targetPos(tl, now);
  return pos >= start && pos < dl ? dl : null;
}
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
const AHEAD_S = 60;
export function aheadDue(tl: On, pos: number, start: number | null): boolean {
  return !!tl?.queue?.length && start !== null && pos >= start - AHEAD_S;
}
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
