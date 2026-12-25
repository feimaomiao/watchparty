// The next item, made ready while this one ends.
// Production 2026-12: a copy took 0.3-0.8 s to come on at a change of episode, a file from Jellyfin 0.5-1.9 s,
// and the room waits for the slower of the two. So, from a minute before the countdown (aheadDue), the
// next item's questions are asked, then its copy or file begins loading in a <video> of its own, off the
// page. Nothing else hears of it: not Jellyfin's session, the downloads, the volume or the telemetry.
// loadItem still decides everything when the room gets there; it finds the answers in, and a <video>
// that has the very file it wants. A stream Jellyfin has to convert gets its answers only: an encode started
// early would sit idle, and one Jellyfin ended meanwhile would go on from a second one, whose pieces
// don't meet the first's (farSeek). Whether it ends them in that time isn't known: a test couldn't tell.
import type { Item } from '../../shared/jellyfin.ts';
import type { LoadOptions, Player } from '../app.ts';
import { aheadDue, aheadFits } from '../up-next.ts';
import { directUrl, picksOf, playInfo } from './asks.ts';
import type { Picks, PlayAnswer } from './asks.ts';
import { newVideo } from './elements.ts';
import { R } from '../page/core.ts';
import { aheadOf } from './play-row.ts';
import { measureBitrate } from './speed.ts';

/** What was asked of it, and what came back. */
export interface Answers {
  info: Item;
  bitrate: number;
  picks: Picks;
  play: PlayAnswer;
}
interface Ahead {
  id: string;
  audio: number | null; // the tracks, as the timeline has them
  sub: number | null;
  at: number;
  answers?: Answers;
  src?: string | null; // what its <video> plays, once that is known
  file?: boolean; // Jellyfin's file, not a copy
  v?: HTMLVideoElement | null;
}
const MAX_MS = 15 * 60000; // (a room left paused at an end: what was asked is asked again)
let ahead: Ahead | null = null;

export function dropVideo(v: HTMLVideoElement | null | undefined): void {
  if (!v) return;
  try {
    v.removeAttribute('src');
    v.load();
  } catch {}
}
export function dropAhead(): void {
  const a = ahead;
  ahead = null;
  dropVideo(a?.v);
}
const isFor = (a: Ahead, id: string, { audio, sub }: Pick<LoadOptions, 'audio' | 'sub'>): boolean =>
  a.id === id && a.audio === (audio ?? null) && a.sub === (sub ?? null) && Date.now() - a.at <= MAX_MS;

// every tick (parts/sync.ts), while an item plays
export function aheadTick(): void {
  const tl = R.TL,
    p = R.P,
    id = tl?.queue?.[0],
    pos = R.curPos();
  if (R.failed || !p || !tl || !id || p.item !== tl.item || !aheadDue(tl, pos, R.nextStart())) {
    dropAhead();
    return;
  }
  if (ahead && !isFor(ahead, id, tl)) dropAhead();
  if (tl.phase !== 'playing') return;
  if (!ahead) {
    ahead = { id, audio: tl.audio ?? null, sub: tl.sub ?? null, at: Date.now() };
    look(ahead).catch(() => {}); // (its load asks again, and says what's wrong)
  } else if (ahead.src && !ahead.v) begin(ahead, ahead.src, p, pos);
}
async function look(a: Ahead): Promise<void> {
  // (info/ may have it already: the same full item)
  const [info, bitrate] = await Promise.all([R.itemInfo(a.id) ?? R.item(a.id), measureBitrate()]);
  if (ahead !== a) return;
  const picks = picksOf(info, a.audio, a.sub),
    play = await playInfo(a.id, info, { audio: picks.audio }, bitrate, document.createElement('video'));
  if (ahead !== a) return;
  a.answers = { info, bitrate, picks, play };
  const lc = window.__wpLocalCopy,
    copy = await lc?.copyFor(a.id, play.ms, picks.audio, true);
  if (ahead !== a) return;
  if (copy?.url) a.src = copy.url;
  // (a movie may come in pieces instead: that's for its load to say)
  else if (play.ms.SupportsDirectPlay && !play.noDirect && !(info.Type === 'Movie' && lc)) {
    a.file = true;
    a.src = directUrl(a.id, play);
  }
}
/** Its <video> begins to load, if the connection can spare it. */
function begin(a: Ahead, src: string, p: Player, pos: number): void {
  if (a.file) {
    const link = R.link(),
      need = a.answers?.play.ms.Bitrate,
      now = p.ms?.Bitrate;
    const fits = aheadFits({
      here: !!p.copy && p.kind === 'file',
      left: R.itemEnd() - pos,
      ahead: aheadOf(p) || 0,
      link: link.usual,
      now: link.now,
      need: need && now ? Math.max(need, now) : 0
    });
    if (!fits) return;
  }
  const v = (a.v = newVideo());
  v.playsInline = true;
  v.preload = 'auto';
  if (a.file) v.crossOrigin = 'anonymous'; // (as its load sets it)
  v.addEventListener('error', () => {
    if (ahead !== a) return;
    dropVideo(v);
    a.v = a.src = null; // (its load tries it itself)
  });
  v.src = src;
}
/** What's ready of the item the room moved on to, for its load; anything else goes. */
export function takeAhead(
  id: string,
  o: LoadOptions
): (Answers & { v: HTMLVideoElement | null; src: string | null }) | null {
  const a = ahead;
  if (!a?.answers || o.trigger !== 'item' || !isFor(a, id, o)) {
    dropAhead();
    return null;
  }
  ahead = null;
  return { ...a.answers, v: a.v ?? null, src: a.src ?? null };
}
