import { PLAYER_STATES } from '../shared/limits.gen.ts';
import type { CopyUser } from '../shared/protocol.gen.ts';

export const RATE_WINDOW_MS = 15000,
  RATE_MIN_MS = 5000,
  LOW_ON_S = 10,
  LOW_OFF_S = 16,
  LOW_DRY_S = 30,
  LATE_MS = 8000,
  FAILED_SAID_MS = 30000,
  LOW_SAID_S = 15,
  ETA_MAX_S = 600;

export type PlayerState = (typeof PLAYER_STATES)[number];
const SHOWN_STATES = [...PLAYER_STATES, 'away'] as const;
export type TheirState = (typeof SHOWN_STATES)[number] | 'other';
const readState = (state: string): TheirState => SHOWN_STATES.find(known => known === state) ?? 'other';

export interface Health {
  state: PlayerState;
  eta: number | null;
}
export interface TheirHealth {
  state: TheirState;
  eta: number | null;
  name: string;
}
export interface Piece {
  s: number;
  dur: number;
  at: number;
}

export function fillRate(seen: { t: number; end: number }[]): number | null {
  const a = seen[0],
    b = seen.at(-1);
  if (!a || !b || b.t - a.t < RATE_MIN_MS) return null;
  return Math.max(0, ((b.end - a.end) * 1000) / (b.t - a.t));
}
export function playerState(s: {
  failed: boolean;
  click: boolean;
  ready: boolean;
  loaded: boolean;
  usualMs: number;
  tookMs: number;
  ahead: number;
  need: number;
  stalled: boolean;
  rate: number | null;
  piece?: Piece | null;
  now: number;
  stream: boolean;
  left: number;
  was: PlayerState;
}): Health {
  if (s.failed) return { state: 'failed', eta: null };
  if (s.click) return { state: 'click', eta: null };
  if (!s.ready || s.stalled) {
    let ms: number | null = null;
    if (!s.loaded) ms = s.usualMs > 0 ? s.usualMs - s.tookMs : null;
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
export function stateDue(last: (Health & { at: number }) | null | undefined, h: Health, now: number): boolean {
  if (!last) return h.state !== 'ok';
  if (last.state !== h.state) return true;
  if (h.state === 'ok' || now - last.at < 3000) return false;
  const left = last.eta === null ? null : last.eta - (now - last.at) / 1000;
  if (h.eta === null) return false;
  return left === null || Math.abs(left - h.eta) >= 4;
}
export function stateOf(
  users: CopyUser[] | null | undefined,
  user: string,
  at: number,
  now: number
): TheirHealth | null {
  let best: CopyUser | undefined;
  for (const u of users ?? []) {
    if (u.user !== user || !u.state) continue;
    if (!best || best.state === 'failed' || (u.state === 'ok' && best.state !== 'ok')) best = u;
  }
  if (!best) return null;
  const left = typeof best.eta === 'number' ? best.eta - (now - at) / 1000 : 0;
  return { state: readState(best.state), eta: left >= 0.5 ? left : null, name: best.name || best.user };
}
