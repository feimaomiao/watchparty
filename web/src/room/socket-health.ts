import type { Player } from './app.ts';

// The browser answers the server's pings beneath the page, so a connection dead in both directions shows here only as
// silence. A hidden or frozen tab's timers are held back.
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

export function clockOffset(samples: { c: number; s: number; r: number }[]): { offset: number; rtt: number } | null {
  let best: { offset: number; rtt: number } | null = null;
  for (const x of samples) {
    const rtt = x.r - x.c;
    if (rtt < 0) continue;
    if (!best || rtt < best.rtt) best = { offset: x.s - (x.c + x.r) / 2, rtt };
  }
  return best;
}
