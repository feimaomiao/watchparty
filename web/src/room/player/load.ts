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
  p.v?.remove();
  R.tel('bind');
}

export function loadItem(id: string, o: LoadOptions = {}): void {
  const again = R.P?.item === id,
    ready = again ? null : takeAhead(id, o);
  drop();
  R.tel('trace', again ? 'room-reload' : 'room-item');
  if (R.waitOn && R.TL) send({ type: 'tl-wait', rev: R.TL.rev, on: false });
  forgetSaid(R);
  R.seeking = false;
  const me: Player = (R.P = {
    item: id,
    loading: true,
    meta: false,
    placed: false,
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
  if (!R.infoShown()) msg('Loading…');
  me.playT = setTimeout(() => playDone('timeout', me), PLAY_TIMEOUT_MS);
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
export function loadAgain(p: Player, { kind, ...changes }: Reload): void {
  const { audioPick: audio, subPick: sub, h264, burn, noDirect, noCopy, why, tries } = p,
    asBefore = { audio, sub, start: R.curPos(), h264, burn, noDirect, noCopy, why, tries };
  loadItem(p.item, { ...asBefore, ...startingOver(kind, tries), ...changes });
}
function startingOver(kind: Reload['kind'], tries: number): LoadOptions {
  switch (kind) {
    case 'pick':
      return { noDirect: false, noCopy: false, why: '', tries: 0, trigger: 'track' };
    case 'fallback':
      return { tries: 0, trigger: 'fallback' };
    case 'retry':
      return { tries: tries + 1, trigger: 'retry' };
    case 'again':
      return {};
  }
}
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
  loadAgain(me, { kind: 'retry', noCopy, why });
}
export function reloadAt(t: number, action: string): void {
  const p = R.P;
  if (!p || p.loading || R.failed) return;
  const stuck = action === 'not-ready';
  playDone(action, p);
  if (stuck && lateLoad(p.tries) === 'fail') {
    failed("This didn't get ready to play.");
    return;
  }
  loadAgain(p, { kind: 'again', trigger: action, start: Math.max(0, t), tries: p.tries + (stuck ? 1 : 0) });
}

async function open(me: Player, o: LoadOptions, ready: ReturnType<typeof takeAhead>): Promise<void> {
  window.__wpLocalCopy?.makeWay(me.item);
  const [it, bitrate] = await Promise.all([ready ? ready.info : R.item(me.item), measureBitrate()]);
  if (R.P !== me) return;
  const picks = picksOf(it, me.audioPick, me.subPick);
  me.info = it;
  me.show = it.SeriesId || it.Id;
  me.audioPick = picks.audio;
  me.subPick = picks.sub;
  me.duration = (it.RunTimeTicks || 0) / 1e7;
  sayTitle(me.item, it);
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
function sayTitle(id: string, it: Item): void {
  el('wp-title').textContent = itemTitle(it);
  if (R.advanceTo === id) {
    R.advanceTo = null;
    if (it.Type === 'Episode' && it.SeriesId) R.advanceShow(it.SeriesId, it.Id, 0);
  }
  if (R.leftItem && R.TL?.item === id) R.settleLeft(it);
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
  putOn(me, v, play, await choose(me, it, play));
}
function putOn(me: Player, v: HTMLVideoElement, play: PlayAnswer, { copy, roll }: Choice): void {
  if (R.P !== me) {
    roll?.close();
    return;
  }
  if (copy) wholeCopy(me, v, copy);
  else if (roll) inPieces(me, v, roll);
  else stream(me, v, play);
  if (me.copy) tag(!!roll);
  me.loading = false;
  renderBar();
  setMediaSession(me);
}
interface Choice {
  copy?: { url: string; sound: number | null };
  roll?: RollSession;
}
async function choose(me: Player, it: Item, { ms }: PlayAnswer): Promise<Choice> {
  const lc = window.__wpLocalCopy,
    gate = copyGate(me, lc);
  me.stage = 'copy';
  const c = gate || !lc ? null : await lc.copyFor(me.item, ms, me.audioPick);
  if (R.P !== me) return {};
  me.why = c ? c.why : gate;
  me.pct = c && c.pct;
  if (c?.url) return { copy: { url: c.url, sound: c.sound ?? null } };
  if (!c || !lc || it.Type !== 'Movie') return {};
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
function tag(pieces: boolean): void {
  const t = document.createElement('span');
  t.id = 'wp-copytag';
  t.textContent = pieces ? '· your copy (in pieces)' : '· your copy';
  if (pieces) t.title = 'Played from the parts of this movie downloaded here; more come in ahead, the ones played go';
  el('wp-title').appendChild(t);
}
