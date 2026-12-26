import { readSegments } from '../../shared/jellyfin.ts';
import type { Shaped } from '../../shared/shape.ts';
import { say } from '../shown.ts';
import { targetPos } from '../timeline.ts';
import type { Timeline } from '../app.ts';
import { parseSegments, skipAction, upNextArm, upNextStart, upNextView } from '../up-next.ts';
import type { NextView, Span } from '../up-next.ts';
import { R } from '../page/core.ts';
import { jf } from '../page/jellyfin.ts';
import { sNow, send, sendOnce } from '../page/wire.ts';
import { itemEnd, seekRoom } from './player.ts';

type Raw = NonNullable<Shaped<typeof readSegments>['Items']>;
const known = new Map<string, Raw>();
let asked: string | null = null,
  answered: string | null = null;
let memo: { item: string; end: number; raw: Raw | undefined; segs: Span[] } | null = null;
let skipNow: ReturnType<typeof skipAction> = null,
  upNow: NextView | null = null;
let autoAt = 0;

export function askSegments(item: string): void {
  if (item === asked) return;
  asked = item;
  answered = null;
  const done = (): void => {
    if (asked !== item) return;
    answered = item;
    renderSkip();
  };
  if (known.has(item)) return done();
  jf('/MediaSegments/' + item).then(r => {
    known.set(item, readSegments(r)?.Items ?? []);
    done();
  }, done);
}
function segments(item: string, end: number): Span[] {
  const raw = known.get(item);
  if (!memo || memo.item !== item || memo.end !== end || memo.raw !== raw)
    memo = { item, end, raw, segs: parseSegments(raw, end) };
  return memo.segs;
}
export function renderSkip(): void {
  const tl = R.TL;
  skipNow = null;
  upNow = null;
  if (tl?.item && R.P?.meta && !R.failed && !R.infoShown()) {
    const now = sNow(),
      end = itemEnd(),
      next = tl.queue?.[0];
    skipNow = skipAction(segments(tl.item, end), targetPos(tl, now), end, !!next && !tl.stay);
    upNow = upNextView(tl, now, end, next ? R.itemInfo(next) : null);
    if (upNow && skipNow?.act === 'next') skipNow = null;
  }
  say(R.shown.stage, {
    skip: skipNow?.label ?? null,
    next: upNow && { text: upNow.text, title: upNow.title, go: upNow.go, cancel: upNow.cancel }
  });
}
const sayNext = (tl: Timeline, op: string, pos?: number): boolean =>
  !!tl.item && send({ type: 'tl-next', op, item: tl.item, rev: tl.rev, pos });
export function upNextTick(tl: Timeline): void {
  if (R.failed || !tl.item) return;
  const end = itemEnd(),
    now = sNow(),
    dl = answered === tl.item && R.sentNextRev !== tl.rev ? upNextArm(tl, now, segments(tl.item, end), end) : null;
  if (dl !== null) sendOnce('sentNextRev', { type: 'tl-next', op: 'arm', item: tl.item, rev: tl.rev, pos: dl });
  if (upNextView(tl, now, end, null)?.auto && Date.now() >= autoAt && sayNext(tl, 'auto')) autoAt = Date.now() + 1000;
}
export function nextStart(): number | null {
  if (!R.TL?.item || answered !== R.TL.item) return null;
  const end = itemEnd();
  return upNextStart(segments(R.TL.item, end), end);
}
export function playNext(): void {
  if (R.TL) sayNext(R.TL, 'go');
}
export function cancelNext(): void {
  renderSkip();
  if (R.TL && upNow?.cancel) sayNext(R.TL, 'stay');
}
export function pressSkip(): void {
  renderSkip();
  if (skipNow?.act === 'next') playNext();
  else if (skipNow) seekRoom(skipNow.to);
}
export function skipKey(): void {
  renderSkip();
  if (upNow) playNext();
  else pressSkip();
}
