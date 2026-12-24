// The bar: where the room is, when the item ends, what comes next.
import { el, input, setIcon } from '../dom.ts';
import { endsAt } from '../timeline.ts';
import { fmtTime } from '../words.ts';
import { R } from './from-room.ts';
import { renderCc } from './menus.ts';
import { renderOffset } from './sub-timing.ts';

function setText(e: HTMLElement, t: string): void {
  if (e.textContent !== t) e.textContent = t;
}
export function renderBar(): void {
  const { P: p, TL: tl } = R,
    dur = p?.duration || 0,
    pos = p?.v && p.meta ? p.v.currentTime : (tl?.pos ?? 0);
  setIcon(el('wp-pp'), tl?.phase === 'playing' || tl?.phase === 'starting' ? 'pause' : 'play_arrow');
  setText(el('wp-time'), fmtTime(pos) + ' / ' + fmtTime(dur));
  renderEnds(tl?.item ? R.itemEnd() : 0);
  if (!R.dragging && dur) input('wp-seek').value = String(Math.round((1000 * pos) / dur));
  renderNextBtn();
  renderOffset();
  renderCc();
}
// "Ends at 10:42 PM", by this browser's clock: where the room is, not this player (one catching up
// doesn't change when the movie ends). Paused, it moves on with the clock: when it would end from now
const ends = { at: 0, text: '' };
function renderEnds(end: number): void {
  const at = endsAt(ends.at, Date.now(), end ? R.curPos() : 0, end);
  if (at === ends.at) return;
  ends.at = at;
  const t = at ? 'Ends at ' + new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  if (t === ends.text) return;
  ends.text = t;
  el('wp-ends').textContent = t;
}
// ⏭ moves the room on to what's queued (the up-next box's Play now, any time); off with nothing queued
function renderNextBtn(): void {
  const btn = el('wp-next'),
    next = R.TL?.item ? R.TL.queue?.[0] : undefined,
    name = next && R.itemInfo(next)?.Name,
    t = next ? 'Next episode' + (name ? ': ' + name : '') : 'Next episode (nothing queued)';
  btn.toggleAttribute('disabled', !next);
  if (btn.title !== t) btn.title = t;
}
export function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen?.(); // the whole page: the chat and the call stay with the movie
}
