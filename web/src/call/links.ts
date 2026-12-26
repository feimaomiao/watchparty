import type { MemberView } from '../shared/protocol.gen.ts';
import { dict } from '../shared/dict.ts';
import { lsSet } from '../shared/storage.ts';
import { ctlSend, sendDownCaps } from './ctl.ts';
import { MIC_RETRY_MS, reacquireMic, reapplyVideo, sizeConstraints } from './devices.ts';
import { duckWake } from './duck.ts';
import { closePeer, ensurePeer } from './pairs.ts';
import { CAPTURE_AGAIN_MS, captureShort, captureTarget, holdForPhotos } from './picture.ts';
import { linkFree, nextTier, pressureFromHealth } from './pressure.ts';
import { sampleStats } from './report.ts';
import { applyVols, boostCheck, soundAgain } from './sound.ts';
import { S, cameraLines, log, pairs, reportError, track, wsSend } from './state.ts';
import {
  MAX,
  askLimit,
  capsIdx,
  capsJson,
  capsText,
  displayTier,
  effectiveCap,
  encodingFor,
  parseCaps,
  pureDue,
  pureLine,
  receiveCeil,
  sendLimit
} from './tiers.ts';
import type { Tier } from './tiers.ts';
import type { Kind, Peer } from './types.ts';
import { GRACE_MS, emit } from './view.ts';

const REFRESH_MS = 5000;
const FREE_HOLD_MS = 10000;
const CONNECT_MS = 20000;
const RECREATE_COOLDOWN_MS = 3000;

function applyEnc(peer: Peer, kind: Kind, idx: number): void {
  const sender = peer.tx[kind]?.sender;
  if (!sender) return;
  const params = sender.getParameters(),
    e0 = params.encodings?.[0];
  if (!e0) return;
  const key = kind === 'video' ? 'v' : 'a',
    enc = encodingFor(key, idx, cameraLines());
  e0.active = enc.active;
  if (enc.active) {
    e0.maxBitrate = enc.maxBitrate;
    if ('maxFramerate' in enc) {
      e0.maxFramerate = enc.maxFramerate;
      e0.scaleResolutionDownBy = enc.scaleResolutionDownBy;
    }
  }
  sender.setParameters(params).then(
    function () {
      peer.applied[key] = idx;
      emit();
    },
    function (err) {
      log('setParameters', kind, err);
    }
  );
}

export function tick(): void {
  if (!S.inCall) return;
  duckWake();
  const now = Date.now();
  S.myPressure = S.prio === 'cams' ? 0 : pressureFromHealth(window.__wpPlayHealth, now);
  const free = linkFree(window.__wpPlayHealth, copyComing(), now);
  if (free) S.freeAt = now;
  setFree(free || (S.free && now - S.freeAt < FREE_HOLD_MS));
  if (S.micGone && now >= S.micRetryAt) {
    S.micRetryAt = now + MIC_RETRY_MS;
    reacquireMic().then(null, function () {});
  }
  applyVols();
  boostCheck(now);
  if (!S.admitted) return;
  if (now - S.refreshedAt >= REFRESH_MS) {
    S.refreshedAt = now;
    S.sentPressure = -1;
    for (const peer of pairs()) peer.sentDown = null;
    sendDownCaps();
  }
  if (S.myPressure !== S.sentPressure) {
    S.sentPressure = S.myPressure;
    for (const peer of pairs()) ctlSend(peer, { t: 'pressure', p: S.myPressure });
  }
  const up = capsIdx(S.caps).up;
  let anyFull = false;
  for (const peer of pairs()) {
    if (peer.badSince !== null && now - peer.badSince > GRACE_MS) {
      closePeer(peer.id, 'ice gone');
      continue;
    }
    if (!peer.everConnected && now - peer.createdAt > CONNECT_MS) {
      closePeer(peer.id, 'connect timeout');
      continue;
    }
    peer.adapt = nextTier(peer.adapt, Math.max(S.myPressure, peer.peerP), now);
    const eff = effectiveCap(up, peer.peerDown, peer.adapt);
    if (eff.v >= MAX.v) anyFull = true;
    if (eff.v !== peer.applied.v) applyEnc(peer, 'video', eff.v);
    if (eff.a !== peer.applied.a) applyEnc(peer, 'audio', eff.a);
    notePureLink(peer, up, now);
    sampleStats(peer);
  }
  manageCapture(anyFull || holdForPhotos(S.photos, S.members, S.myPressure), now);
  reconcile(now);
}

function notePureLink(peer: Peer, up: Tier, now: number): void {
  if (!S.pure || !peer.everConnected || peer.badSince !== null) {
    peer.pureLog = null;
    return;
  }
  const line = pureLine(
    peer.user || '?',
    sendLimit(up.v, peer.peerDown.v, peer.adapt.v),
    askLimit(capsIdx(S.caps).down.v, peer.displayV),
    S.cam ? cameraLines() : 0
  );
  peer.pureLog = pureDue(peer.pureLog || { line: '', since: now, sent: '' }, line, now);
  if (peer.pureLog.due)
    wsSend({
      type: 'call-event',
      data: { ev: 'pure-link', detail: (line + ' in=' + (peer.inTier ? peer.inTier.height : 0)).slice(0, 200) }
    });
}

function manageCapture(anyFull: boolean, now: number): void {
  const tg = captureTarget(anyFull, S.fullAt, now);
  S.fullAt = tg.fullAt;
  if (S.capBusy || S.photoBusy) return;
  const vt = track('video');
  if (tg.h !== S.capH) S.capAsks = 0;
  else if (!askAgain(vt, now)) return;
  if (!vt || !S.cam || !vt.applyConstraints) {
    S.capH = tg.h;
    return;
  }
  S.capBusy = true;
  S.capAsks++;
  S.capAskedAt = now;
  const want = tg.h;
  void vt
    .applyConstraints(sizeConstraints(want))
    .then(null, function (e) {
      reportError('capture size', e);
    })
    .then(function () {
      S.capBusy = false;
      S.capH = want;
      reapplyVideo();
      emit();
    });
}
function askAgain(vt: MediaStreamTrack | null, now: number): boolean {
  if (!vt || !S.cam || !vt.getCapabilities) return false;
  if (S.capAsks && now - S.capAskedAt < (CAPTURE_AGAIN_MS[S.capAsks - 1] ?? Infinity)) return false;
  try {
    return captureShort(S.capH, vt.getSettings(), vt.getCapabilities());
  } catch {
    return false;
  }
}
function reconcile(now: number): void {
  for (const m of S.members) {
    if (unpaired(m) && now - (S.closedAt[m.id] ?? -Infinity) >= RECREATE_COOLDOWN_MS) ensurePeer(m.id, true);
  }
}
export function unpaired(m: MemberView): boolean {
  return m.id !== S.id && !m.grace && !S.peers[m.id];
}

export function setDisplayHeights(map: Record<string, number | undefined> | null | undefined): void {
  const px = (S.dispPx = map ?? dict<number>());
  for (const peer of pairs()) peer.displayV = displayTier(px[peer.id], receiveCeil(S.pure || S.free));
  sendDownCaps();
}
function reCeil(): void {
  if (S.dispPx) setDisplayHeights(S.dispPx);
  else sendDownCaps();
  emit();
}
export function setPure(on: boolean): void {
  if (on === S.pure) return;
  S.pure = on;
  reCeil();
  soundAgain();
}
function setFree(on: boolean): void {
  if (on === S.free) return;
  S.free = on;
  log('link free', on);
  reCeil();
}
function copyComing(): boolean {
  try {
    const lc = window.__wpLocalCopy;
    return !!lc?.job?.() || !!lc?.rollBusy?.();
  } catch {
    return false;
  }
}

export function setPrio(p: string): void {
  S.prio = p === 'cams' ? 'cams' : 'movie';
  lsSet('wp_call_prio', S.prio);
  tick();
  emit();
}

export function setCaps(caps?: Parameters<typeof capsJson>[0] | null): void {
  const was = capsText(S.caps);
  S.caps = parseCaps(capsJson(caps || {}));
  lsSet('wp_call_caps', capsJson(S.caps));
  if (capsText(S.caps) !== was)
    wsSend({ type: 'call-event', data: { ev: 'caps', detail: capsText(S.caps) + ' was ' + was } });
  sendDownCaps();
  tick();
  emit();
}
