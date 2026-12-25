// This page's player on the room's clock: lined up at the start gate, kept in step, and loaded again when it is stuck.
import {
  BANK_FOR_MS,
  HOLE_STUCK_MS,
  READY_AHEAD_S,
  STALL_OVER_S,
  atHole,
  bankWant,
  farSeek,
  readyEnough,
  readyStuck,
  stallOver,
  startAhead,
  visibleMs
} from '../loading.ts';
import { driftAction, gated, reachable, resumeDue, seekStuck, targetPos } from '../timeline.ts';
import type { Player, Timeline } from '../app.ts';
import { isHeld } from '../player/elements.ts';
import { R } from '../page/core.ts';
import { msg } from '../page/stage.ts';
import { sNow, send } from '../page/wire.ts';
import { askSound, isRefusal, needClick, soundCheck, soundReady } from './sound.ts';

const lead = (p: Player): number => (p.kind === 'file' ? 0.05 : 0.3); // s: a seek takes this long

export function itemEnd(): number {
  const p = R.P;
  if (!p) return 0;
  // a movie in pieces still converting: its player knows only as far as the server has converted
  if (p.roll && !p.roll.done() && p.duration) return p.duration;
  const d = p.v ? p.v.duration : NaN;
  return isFinite(d) && d > 0 ? Math.min(d, p.duration || d) : p.duration || 0;
}
function nearEnd(): boolean {
  const end = itemEnd();
  return !!(R.P?.v && end && R.P.v.currentTime >= end - 1);
}
export const curPos = (): number => (R.TL ? targetPos(R.TL, sNow()) : 0);
// never past the last second: a start there could never get everyone ready
export function seekRoom(pos: number): void {
  if (!R.TL?.item) return;
  const end = itemEnd();
  send({ type: 'tl-cmd', op: 'seek', pos: Math.max(0, end ? Math.min(pos, end - 1) : pos), rev: R.TL.rev });
}

let seekAt = 0; // when the seek under way (R.seeking) began
// asked: to where the room stands (a jump, a pause), not the drift loop's
function seekTo(t: number, asked = false): void {
  const p = R.P,
    v = p?.v;
  if (!p || !v) return;
  // a jump out of what a Jellyfin stream has loaded: a fresh load there (loading.ts farSeek). A load's first jump is to
  // where it was loaded for: none from 0, with a first piece in that ends before there
  const cur = p.placed ? v.currentTime : p.startAt;
  if (p.jf && p.kind === 'hls' && farSeek(v.buffered, cur, t, p.ptsShift != null, asked)) {
    R.reloadAt(t, 'far-seek');
    return;
  }
  R.seeking = true;
  seekAt = Date.now(); // (tick lets a flag go whose 'seeked' never came)
  try {
    v.currentTime = Math.max(0, t);
  } catch {}
}
// A tab nobody has clicked in may not play sound: then the next click anywhere starts this
// player only (never a room command: ▶ would pause everyone).
function playSafe(): void {
  if (!R.P?.v?.paused) return;
  R.P.v.play()?.catch((e: unknown) => {
    if (!isRefusal(e) || !R.P) return;
    R.P.needGesture = true;
    msg('Click anywhere to join with sound.');
    const unlock = (press: Event): void => {
      if (!R.P) return;
      R.P.needGesture = false;
      msg('');
      press.stopPropagation();
      apply();
    };
    document.addEventListener('click', unlock, { once: true, capture: true });
  });
}
/** What the timeline says, done by the player (which a seek may load again: hence R.P each time). */
export function apply(): void {
  const p = R.P,
    v = p?.v,
    tl = R.TL;
  if (!v || !p.meta || !tl) return;
  clearTimeout(R.playTimer);
  const now = sNow();
  if (tl.phase !== 'playing') {
    v.pause();
    v.playbackRate = 1;
    if (tl.phase === 'paused') R.tel('held');
    const at = reachable(tl.pos, itemEnd());
    if (Math.abs(v.currentTime - at) > 0.3) seekTo(at, true);
    checkReady();
  } else if (now < tl.at) {
    if (Math.abs(v.currentTime - tl.pos) > 0.3) seekTo(tl.pos, true);
    v.pause();
    R.playTimer = setTimeout(playSafe, tl.at - now);
  } else {
    const at = targetPos(tl, now);
    if (driftAction(v.currentTime - at, p.kind).seek) seekTo(at + lead(p));
    playSafe();
  }
  p.placed = true;
  if (R.P?.reported) void R.report('Progress');
  R.renderBar();
}

// It has what plays next. (At the very end there is nothing: 2 in Firefox, 4 in Chrome)
const canPlayOn = (v: HTMLVideoElement): boolean => v.readyState >= 3 || v.ended;

// tl-ready once per rev, when this player can play from the start position
export function checkReady(): void {
  soundCheck();
  const p = R.P,
    v = p?.v,
    tl = R.TL;
  if (!p?.meta || !v || !tl || !gated(tl) || R.sentReadyRev === tl.rev) return;
  const end = itemEnd(),
    at = reachable(tl.pos, end);
  if (R.seeking || !canPlayOn(v) || Math.abs(v.currentTime - at) > 0.5) return;
  const ahead = startAhead(v.buffered, v.currentTime, true);
  if (!readyEnough(ahead, p.kind === 'file', end ? end - at : 0, wantAhead(READY_AHEAD_S))) return;
  if (tl.phase === 'starting' && !soundReady(checkReady)) return;
  R.sentReadyRev = tl.rev;
  send({ type: 'tl-ready', rev: tl.rev });
  R.tel('ready');
}
// The backstop for a player that never gets ready (loading.ts readyStuck): its looked-at time stuck
// short of the start position this rev, then a fresh load there.
function stuckCheck(p: Player, v: HTMLVideoElement, tl: Timeline): void {
  if (!p.jf) return; // (a copy or a movie in pieces waits on its download)
  const sent = R.sentReadyRev === tl.rev,
    stuck =
      gated(tl) &&
      !sent &&
      (R.seeking || !canPlayOn(v) || Math.abs(v.currentTime - reachable(tl.pos, itemEnd())) > 0.5);
  if (!stuck) {
    p.stuckFor = null;
    return;
  }
  if (p.stuckFor?.rev !== tl.rev) p.stuckFor = { ms: 0, at: 0, rev: tl.rev };
  const ms = visibleMs(p.stuckFor, Date.now(), document.hidden),
    look = { phase: tl.phase, sent, stuck, stream: true, needGesture: !!p.needGesture, failed: R.failed, ms };
  if (readyStuck(look)) R.reloadAt(curPos(), 'not-ready');
}
const HELD_MS = 1000;
// A start this player can't load for before a tap (player/elements.ts): the room waits for that viewer, who has to know
function heldCheck(p: Player, tl: Timeline): void {
  if (!gated(tl) || !isHeld(p)) p.heldFor = null;
  else if (visibleMs((p.heldFor ??= { ms: 0, at: 0 }), Date.now(), document.hidden) >= HELD_MS) needClick();
}
let holeAt: { item: string; pos: number } | null = null; // the last hole a load was tried for
// A player standing at a hole in a Jellyfin stream while the room isn't playing (loading.ts atHole):
// loaded again there. One try per place: a hole still there after a fresh load is the stream's own,
// and the ready backstop above has it.
function holeCheck(p: Player, v: HTMLVideoElement): void {
  const at = p.jf && p.kind === 'hls' && v.paused && !nearEnd() && atHole(v.buffered, v.currentTime),
    tried = !!holeAt && holeAt.item === p.item && Math.abs(holeAt.pos - v.currentTime) < 1;
  if (!at || R.failed || tried) {
    p.holeFor = null;
    return;
  }
  p.holeFor ??= { ms: 0, at: 0 };
  if (visibleMs(p.holeFor, Date.now(), document.hidden) < HOLE_STUCK_MS) return;
  holeAt = { item: p.item, pos: v.currentTime };
  R.reloadAt(curPos(), 'hole');
}

// (latched only if the socket took it: the tick and the player's 'ended' say it again)
export function sendEnded(): void {
  if (!R.TL || (R.TL.phase !== 'playing' && R.TL.phase !== 'waiting') || R.sentEndedRev === R.TL.rev) return;
  if (send({ type: 'tl-ended', rev: R.TL.rev })) R.sentEndedRev = R.TL.rev;
}
// a stall that lasts: the room waits for us (for however long: nobody is left behind)
export function sayStalled(v: HTMLVideoElement): void {
  if (R.P?.v !== v || R.TL?.phase !== 'playing' || sNow() < R.TL.at || v.readyState >= 3 || R.waitOn) return;
  if (nearEnd()) {
    sendEnded();
    return;
  } // stuck at the very end: that's the end, not buffering
  R.waitOn = send({ type: 'tl-wait', rev: R.TL.rev, on: true });
  if (!R.waitOn) return;
  if (dry.item !== R.P.item) dry = { item: R.P.item, at: [] };
  dry.at.push(Date.now());
}
// how often this item ran dry here lately, and so how much it wants ahead before it goes on (bankWant)
let dry: { item: string | null; at: number[] } = { item: null, at: [] };
export function wantAhead(want: number): number {
  const now = Date.now(),
    at = R.P && dry.item === R.P.item ? dry.at : [],
    n = at.filter(t => now - t < BANK_FOR_MS).length;
  return bankWant(want, n, n ? now - (at.at(-1) ?? now) : 0);
}

let rewaitAt = 0;
/** A player stalled across a reconnect: its 'waiting' won't fire again, so it is looked at again a moment on. */
export function lookAgain(): void {
  rewaitAt = R.P?.v ? Date.now() + 1000 : 0;
}

// every 250 ms, before anything of up next: a seek that never landed, the ready check, a player that is stuck.
// -> whether the player is still the one it was: a check may have loaded it again
export function checkPlayer(p: Player, v: HTMLVideoElement, tl: Timeline): boolean {
  if (seekStuck(R.seeking, v.seeking, Date.now() - seekAt)) R.seeking = false;
  checkReady();
  stuckCheck(p, v, tl);
  heldCheck(p, tl);
  if (R.P?.v === v) holeCheck(R.P, v);
  return R.P?.v === v;
}
// and after it: a stall that cleared, the item's end, the drift
export function keepStep(p: Player, v: HTMLVideoElement, tl: Timeline): void {
  if (rewaitAt && Date.now() >= rewaitAt) {
    rewaitAt = 0;
    sayStalled(v);
  }
  if (R.waitOn) {
    const ahead = startAhead(v.buffered, v.currentTime, true);
    if (stallOver(v.readyState, ahead, p.kind === 'file', v.currentTime, itemEnd(), wantAhead(STALL_OVER_S))) {
      R.waitOn = false;
      send({ type: 'tl-wait', rev: tl.rev, on: false });
    }
  }
  if (tl.phase === 'playing' && nearEnd() && curPos() >= itemEnd() + 2) sendEnded();
  // the browser paused it, not the room (apply() plays only on a timeline frame): on again, in step below
  const { paused, ended } = v,
    look = { paused, ended, nearEnd: nearEnd(), needGesture: !!p.needGesture, failed: R.failed };
  if (resumeDue(tl, sNow(), look)) playSafe();
  if (tl.phase !== 'playing' || sNow() < tl.at || v.paused || R.seeking || v.readyState < 3 || nearEnd()) return;
  const target = curPos(),
    act = driftAction(v.currentTime - target, p.kind);
  if (act.seek) seekTo(target + lead(p));
  else if (v.playbackRate !== act.rate) v.playbackRate = act.rate;
}
/** Early, so that the answer is in before the first start. */
export const askSoundEarly = (): void => askSound(checkReady);
