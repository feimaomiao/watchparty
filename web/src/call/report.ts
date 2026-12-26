import { ctlSend } from './ctl.ts';
import { closePeer } from './pairs.ts';
import { relayTake } from './relay-probe.ts';
import { S, cameraLines, log, memberOf, wsSend } from './state.ts';
import { AV, FLOW, avWatch, collectStats, flowStep, statsDelta } from './stats.ts';
import type { Sample, Stat } from './stats.ts';
import { capsIdx } from './tiers.ts';
import type { Peer } from './types.ts';
import { emitSoon, pausedFor } from './view.ts';
import { voiceIsoState } from './voice-iso.ts';

const REPORT_MS = 30000;

export function sampleStats(peer: Peer): void {
  peer.pc.getStats().then(
    function (r) {
      const list: Stat[] = [];
      r.forEach(function (s: Stat) {
        list.push(s);
      });
      const c = collectStats(list),
        now = Date.now();
      const changed = Math.abs(c.level - peer.level) > 0.02;
      peer.level = c.level;
      peer.inTier = c.inH ? { height: c.inH, fps: c.inFps } : null;
      const moving = noteAv(peer, c);
      const sound = c.aPkts !== null && peer.avAPkts !== null && c.aPkts - peer.avAPkts >= AV.aPkts;
      peer.avAPkts = c.aPkts;
      noteFlow(peer, c, now);
      maybeReport(peer, c, now);
      if (changed) emitSoon();
      if (S.peers[peer.id] !== peer) return;
      if (moving && !sound) return; // silence (DTX): no word on lip sync
      const w = (S.avWatch[peer.id] = avWatch(S.avWatch[peer.id], c.avSkewMs, moving, now));
      if (w.heal) healAv(peer, c.avSkewMs);
    },
    function () {}
  );
}
const STILL_MS = 3000;
function noteFlow(peer: Peer, c: Sample, now: number): void {
  const was = peer.flow,
    m = memberOf(peer.id),
    on = !!m?.cam && !pausedFor(peer),
    f = (peer.flow = flowStep(was, { cam: on, frames: c.vFrames, pkts: c.aPkts }, now));
  if (!was || !f.seen) return;
  const still = now - f.moveAt >= STILL_MS;
  if ((still && now - f.moveAt < 62000) || f.slowAt || now - was.moveAt >= STILL_MS || was.slowAt) emitSoon();
  if (still) {
    peer.stillQuiet = peer.stillQuiet || now - f.heardAt >= STILL_MS;
    return;
  }
  const ms = f.moveAt - was.moveAt;
  if (ms >= STILL_MS && now - was.t <= FLOW.gapMs)
    wsSend({
      type: 'call-event',
      data: {
        ev: 'still',
        detail: (m?.user || '?') + ' ' + (ms / 1000).toFixed(1) + ' s' + (peer.stillQuiet ? ', sound too' : '')
      }
    });
  peer.stillQuiet = false;
}
function noteAv(peer: Peer, c: Sample): boolean {
  const moving = c.vFrames !== null && peer.avFrames !== null && c.vFrames > peer.avFrames;
  peer.avFrames = c.vFrames;
  if (moving && c.avSkewMs !== null) peer.avLast = c.avSkewMs;
  return moving;
}
function healAv(peer: Peer, skewMs: number | null): void {
  log('lip sync off', peer.id, skewMs, 'ms: rebuilding the pair');
  wsSend({ type: 'call-event', data: { ev: 'av-heal', detail: 'skew ' + skewMs + ' ms' } });
  ctlSend(peer, { t: 'bye' });
  closePeer(peer.id, 'lip sync');
}
function maybeReport(peer: Peer, c: Sample, now: number): void {
  if (!peer.rep) {
    peer.rep = { c, t: now };
    return;
  }
  if (now - peer.rep.t < REPORT_MS) return;
  const who = peer.user;
  const data: Record<string, unknown> = { ...statsDelta(peer.rep.c, c, now - peer.rep.t) };
  peer.rep = { c, t: now };
  const skew = peer.avLast;
  peer.avLast = null;
  if (!who) return;
  data.peer = who;
  if (skew !== null) data.avSkewMs = skew;
  if (S.duck.allMs) data.duckPct = Math.round((100 * S.duck.onMs) / S.duck.allMs);
  for (const k of ['rttMs', 'jitterMs', 'inH', 'inFps', 'outH', 'outFps', 'cand', 'candRemote', 'codec'] as const) {
    const v = c[k];
    if (v !== null) data[k] = typeof v === 'number' ? Math.round(v * 10) / 10 : v;
  }
  data.pressure = S.myPressure;
  data.cam = S.cam;
  data.mic = S.mic;
  data.prio = S.prio;
  const mine = capsIdx(S.caps);
  data.capUpV = mine.up.v;
  data.capDownV = mine.down.v;
  data.tierV = peer.applied.v;
  data.adaptV = peer.adapt.v;
  data.peerDownV = peer.peerDown.v;
  data.peerP = peer.peerP;
  data.dispV = peer.displayV;
  data.ns = S.proc.ns;
  data.ec = S.proc.ec;
  data.agc = S.proc.agc;
  data.voiceIso = voiceIsoState();
  const lines = cameraLines();
  data.pure = S.pure;
  data.free = S.free;
  data.capH = lines || S.capH;
  try {
    Object.assign(data, S.context?.());
  } catch {}
  relayTake(function (relay) {
    Object.assign(data, relay);
    wsSend({ type: 'call-stats', data });
  });
}
