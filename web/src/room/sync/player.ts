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

const lead = (p: Player): number => (p.kind === 'file' ? 0.05 : 0.3);

export function itemEnd(): number {
  const p = R.P;
  if (!p) return 0;
  if (p.roll && !p.roll.done() && p.duration) return p.duration;
  const d = p.v ? p.v.duration : NaN;
  return isFinite(d) && d > 0 ? Math.min(d, p.duration || d) : p.duration || 0;
}
function nearEnd(): boolean {
  const end = itemEnd();
  return !!(R.P?.v && end && R.P.v.currentTime >= end - 1);
}
export const curPos = (): number => (R.TL ? targetPos(R.TL, sNow()) : 0);
export function seekRoom(pos: number): void {
  if (!R.TL?.item) return;
  const end = itemEnd();
  send({ type: 'tl-cmd', op: 'seek', pos: Math.max(0, end ? Math.min(pos, end - 1) : pos), rev: R.TL.rev });
}

let seekAt = 0;
function seekTo(t: number, asked = false): void {
  const p = R.P,
    v = p?.v;
  if (!p || !v) return;
  const cur = p.placed ? v.currentTime : p.startAt;
  if (p.jf && p.kind === 'hls' && farSeek(v.buffered, cur, t, p.ptsShift != null, asked)) {
    R.reloadAt(t, 'far-seek');
    return;
  }
  R.seeking = true;
  seekAt = Date.now();
  try {
    v.currentTime = Math.max(0, t);
  } catch {}
}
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

// (at the very end Firefox says readyState 2, Chrome 4)
const canPlayOn = (v: HTMLVideoElement): boolean => v.readyState >= 3 || v.ended;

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
function stuckCheck(p: Player, v: HTMLVideoElement, tl: Timeline): void {
  if (!p.jf) return;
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
function heldCheck(p: Player, tl: Timeline): void {
  if (!gated(tl) || !isHeld(p)) p.heldFor = null;
  else if (visibleMs((p.heldFor ??= { ms: 0, at: 0 }), Date.now(), document.hidden) >= HELD_MS) needClick();
}
let holeAt: { item: string; pos: number } | null = null;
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

export function sendEnded(): void {
  if (!R.TL || (R.TL.phase !== 'playing' && R.TL.phase !== 'waiting') || R.sentEndedRev === R.TL.rev) return;
  if (send({ type: 'tl-ended', rev: R.TL.rev })) R.sentEndedRev = R.TL.rev;
}
export function sayStalled(v: HTMLVideoElement): void {
  if (R.P?.v !== v || R.TL?.phase !== 'playing' || sNow() < R.TL.at || v.readyState >= 3 || R.waitOn) return;
  if (nearEnd()) {
    sendEnded();
    return;
  }
  R.waitOn = send({ type: 'tl-wait', rev: R.TL.rev, on: true });
  if (!R.waitOn) return;
  if (dry.item !== R.P.item) dry = { item: R.P.item, at: [] };
  dry.at.push(Date.now());
}
let dry: { item: string | null; at: number[] } = { item: null, at: [] };
export function wantAhead(want: number): number {
  const now = Date.now(),
    at = R.P && dry.item === R.P.item ? dry.at : [],
    n = at.filter(t => now - t < BANK_FOR_MS).length;
  return bankWant(want, n, n ? now - (at.at(-1) ?? now) : 0);
}

let rewaitAt = 0;
export function lookAgain(): void {
  rewaitAt = R.P?.v ? Date.now() + 1000 : 0;
}

export function checkPlayer(p: Player, v: HTMLVideoElement, tl: Timeline): boolean {
  if (seekStuck(R.seeking, v.seeking, Date.now() - seekAt)) R.seeking = false;
  checkReady();
  stuckCheck(p, v, tl);
  heldCheck(p, tl);
  if (R.P?.v === v) holeCheck(R.P, v);
  return R.P?.v === v;
}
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
  const { paused, ended } = v,
    look = { paused, ended, nearEnd: nearEnd(), needGesture: !!p.needGesture, failed: R.failed };
  if (resumeDue(tl, sNow(), look)) playSafe();
  if (tl.phase !== 'playing' || sNow() < tl.at || v.paused || R.seeking || v.readyState < 3 || nearEnd()) return;
  const target = curPos(),
    act = driftAction(v.currentTime - target, p.kind);
  if (act.seek) seekTo(target + lead(p));
  else if (v.playbackRate !== act.rate) v.playbackRate = act.rate;
}
export const askSoundEarly = (): void => askSound(checkReady);
