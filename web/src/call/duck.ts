// The movie's duck: a 25 ms poll of who's talking (the envelope itself is in voice.ts).
import type { Host } from '../room/host.ts';
import { peerVol } from './sound.ts';
import { S, log, pairs } from './state.ts';
import type { Peer } from './types.ts';
import { DB_SILENT, DUCK, dbOf, duckStep } from './voice.ts';

// The page (window.__wpHost's duckOn / duck) is read at call time. tick() starts it. It runs while
// the room wants it, we're in a call and someone can be heard; once none of that holds it reads
// silence, so the movie comes back up by the same release, and it stops itself at depth 0. Your own
// voice never comes into it. Ignored: a peer this viewer can't hear. Not audioEl.muted: that's also how a voice boosted past 100% plays.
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
// The voice's level: the RTP audio level of its transceiver's receiver. A level that isn't there
// reads as silent, and so does a frozen one (DUCK says why).
export function peerDb(peer: Peer, now: number): number {
  let s: RTCRtpSynchronizationSource | undefined;
  try {
    s = peer.tx.audio?.receiver.getSynchronizationSources()[0];
  } catch {}
  if (!s) return DB_SILENT;
  if (s.rtpTimestamp !== peer.duckRtp) {
    peer.duckRtp = s.rtpTimestamp;
    peer.duckRtpAt = now;
  }
  return now - (peer.duckRtpAt ?? now) > DUCK.frozenMs ? DB_SILENT : dbOf(s.audioLevel ?? 0);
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
    d.st = { armMs: 0, holdMs: 0, depth: 0 };
  }
}
export function duckWake(): void {
  const h = duckHost();
  if (S.duck.timer || !duckWanted(h)) return;
  if ([...pairs()].some(duckHeard)) S.duck.timer = setInterval(duckBeat, DUCK.pollMs);
}
