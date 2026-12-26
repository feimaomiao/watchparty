// The room's player of an item: made, stopped, and loaded again.
import type { RollSession } from '../../copies/app.ts';
import { codeOf } from '../../shared/errors.ts';
import type { Item } from '../../shared/jellyfin.ts';
import { keepSignIn } from '../../shared/sign-in.ts';
import type { LoadOptions, Player, Reload } from '../app.ts';
import { el } from '../dom.ts';
import { LOAD_TIMEOUT_MS, lateLoad, visibleMs } from '../loading.ts';
import { copyGate, piecesSound } from '../play-row.ts';
import { forgetSaid } from '../said.ts';
import { timelineNote } from '../status-line.ts';
import { itemTitle } from '../words.ts';
import { dropVideo, takeAhead } from './ahead.ts';
import { newVideo } from './elements.ts';
import { renderBar } from './bar.ts';
import { picksOf, playInfo } from './asks.ts';
import type { PlayAnswer } from './asks.ts';
import { holdFrame } from './frame.ts';
import { R } from '../page/core.ts';
import { jellyfinWhy } from '../page/jellyfin.ts';
import { msg } from '../page/stage.ts';
import { send } from '../page/wire.ts';
import { setMediaSession } from './media-session.ts';
import { setSrc } from './media-src.ts';
import { inPieces } from './pieces.ts';
import { failed, playDone } from './play-row.ts';
import { reportStopped } from './session.ts';
import { measureBitrate } from './speed.ts';
import { stream } from './stream.ts';
import { dropSubs } from './subs.ts';
import { wireVideo } from './video.ts';
import { applyVolume, unroute } from './volume.ts';

const PLAY_TIMEOUT_MS = 60000;

export function stopItem(): void {
  drop();
  renderBar();
}
function drop(): void {
  clearTimeout(R.playTimer);
  const p = R.P;
  if (!p) return;
  R.P = null;
  holdFrame(p.v);
  playDone('stopped', p);
  clearTimeout(p.syncT);
  clearInterval(p.loadT);
  reportStopped(p);
  clearInterval(p.progress);
  dropSubs(p);
  if (p.boost) unroute(p.boost);
  p.boost = null;
  try {
    p.hls?.destroy();
  } catch {}
  try {
    p.roll?.close();
  } catch {}
  p.roll = null;
  dropVideo(p.v ?? p.readyV);
  p.v?.remove(); // (none yet: it was still asking its questions)
  R.tel('bind');
}

export function loadItem(id: string, o: LoadOptions = {}): void {
  const again = R.P?.item === id,
    ready = again ? null : takeAhead(id, o); // (again: what's ready is still what comes after it)
  drop();
  // (a download ahead stands aside from here, not only once this one plays: 2026-12-15, with one running,
  // each request of a load took 2.5 s and the room waited 5 s between episodes)
  window.__wpLocalCopy?.makeWay(id);
  R.tel('trace', again ? 'room-reload' : 'room-item');
  // (the room is waiting for this player: this one is gone, and the new one says when it's ready)
  if (R.waitOn && R.TL) send({ type: 'tl-wait', rev: R.TL.rev, on: false });
  forgetSaid(R);
  R.seeking = false;
  const me: Player = (R.P = {
    item: id,
    loading: true,
    meta: false,
    kind: 'hls',
    audioPick: o.audio,
    subPick: o.sub,
    h264: !!o.h264,
    burn: o.burn,
    noDirect: !!o.noDirect,
    noCopy: !!o.noCopy,
    why: o.why || '',
    trigger: o.trigger || 'track',
    t0: Date.now(),
    startAt: o.start || 0,
    hidden0: document.hidden,
    readyV: ready?.v,
    tries: o.tries || 0,
    stage: 'info'
  });
  renderBar();
  if (!R.infoShown()) msg('Loading…'); // (its title card says so otherwise)
  me.playT = setTimeout(() => playDone('timeout', me), PLAY_TIMEOUT_MS);
  // No load may sit on "Loading…" for good: the room waits for this player with no time cap, so one
  // that never says ready or failed holds everyone (2026-11-10 review). Until the <video> has its
  // metadata, LOAD_TIMEOUT_MS of looked-at time (visibleMs) is the most a load gets.
  const seen = { ms: 0, at: 0 };
  me.loadT = setInterval(() => {
    if (R.P !== me || me.meta || R.failed) clearInterval(me.loadT);
    else if (visibleMs(seen, Date.now(), document.hidden) >= LOAD_TIMEOUT_MS) late(me);
  }, 1000);
  open(me, o, ready).catch((e: unknown) => {
    if (R.P !== me) return;
    const code = codeOf(e);
    if (code === 'auth') {
      keepSignIn(null);
      location.reload();
    } else if (code === 'timeout') late(me);
    else failed("Can't play this here: " + jellyfinWhy(e) + '.');
  });
}
/**
 * Its item loaded again where the room is, asked for as it was but for the changes: what a caller leaves out stays, so
 * what is to start over is named: `tries` in a fallback, which is another way to play it; all that failed (AFRESH) for a
 * viewer's pick alone, as a file this browser refused is refused again. (Retry, page/stage.ts, is a load of the
 * timeline instead: nothing of the player that failed.)
 */
export function loadAgain(p: Player, changes: Reload): void {
  const { audioPick: audio, subPick: sub, h264, burn, noDirect, noCopy, why, tries } = p;
  loadItem(p.item, { audio, sub, start: R.curPos(), h264, burn, noDirect, noCopy, why, tries, ...changes });
}
// Once more, as a stream if it was the copy that didn't come (its storage or its server's answer
// went quiet); a second time, the player gives up: Retry, and the others aren't held.
function late(me: Player): void {
  if (R.P !== me || R.failed) return;
  clearInterval(me.loadT);
  playDone('timeout', me);
  if (lateLoad(me.tries) === 'fail') {
    failed("This didn't load in time.");
    return;
  }
  const noCopy = me.noCopy || me.stage === 'copy';
  const why = noCopy ? me.why || 'load-timeout' : '';
  loadAgain(me, { noCopy, why, trigger: 'retry', tries: me.tries + 1 });
}
/**
 * This item loaded again at t, now (sync/player.ts: a far jump on a Jellyfin stream, loading.ts farSeek;
 * a player stuck short of ready, readyStuck, or at a hole, atHole). action: what ended this load, for its play row and
 * the next one's trigger. Stuck a second time, it gives up like a late load (lateLoad): Retry, and
 * the others aren't held.
 */
export function reloadAt(t: number, action: string): void {
  const p = R.P;
  if (!p || p.loading || R.failed) return;
  const stuck = action === 'not-ready';
  playDone(action, p);
  if (stuck && lateLoad(p.tries) === 'fail') {
    failed("This didn't get ready to play.");
    return;
  }
  loadAgain(p, { start: Math.max(0, t), trigger: action, tries: p.tries + (stuck ? 1 : 0) });
}

/** What the item is and how Jellyfin would play it, from what was made ready or asked now; then it plays. */
async function open(me: Player, o: LoadOptions, ready: ReturnType<typeof takeAhead>): Promise<void> {
  const [it, bitrate] = await Promise.all([ready ? ready.info : R.item(me.item), measureBitrate()]);
  if (R.P !== me) return;
  const picks = picksOf(it, me.audioPick, me.subPick); // (as asked, or picked since)
  me.info = it;
  me.show = it.SeriesId || it.Id;
  me.audioPick = picks.audio;
  me.subPick = picks.sub;
  me.duration = (it.RunTimeTicks || 0) / 1e7;
  sayTitle(me.item, it);
  // (what was asked early stands if it would be asked the same now: a pick, a quality may have changed since)
  if (ready && (ready.bitrate !== bitrate || ready.picks.audio !== picks.audio)) {
    dropVideo(ready.v);
    ready = null;
  }
  const v = ready?.v ?? newVideo();
  if (ready) {
    me.early = 'info';
    me.srcSet = (ready.v && ready.src) ?? '';
  }
  const play = await (ready ? ready.play : playInfo(me.item, it, { ...o, audio: picks.audio }, bitrate, v));
  if (R.P !== me) return;
  me.profile = play.profile;
  await begin(me, it, play, v);
}
/** Its title is known: what waited for it. */
function sayTitle(id: string, it: Item): void {
  el('wp-title').textContent = itemTitle(it);
  // the room moved on to this episode: a listed show is up to it now (a page coming in, or
  // reloading what's on, moves nothing: the episode chosen in Settings stands)
  if (R.advanceTo === id) {
    R.advanceTo = null;
    if (it.Type === 'Episode' && it.SeriesId) R.advanceShow(it.SeriesId, it.Id, 0);
  }
  if (R.leftItem && R.TL?.item === id) R.settleLeft(it); // (the item before: past its line, another show)
  if (R.noteWaiting?.item === id) {
    const { text, icon } = timelineNote(R.noteWaiting, R.me, itemTitle(it));
    R.notice(text, icon);
    R.noteWaiting = null;
  }
  document.title = it.Name + ' · ' + R.appName;
}
async function begin(me: Player, it: Item, play: PlayAnswer, v: HTMLVideoElement): Promise<void> {
  me.ms = play.ms;
  me.psid = play.psid;
  me.v = v;
  v.playsInline = true;
  v.preload = 'auto';
  el('wp-video').appendChild(v);
  R.tel('bind');
  wireVideo(me, v);
  applyVolume();
  const { copy, roll } = await choose(me, it, play);
  if (R.P !== me) {
    roll?.close();
    return;
  }
  // (no waiting from here to the end: a <video> made ready says so the moment this is done, setSrc)
  if (copy) wholeCopy(me, v, copy);
  else if (roll) inPieces(me, v, roll);
  else stream(me, v, play);
  if (me.copy) tag(!!roll);
  me.loading = false;
  renderBar();
  setMediaSession(me);
}
/** Where it plays from. Neither: from Jellyfin. */
interface Choice {
  copy?: { url: string; sound: number | null }; // a whole one here
  roll?: RollSession; // a movie's pieces
}
async function choose(me: Player, it: Item, { ms }: PlayAnswer): Promise<Choice> {
  // a complete party copy of it here plays from disk (not with a burned-in subtitle or another
  // sound track than the copy's: those stream)
  const lc = window.__wpLocalCopy,
    gate = copyGate(me, lc);
  me.stage = 'copy';
  const c = gate || !lc ? null : await lc.copyFor(me.item, ms, me.audioPick);
  if (R.P !== me) return {};
  me.why = c ? c.why : gate;
  me.pct = c && c.pct;
  if (c?.url) return { copy: { url: c.url, sound: c.sound ?? null } }; // (the copy's own track, whatever was asked)
  // a movie with no whole copy here: in pieces (copies/pieces/) if it can be, else streamed
  if (!c || !lc || it.Type !== 'Movie') return {};
  // (a pick: the track the roll would carry first, from the plan it opens with; it never opens for another)
  const picked = me.audioPick != null && me.audioPick >= 0,
    sound = picked ? await lc.rollSound(me.item) : null;
  if (R.P !== me) return {};
  if (!piecesSound(me.audioPick, sound)) {
    me.why = 'other-audio';
    return {};
  }
  const roll = await lc.roll(me.item, { pos: me.startAt });
  if (R.P === me) me.why = roll ? '' : lc.rollWhy() || c.why;
  return roll ? { roll } : {};
}
function wholeCopy(me: Player, v: HTMLVideoElement, { url, sound }: NonNullable<Choice['copy']>): void {
  me.stage = 'media';
  me.kind = 'file';
  me.method = 'DirectPlay';
  me.copy = true;
  me.sound = sound;
  setSrc(me, v, url);
}
/** Beside the title: it plays from this browser's disk. */
function tag(pieces: boolean): void {
  const t = document.createElement('span');
  t.id = 'wp-copytag';
  t.textContent = pieces ? '· your copy (in pieces)' : '· your copy';
  if (pieces) t.title = 'Played from the parts of this movie downloaded here; more come in ahead, the ones played go';
  el('wp-title').appendChild(t);
}
