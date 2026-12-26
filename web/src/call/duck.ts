import type { Host } from '../room/host.ts';
import { peerDb, peerVol } from './sound.ts';
import { S, log, pairs } from './state.ts';
import type { Peer } from './types.ts';
import { DB_SILENT, DUCK, duckStep } from './voice.ts';

type Ducker = Pick<Host, 'duckOn' | 'duck'>;
function duckHost(): Ducker | null {
  return window.__wpHost || null;
}
function duckHeard(peer: Peer): boolean {
  return peer.remoteMic !== false && !!peer.audioEl && !(peer.audioBlocked && peer.audioEl.paused) && peerVol(peer) > 0;
}
function duckWanted(h: Ducker | null): boolean {
  try {
    return S.inCall && !!h?.duckOn();
  } catch {
    return false;
  }
}
function duckBeat(): void {
  const d = S.duck,
    now = Date.now(),
    dt = d.at ? now - d.at : 0,
    h = duckHost();
  let db = DB_SILENT,
    heard = false;
  d.at = now;
  if (duckWanted(h)) {
    for (const peer of pairs()) {
      if (duckHeard(peer)) {
        heard = true;
        db = Math.max(db, peerDb(peer, now));
      }
    }
  }
  d.st = duckStep(d.st, db, dt, DUCK);
  const depth = d.st.depth;
  if (heard) {
    d.allMs += dt;
    if (depth > 0) d.onMs += dt;
  }
  if (h && (depth > 0 || d.sent > 0)) {
    try {
      h.duck(depth);
    } catch (e) {
      log('duck', e);
    }
  }
  d.sent = depth;
  if (!heard && depth === 0) {
    if (d.timer) clearInterval(d.timer);
    d.timer = null;
    d.at = 0;
    d.st = { loudMs: 0, holdLeftMs: 0, depth: 0 };
  }
}
export function duckWake(): void {
  const h = duckHost();
  if (S.duck.timer || !duckWanted(h)) return;
  if ([...pairs()].some(duckHeard)) S.duck.timer = setInterval(duckBeat, DUCK.pollMs);
}
