/* Party room: following the room's timeline (what the room says, what the viewer does).
 * A part of the room (room.ts says what the page does): room.html loads it after room.js, whose
 * window.__wpRoomApp (R) it shares. */
import type { Item } from './shared/jellyfin.ts';
import type { TlWaitingOut } from './shared/protocol.gen.ts';
import type { RoomSync, Timeline } from './room/app.ts';
import { forgetSaid } from './room/said.ts';
import { leftShow } from './room/shows.ts';
import { timelineNote } from './room/status-line.ts';
import { dropHeld, targetPos } from './room/timeline.ts';
import { itemTitle } from './room/words.ts';
import { forgetStates, healthTick, heardStates, renderLine, sayHealth, statusText } from './room/sync/health.ts';
import { R, el, msg, playerBack, sNow, send } from './room/sync/from-room.ts';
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
} from './room/sync/player.ts';
import {
  askSegments,
  cancelNext,
  nextStart,
  playNext,
  pressSkip,
  renderSkip,
  skipKey,
  upNextTick
} from './room/sync/skip.ts';
import { startItem } from './room/sync/start-item.ts';

// -- what the room says --
// (a pop-up, chat-overlay.js's notice: what happened in the room isn't a chat line)
function notice(text: string | null, icon?: string): void {
  try {
    if (text) window.__wpNotice?.show(text, null, icon);
  } catch {}
}
let noteKey: string | null = null; // the last pop-up's key
function narrate(tl: Timeline | null, quiet: boolean): void {
  const n = timelineNote(tl, R.me, R.P?.item === tl?.item ? itemTitle(R.P?.info) : '');
  if (n.key === noteKey) return;
  noteKey = n.key;
  R.noteWaiting = null;
  if (quiet) return; // what the room was doing when we came in
  if (n.needsTitle && !n.text) R.noteWaiting = tl;
  else notice(n.text, n.icon);
}
function onTimeline(tl: (Timeline & { type?: string }) | null, quiet = false): void {
  const prev = R.TL;
  R.TL = tl;
  if (tl) delete tl.type;
  narrate(tl, quiet);
  renderStatus();
  R.renderInfo(); // (before loadItem: a title card stands for "Loading…")
  R.feedCopies(); // (what's queued downloads ahead, listed or not)
  renderSkip();
  if (tl?.why === 'ended' && R.P?.info?.SeriesId) R.advanceShow(R.P.info.SeriesId, R.P.item, 1);
  noteLeft(prev, tl, quiet);
  if (!tl?.item) {
    R.stopItem();
    R.dropAhead();
    R.dropFrame();
    msg('');
    return;
  } // nothing on: the stage shows the lobby (room-info.js)
  askSegments(tl.item);
  R.askItem(tl.queue?.[0]); // the up-next panel's title
  if (R.P?.item === tl.item) return apply();
  if (R.P && tl.why === 'next' && !quiet && !R.failed) R.P.done = true; // the room moved on: for Jellyfin it's watched (report)
  if (R.failed) playerBack();
  R.advanceTo = quiet ? null : tl.item;
  R.loadItem(tl.item, {
    audio: tl.audio,
    sub: tl.sub,
    start: targetPos(tl, sNow()),
    trigger: quiet ? 'join' : 'item'
  });
}
// The room left the episode on screen for another item, or for nothing: where it left it, so the
// show moves on past an episode watched to the line (shows.ts leftShow). Settled once the next item is
// known (player/load.ts: same show or not), or now, with nothing on.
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
  if (l && leftShow(l, now, R.showOf(l.series))) R.advanceShow(l.series, l.item, 1);
}
// who a start waits for changed, with no new timeline (a tl-ready that didn't open it, a join, a leave)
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
} // (nothing on: the stage says so; room.css hides it under the info view)
// who dropped, and Keep watching: gone as soon as the room moves on (a page that gave up can't steer)
function renderDrop(): void {
  const on = dropHeld(R.TL) && !R.failed;
  el('wp-drop').hidden = !on;
  if (on) el('wp-drop-who').textContent = (R.TL?.byNick || R.TL?.by || 'Someone') + ' dropped';
}
// A new socket (joined): the server forgot what the old one said, so all of it may be said again. The
// 'waiting' event that started a stall won't fire twice: a player stalled across the reconnect (the
// frame lost, or the old socket's waiter gone with it) is looked at again a moment on.
function rejoined(): void {
  R.offline = false;
  forgetSaid(R);
  lookAgain();
  forgetStates();
}
// every 250 ms: the drift loop, the ready check, a stall that cleared
function tick(): void {
  R.duckLease();
  askSoundEarly();
  const p = R.P,
    v = p?.v;
  renderSkip(); // (first: with no player it has to go)
  healthTick();
  if (!v || !p?.meta || !R.TL) return;
  if (!checkPlayer(p, v, R.TL)) return;
  upNextTick(R.TL);
  R.aheadTick();
  if (R.P) keepStep(R.P, v, R.TL);
  R.renderBar();
}

// -- what the viewer does --
// from: what asked, for the server's log (who pressed what, on a night of quick pauses): its name, or the
// click itself: on the picture, 'refocus' when that click also brought this window to the front
const REFOCUS_MS = 500;
let focusAt = 0; // when the window last came to the front
window.addEventListener('focus', () => {
  focusAt = Date.now();
});
function cameBy(from: string | Event | undefined): string {
  if (typeof from === 'string') return from;
  const on = from?.currentTarget;
  if (!on || !('tagName' in on) || on.tagName !== 'VIDEO') return 'button';
  return Date.now() - focusAt < REFOCUS_MS ? 'refocus' : 'picture';
}
function togglePlay(from?: string | Event): void {
  const via = cameBy(from),
    tl = R.TL;
  if (!tl?.item || R.P?.needGesture) return;
  if (dropHeld(tl)) {
    send({ type: 'tl-cmd', op: 'play', via });
    return;
  } // Keep watching
  if (tl.phase === 'playing' || tl.phase === 'starting' || tl.phase === 'waiting') {
    send({ type: 'tl-cmd', op: 'pause', via });
    return;
  }
  const end = itemEnd();
  // finished (seeks stop a second short of the end, so only the end itself is this close): the next
  // one when something is queued (11-26: a ▶ on a finished episode restarted it, and the room sat on
  // it till the next night), else from the top
  if (tl.why === 'ended' || (end && tl.pos >= end - 0.5)) {
    if (tl.queue?.length) return playNext();
    send({ type: 'tl-cmd', op: 'seek', pos: 0, rev: tl.rev });
  }
  send({ type: 'tl-cmd', op: 'play', via });
}
// A media key, a headset or the system's own controls: they say which, so play never pauses the room
function mediaKey(op: string): void {
  const going = !!R.TL && !dropHeld(R.TL) && /^(playing|starting|waiting)$/.test(R.TL.phase);
  if (going === (op === 'pause')) togglePlay('media');
}
// the title card's Play again on a finished item: from the top, even with something queued
function playAgain(): void {
  if (!R.TL?.item || R.P?.needGesture) return;
  send({ type: 'tl-cmd', op: 'seek', pos: 0, rev: R.TL.rev });
  send({ type: 'tl-cmd', op: 'play', via: 'button' });
}

const sync: RoomSync = {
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
Object.assign(R, sync);
R.ready('sync');
