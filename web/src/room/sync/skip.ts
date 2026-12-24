// Skip and up next: what the room's position says (spec 2026-11-06).
import { readSegments } from '../../shared/jellyfin.ts';
import type { Shaped } from '../../shared/shape.ts';
import { targetPos } from '../timeline.ts';
import type { Timeline } from '../app.ts';
import { parseSegments, skipAction, upNextArm, upNextStart, upNextView } from '../up-next.ts';
import type { NextView, Span } from '../up-next.ts';
import { R, el, jf, sNow, send } from './from-room.ts';
import { itemEnd, seekRoom } from './player.ts';

type Raw = NonNullable<Shaped<typeof readSegments>['Items']>;
const known = new Map<string, Raw>(); // item -> its MediaSegments Items, for the page's life (a failure isn't kept)
let asked: string | null = null, // the item asked for
  answered: string | null = null; // the item whose answer (or failure) is in
let memo: { item: string; end: number; raw: Raw | undefined; segs: Span[] } | null = null;
// what the box shows now
let skipNow: ReturnType<typeof skipAction> = null,
  upNow: NextView | null = null;
let autoAt = 0; // tl-next auto again no sooner than this

// once per item change. Any failure is no segments: never a sign-out (jf only throws), and the next time
// the room comes to this item asks again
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
// parsed at use: the item's end isn't known when the answer comes, and moves when the <video> says
function segments(item: string, end: number): Span[] {
  const raw = known.get(item);
  if (!memo || memo.item !== item || memo.end !== end || memo.raw !== raw)
    memo = { item, end, raw, segs: parseSegments(raw, end) };
  return memo.segs;
}
function setText(e: HTMLElement, t: string): void {
  if (e.textContent !== t) e.textContent = t;
}
function setShown(e: HTMLElement, on: boolean): void {
  if (e.hidden === on) e.hidden = !on;
}
// Not under a title card, without a player, or on a failed page (hub.py ignores its tl-* frames).
// Someone cancelled: a press on the tail plays it out rather than moving the room on after all.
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
    if (upNow && skipNow?.act === 'next') skipNow = null; // Play now is that press
  }
  setShown(el('wp-skip'), !!skipNow);
  if (skipNow) setText(el('wp-skip'), skipNow.label);
  setShown(el('wp-upnext'), !!upNow);
  if (!upNow) return;
  setText(el('wp-upnext-text'), upNow.text);
  setText(el('wp-upnext-title'), upNow.title);
  setText(el('wp-upnext-go'), upNow.go);
  setShown(el('wp-upnext-cancel'), upNow.cancel);
}
const sayNext = (tl: Timeline, op: string, pos?: number): boolean =>
  !!tl.item && send({ type: 'tl-next', op, item: tl.item, rev: tl.rev, pos });
// every tick: the first player to reach the countdown arms it (latched only if the socket took it);
// at zero, auto, again a second on if the room hasn't moved (the other clock may be behind)
export function upNextTick(tl: Timeline): void {
  if (R.failed || !tl.item) return;
  const end = itemEnd(),
    now = sNow(),
    dl = answered === tl.item && R.sentNextRev !== tl.rev ? upNextArm(tl, now, segments(tl.item, end), end) : null;
  if (dl !== null && sayNext(tl, 'arm', dl)) R.sentNextRev = tl.rev;
  if (upNextView(tl, now, end, null)?.auto && Date.now() >= autoAt && sayNext(tl, 'auto')) autoAt = Date.now() + 1000;
}
// where the countdown to the next item can start, or null while that isn't known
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
