import type { Item } from '../../shared/jellyfin.ts';
import type { TlWaitingOut } from '../../shared/protocol.gen.ts';
import type { CmdVia, RoomSync, Timeline } from '../app.ts';
import { forgetSaid } from '../said.ts';
import { leftNextWatched } from '../shows.ts';
import { say } from '../shown.ts';
import { timelineNote } from '../status-line.ts';
import { dropHeld, hostPauses, targetPos } from '../timeline.ts';
import { itemTitle } from '../words.ts';
import { forgetStates, healthTick, heardStates, renderLine, sayHealth, statusText } from '../sync/health.ts';
import { R } from '../page/core.ts';
import { msg, playerBack } from '../page/stage.ts';
import { sNow, send } from '../page/wire.ts';
import {
  apply,
  askSoundEarly,
  checkPlayer,
  checkReady,
  curPos,
  itemEnd,
  keepStep,
  lookAgain,
  sayStalled,
  seekRoom,
  sendEnded
} from '../sync/player.ts';
import {
  askSegments,
  cancelNext,
  nextStart,
  playNext,
  pressSkip,
  renderSkip,
  skipKey,
  upNextTick
} from '../sync/skip.ts';
import { startItem } from '../sync/start-item.ts';

function notice(text: string | null, icon?: string): void {
  try {
    if (text) window.__wpNotice?.show(text, null, icon);
  } catch {}
}
let noteKey: string | null = null;
function narrate(tl: Timeline | null, quiet: boolean): void {
  const n = timelineNote(tl, R.me, R.P?.item === tl?.item ? itemTitle(R.P?.info) : '');
  if (n.key === noteKey) return;
  noteKey = n.key;
  R.noteWaiting = null;
  if (quiet) return;
  if (n.needsTitle && !n.text) R.noteWaiting = tl;
  else notice(n.text, n.icon);
}
function onTimeline(tl: (Timeline & { type?: string }) | null, quiet = false): void {
  const prev = R.TL;
  R.TL = tl;
  if (tl) delete tl.type;
  if (tl?.item) R.fresh = false;
  narrate(tl, quiet);
  renderStatus();
  R.renderInfo();
  R.feedCopies();
  renderSkip();
  if (tl?.why === 'ended' && R.P?.info?.SeriesId) R.advanceShow(R.P.info.SeriesId, R.P.item, 1);
  noteLeft(prev, tl, quiet);
  if (!tl?.item) {
    R.stopItem();
    R.dropAhead();
    R.dropFrame();
    msg('');
    return;
  }
  askSegments(tl.item);
  R.askItem(tl.queue?.[0]);
  if (R.P?.item === tl.item) return apply();
  if (R.P && tl.why === 'next' && !quiet && !R.failed) R.P.done = true;
  if (R.failed) playerBack();
  R.advanceTo = quiet ? null : tl.item;
  R.loadItem(tl.item, {
    audio: tl.audio,
    sub: tl.sub,
    start: targetPos(tl, sNow()),
    trigger: quiet ? 'join' : 'item'
  });
}
function noteLeft(prev: Timeline | null, tl: Timeline | null, quiet: boolean): void {
  if (quiet || !prev?.item || tl?.item === prev.item) return;
  const p = R.P?.item === prev.item ? R.P : null,
    info = p?.info;
  if (!p || info?.Type !== 'Episode' || !info.SeriesId) return;
  R.leftItem = {
    item: prev.item,
    series: info.SeriesId,
    pos: targetPos(prev, sNow()),
    dur: p.duration || (info.RunTimeTicks ?? 0) / 1e7
  };
  if (!tl?.item) settleLeft(null);
}
function settleLeft(now: Item | null): void {
  const l = R.leftItem;
  R.leftItem = null;
  if (l && leftNextWatched(l, now, R.showOf(l.series))) R.advanceShow(l.series, l.item, 1);
}
function onWaiting(m: TlWaitingOut): void {
  if (m.rev !== R.TL?.rev) return;
  R.TL.waitingFor = m.waitingFor ?? [];
  renderStatus();
  R.renderInfo();
}
function renderStatus(): void {
  renderLine();
  renderDrop();
  R.renderBar();
}
function renderDrop(): void {
  const on = dropHeld(R.TL) && !R.failed;
  say(R.shown.stage, { dropped: on ? R.TL?.byNick || R.TL?.by || 'Someone' : null });
}
function rejoined(): void {
  R.offline = false;
  forgetSaid(R);
  lookAgain();
  forgetStates();
}
function tick(): void {
  R.duckLease();
  askSoundEarly();
  const p = R.P,
    v = p?.v;
  renderSkip();
  healthTick();
  if (!v || !p?.meta || !R.TL) return;
  if (!checkPlayer(p, v, R.TL)) return;
  upNextTick(R.TL);
  R.aheadTick();
  if (R.P) keepStep(R.P, v, R.TL);
  R.renderBar();
}

const REFOCUS_MS = 500;
let focusAt = 0;
function cameBy(from: CmdVia | Event | undefined): CmdVia {
  if (typeof from === 'string') return from;
  const on = from?.currentTarget;
  if (!on || !('tagName' in on) || on.tagName !== 'VIDEO') return 'button';
  return Date.now() - focusAt < REFOCUS_MS ? 'refocus' : 'picture';
}
function togglePlay(from?: CmdVia | Event): void {
  const via = cameBy(from),
    tl = R.TL;
  if (!tl?.item || R.P?.needGesture) return;
  if (dropHeld(tl)) {
    send({ type: 'tl-cmd', op: 'play', via });
    return;
  }
  if (hostPauses(tl)) {
    send({ type: 'tl-cmd', op: 'pause', via });
    return;
  }
  const end = itemEnd();
  if (tl.why === 'ended' || (end && tl.pos >= end - 0.5)) {
    if (tl.queue?.length) return playNext();
    send({ type: 'tl-cmd', op: 'seek', pos: 0, rev: tl.rev });
  }
  send({ type: 'tl-cmd', op: 'play', via });
}
function mediaKey(op: string): void {
  const going = hostPauses(R.TL) && !dropHeld(R.TL);
  if (going === (op === 'pause')) togglePlay('media');
}
function playAgain(): void {
  if (!R.TL?.item || R.P?.needGesture) return;
  send({ type: 'tl-cmd', op: 'seek', pos: 0, rev: R.TL.rev });
  send({ type: 'tl-cmd', op: 'play', via: 'button' });
}

export const sync: RoomSync = {
  onTimeline,
  onWaiting,
  heardStates,
  rejoined,
  tick,
  notice,
  statusText,
  sayHealth,
  settleLeft,
  apply,
  checkReady,
  sayStalled,
  sendEnded,
  itemEnd,
  curPos,
  nextStart,
  startItem,
  seekRoom,
  togglePlay,
  mediaKey,
  playAgain,
  playNext,
  cancelNext,
  pressSkip,
  skipKey
};

export function watchFocus(): void {
  window.addEventListener('focus', () => {
    focusAt = Date.now();
  });
}
