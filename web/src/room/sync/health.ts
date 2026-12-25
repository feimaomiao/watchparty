// How this player is doing, told to the room; how the others' are, said in the status line.
import { READY_AHEAD_S, needAhead, startAhead } from '../loading.ts';
import type { Player, Timeline } from '../app.ts';
import { RATE_WINDOW_MS, fillRate, playerState, stateDue, stateOf } from '../player-health.ts';
import type { Health, Piece, TheirHealth } from '../player-health.ts';
import { statusLine, troubleLine } from '../status-line.ts';
import { gated } from '../timeline.ts';
import { R } from '../page/core.ts';
import { status } from '../page/stage.ts';
import { itemEnd, wantAhead } from './player.ts';

const LINE_MS = 500; // how often the lines that count seconds are drawn again
const fine: Health = { state: 'ok', eta: null };
let sent: (Health & { at: number }) | null = null, // as the room last heard it
  mine = fine;
let seen: { t: number; end: number }[] = [], // where the buffer ended, over the last RATE_WINDOW_MS
  seenOf: Player | null = null;
let others = new Map<string, { state: string; at: number }>(); // user -> their state, and since when
let waitOf = '', // what the room is at: the item and the phase, and since when
  waitAt = 0,
  linesAt = 0;

// a Jellyfin stream's pieces, by the speed it has had lately; null: not known
function pieceOf(p: Player): Piece | null {
  const f = p.abr?.frags.at(-1);
  if (!f) return null;
  const pipe = R.stream.pipeBps() ?? 0,
    bps = R.stream.contentBps() ?? 0;
  return f.dur > 0 && pipe > 0 && bps > 0 ? { s: (f.dur * bps) / pipe, dur: f.dur, at: f.at } : null;
}
function healthNow(p: Player, tl: Timeline): Health {
  const now = Date.now(),
    end = itemEnd();
  if (seenOf !== p) {
    seenOf = p;
    seen = [];
  }
  const v = p.meta ? p.v : undefined,
    ahead = v ? startAhead(v.buffered, v.currentTime, v.readyState >= 3) : 0;
  if (v) {
    // (dry, the place may be past what's here: the room's, a moment on. Nothing came in for that)
    const last = seen.at(-1),
      to = ahead > 0 || !last ? v.currentTime + ahead : last.end;
    if (last && to < last.end - 1) seen = []; // (a jump back, out of it: another stretch of the stream)
    seen = [...seen, { t: now, end: to }].filter(x => now - x.t <= RATE_WINDOW_MS);
  }
  const gate = gated(tl),
    stream = p.kind !== 'file' && !p.roll,
    left = end && p.v ? end - p.v.currentTime : 0;
  return playerState({
    failed: R.failed,
    click: !!p.needGesture,
    ready: gate ? R.sentReadyRev === tl.rev : !!(v && p.hadPicture),
    loaded: !!p.hadPicture,
    usualMs: R.usualLoadMs(p),
    tookMs: now - p.t0,
    ahead,
    need: needAhead(wantAhead(READY_AHEAD_S), end && p.v ? Math.max(0.01, left) : 0),
    stalled: R.waitOn,
    rate: stream ? fillRate(seen) : null,
    piece: stream ? pieceOf(p) : null,
    now,
    stream: stream && !!p.v && !p.v.paused && tl.phase === 'playing',
    left,
    was: mine.state
  });
}
// every tick: said when it changes, or when its estimate turns out well off (R.sendCopyState carries it)
export function healthTick(): void {
  const tl = R.TL,
    p = R.P;
  if (tl?.item && p?.item === tl.item) {
    mine = healthNow(p, tl);
    if (stateDue(sent, mine, Date.now())) R.sendCopyState();
  } else mine = fine;
  if (Date.now() - linesAt >= LINE_MS) renderLine();
}
// for the copy-state frame, which goes out every 15 s too
export function sayHealth(now = false): Health {
  if (now) sent = { ...mine, at: Date.now() };
  return mine;
}
export function heardStates(): void {
  const now = Date.now(),
    next: typeof others = new Map();
  for (const { user } of R.HOLDERS) {
    const s = stateOf(R.HOLDERS, user, now, now),
      was = others.get(user);
    if (s) next.set(user, { state: s.state, at: was?.state === s.state ? was.at : now });
  }
  others = next;
  renderLine();
}
/** A new socket: the server forgot what the old one said, and says the others' again. */
export function forgetStates(): void {
  sent = null;
  R.HOLDERS = [];
  others = new Map();
}

export function statusText(): string {
  const tl = R.TL;
  if (R.offline) return 'Reconnecting…'; // (what the others do isn't known now)
  if (!tl?.item) return '';
  const now = Date.now(),
    states = new Map<string, TheirHealth | null>(),
    since = new Map<string, number>();
  if (waitOf !== tl.item + tl.phase) {
    waitOf = tl.item + tl.phase;
    waitAt = now;
  }
  for (const [user, o] of others) {
    states.set(user, stateOf(R.HOLDERS, user, R.holdersAt, now));
    since.set(user, now - o.at);
  }
  states.set(R.me, { ...mine, name: R.me }); // (its own: no round trip)
  return (
    statusLine(tl, R.me, { states, sinceMs: now - waitAt }) ||
    (tl.phase === 'playing' ? troubleLine(states, R.me, since) : '')
  );
}
export function renderLine(): void {
  linesAt = Date.now();
  status(statusText());
  R.infoState();
}
