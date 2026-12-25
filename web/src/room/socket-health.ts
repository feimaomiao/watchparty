// The room's one socket: whether it is alive, and what the server is told of the last one.
import type { Player } from './app.ts';

// The page's own check of its socket. The server pings and the browser pongs beneath the page, so a
// connection dead in both directions shows here only as silence (2026-11-09: the room waited for a
// viewer whose page played on, unaware). Every LIVE_MS the page asks the server a question it
// always answers; any frame heard clears it. live: {asked: checks a question has been out for,
// 0 = none}; heard: a frame came since the last check. -> 'ask' (send the question), 'wait', or
// 'dead' (out for LIVE_MISSES checks: give the socket up and open a new one). Counted in checks,
// not seconds: a tab whose timers were held back (hidden, frozen) hears the answer before its next
// check and isn't taken for dead -- giving up a live socket would be a drop, pausing the room. The
// server gives a silent player about 9 s, so a socket given up here (12 s at the least) is one it
// has closed already.
export const LIVE_MS = 4000,
  LIVE_MISSES = 3,
  LIVE_CONNECT_CHECKS = 5;
export function liveCheck(live: { asked: number }, heard: boolean): 'ask' | 'wait' | 'dead' {
  if (heard) live.asked = 0;
  if (!live.asked) {
    live.asked = 1;
    return 'ask';
  }
  if (live.asked >= LIVE_MISSES) return 'dead';
  live.asked++;
  return 'wait';
}

// How this page lost its last socket, told to the server in the next hello (its join line, wire.py
// back_note), so a drop is seen from both ends: the server knows only that a socket ended.
// sock: {openAt, heardAt} of the socket that went (0: never); gaveUp: this page let it go
// (liveCheck, or it never opened) instead of the browser reporting a close. how: 'close' | 'dead'
// (given up, quiet) | 'connect' (it never opened).
export interface Lost {
  at: number;
  how: 'close' | 'dead' | 'connect';
  code: number | null;
  clean: boolean;
  openMs: number | null;
  quietMs: number | null;
  online: boolean;
  hidden: boolean;
  tries: number;
}
export function lostNote(
  sock: { openAt: number; heardAt: number },
  ev: Pick<CloseEvent, 'code' | 'wasClean'> | null,
  gaveUp: boolean,
  now: number,
  online: boolean,
  hidden: boolean
): Lost {
  return {
    at: now,
    how: !sock.openAt ? 'connect' : gaveUp ? 'dead' : 'close',
    code: ev?.code ?? null,
    clean: !!ev?.wasClean,
    openMs: sock.openAt ? now - sock.openAt : null,
    quietMs: sock.heardAt ? now - sock.heardAt : null,
    online: online !== false,
    hidden,
    tries: 0
  };
}
export function backNote(lost: Lost, now: number) {
  return {
    how: lost.how,
    code: lost.code,
    clean: lost.clean,
    awayMs: Math.max(0, now - lost.at),
    openMs: lost.openMs,
    quietMs: lost.quietMs,
    tries: lost.tries,
    online: lost.online,
    hidden: lost.hidden
  };
}
// Where this page's player is, for the hello (2026-11-10): a drop's reconcile (timeline.py back)
// keeps the room going when it is on the room's clock, else lines everyone up again here. P: R.P;
// serverNow: server ms now. Playing only when the picture really is moving (not paused, not
// waiting on a click for sound, not starved). undefined: no player to speak of.
export function playNote(
  P: Player | null | undefined,
  serverNow: number
): { item: string; pos: number; at: number; playing: boolean } | undefined {
  const v = P?.v;
  if (!v || !P.meta || !P.item || !isFinite(v.currentTime)) return undefined;
  return {
    item: P.item,
    pos: Math.round(v.currentTime * 1000) / 1000,
    at: Math.round(serverNow),
    playing: !v.paused && !P.needGesture && v.readyState >= 3
  };
}

// Clock samples {c: sent (local ms), s: server ms, r: received (local ms)}: the offset (server -
// local) from the one with the shortest round trip, where the guess is best (error ≤ rtt/2).
export function clockOffset(samples: { c: number; s: number; r: number }[]): { offset: number; rtt: number } | null {
  let best: { offset: number; rtt: number } | null = null;
  for (const x of samples) {
    const rtt = x.r - x.c;
    if (rtt < 0) continue;
    if (!best || rtt < best.rtt) best = { offset: x.s - (x.c + x.r) / 2, rtt };
  }
  return best;
}
