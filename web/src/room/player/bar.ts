import { say } from '../shown.ts';
import { endsAt } from '../timeline.ts';
import { R } from '../page/core.ts';
import { renderTracks } from './menus.ts';
import { renderOffset } from './sub-timing.ts';

export function renderBar(): void {
  const { P: p, TL: tl } = R,
    duration = p?.duration || 0,
    pos = p?.v && p.meta ? p.v.currentTime : (tl?.pos ?? 0);
  say(R.shown.clock, { pos, duration, ...(duration && { at: Math.round((1000 * pos) / duration) }) });
  say(R.shown.bar, {
    going: tl?.phase === 'playing' || tl?.phase === 'starting',
    ends: endsText(tl?.item ? R.itemEnd() : 0),
    next: nextOf()
  });
  renderOffset();
  renderTracks();
}
const ends = { at: 0, text: '' };
function endsText(end: number): string {
  const at = endsAt(ends.at, Date.now(), end ? R.curPos() : 0, end);
  if (at !== ends.at) {
    ends.at = at;
    ends.text = at ? 'Ends at ' + new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  }
  return ends.text;
}
function nextOf(): { on: boolean; title: string } {
  const next = R.TL?.item ? R.TL.queue?.[0] : undefined,
    name = next && R.itemInfo(next)?.Name;
  return { on: !!next, title: next ? 'Next episode' + (name ? ': ' + name : '') : 'Next episode (nothing queued)' };
}
export function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen?.();
}
