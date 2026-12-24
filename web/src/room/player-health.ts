// How each viewer's player is doing (the copy-state frames' state and eta), said to the others.
import type { CopyUser } from '../shared/protocol.gen.ts';

// A player says: loading (nothing to play yet), click (the browser wants a click first), stalled (it ran
// dry), low (a stream coming in slower than it plays, close to running dry), failed, ok. The server adds
// away: their connection dropped a moment ago, and the room plays on for now (hub.py). eta, s: until it
// can play again; for low, until it runs dry; null when there's nothing to go by.
export const RATE_WINDOW_MS = 15000, // how far back a stream's speed is looked at
  RATE_MIN_MS = 5000,
  LOW_ON_S = 10, // this little ahead, and dry within LOW_DRY_S, is low; until LOW_OFF_S is ahead
  LOW_OFF_S = 16,
  LOW_DRY_S = 30,
  LATE_MS = 8000, // a wait this long with no estimate says how long it has been
  FAILED_SAID_MS = 30000,
  LOW_SAID_S = 15, // the others hear of a low one only this close to it
  ETA_MAX_S = 600;

/** How a player is: its state and the seconds until that ends, null when nothing says. */
export interface Health {
  state: string;
  eta: number | null;
}
/** Somebody's, as the server passes it on. */
export interface TheirHealth extends Health {
  name: string;
}
/** A stream's pieces, from its last ones: how long one takes to come, how long it plays, when the last was asked for. */
export interface Piece {
  s: number;
  dur: number;
  at: number;
}

// Seconds of the item coming in per second, from [{t ms, end: where the buffer ends, s}]; null: too little seen
export function fillRate(seen: { t: number; end: number }[]): number | null {
  const a = seen[0],
    b = seen.at(-1);
  if (!a || !b || b.t - a.t < RATE_MIN_MS) return null;
  return Math.max(0, ((b.end - a.end) * 1000) / (b.t - a.t));
}
export function playerState(s: {
  failed: boolean;
  click: boolean;
  ready: boolean; // nothing to wait for on this page
  loaded: boolean; // it has had a picture
  usualMs: number; // what a load here usually takes
  tookMs: number; // this one so far
  ahead: number;
  need: number; // s wanted ahead to go on
  stalled: boolean;
  rate: number | null; // fillRate
  piece?: Piece | null;
  now: number;
  stream: boolean;
  left: number; // s to the item's end
  was: string; // the state it was in
}): Health {
  if (s.failed) return { state: 'failed', eta: null };
  if (s.click) return { state: 'click', eta: null };
  if (!s.ready || s.stalled) {
    let ms: number | null = null;
    if (!s.loaded) ms = s.usualMs > 0 ? s.usualMs - s.tookMs : null;
    // (as many pieces as it takes, less the time the one under way has had)
    else if (s.piece)
      ms = Math.max(1, Math.ceil((s.need - s.ahead) / s.piece.dur)) * s.piece.s * 1000 - (s.now - s.piece.at);
    else if (s.rate !== null && s.rate > 0.05) ms = (Math.max(0, s.need - s.ahead) * 1000) / s.rate;
    return {
      state: s.stalled ? 'stalled' : 'loading',
      eta: ms !== null && ms > 0 ? Math.min(ETA_MAX_S, Math.ceil(ms / 1000)) : null
    };
  }
  if (s.stream && s.rate !== null && s.rate < 0.95 && s.ahead < s.left - 1) {
    const dry = s.ahead / (1 - s.rate);
    if (s.ahead < (s.was === 'low' ? LOW_OFF_S : LOW_ON_S) && dry < (s.was === 'low' ? 2 : 1) * LOW_DRY_S)
      return { state: 'low', eta: Math.max(1, Math.round(dry)) };
  }
  return { state: 'ok', eta: null };
}
// Whether the others should hear of it now. last: {state, eta, at ms} as sent, or null
export function stateDue(last: (Health & { at: number }) | null | undefined, h: Health, now: number): boolean {
  if (!last) return h.state !== 'ok';
  if (last.state !== h.state) return true;
  if (h.state === 'ok' || now - last.at < 3000) return false;
  const left = last.eta === null ? null : last.eta - (now - last.at) / 1000;
  if (h.eta === null) return false; // (theirs runs out by itself)
  return left === null || Math.abs(left - h.eta) >= 4;
}
// One user's entry of the copy-states frame that came at `at`, its eta run down to now; null: none
export function stateOf(
  users: CopyUser[] | null | undefined,
  user: string,
  at: number,
  now: number
): TheirHealth | null {
  let best: CopyUser | undefined;
  for (const u of users ?? []) {
    if (u.user !== user || !u.state) continue;
    if (!best || best.state === 'failed' || (u.state === 'ok' && best.state !== 'ok')) best = u; // (two tabs: the one that plays)
  }
  if (!best) return null;
  const left = typeof best.eta === 'number' ? best.eta - (now - at) / 1000 : 0;
  return { state: best.state, eta: left >= 0.5 ? left : null, name: best.name || best.user };
}
