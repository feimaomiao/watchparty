// The pairs of the mesh: one connection to each person, from the first offer to its end.
import type { IceServer } from '../shared/protocol.gen.ts';
import { ctlSend, sendDownCaps } from './ctl.ts';
import { dtxDesc, isOfferer, isPolite, newCallId, preferCodec, rtcConfig, sigRoute } from './pairing.ts';
import { C, part } from './parts.ts';
import { initialAdapt, initialPeerDown } from './pressure.ts';
import { readCandidate, readCtl, readDescription } from './signal.ts';
import type { CtlMessage } from './signal.ts';
import { applyVol, boostOff, playAudio } from './sound.ts';
import { S, log, memberOf, pairs, sendTrack, track, wsSend } from './state.ts';
import { MOVIE_V } from './tiers.ts';
import type { Peer } from './types.ts';
import { emit } from './view.ts';

const RESTART_QUIET_MS = 5000; // an offerer's fresh, still-connecting pc ignores restart requests

// the server's STUN/TURN for mesh pairs (call-ok ice). Kept off S: snapshot() and callstats must
// never carry TURN credentials.
let serverIce: IceServer[] | null = null,
  serverRelay = false;

const iOffer = (id: string): boolean => S.id !== null && isOfferer(S.id, id);

// ---- signaling: the peer's own data channel once open, the chat socket before that ----
// Every signaling message carries the sending pc's generation `g`, so a message from a pc the
// receiver has already replaced (or that replaced the receiver's view) is recognized.
function sig(peer: Peer, kind: 'offer' | 'answer' | 'ice' | 'restart', data: unknown): void {
  if (sigRoute(peer.ctl.readyState, peer.pc.connectionState) === 'ctl') {
    try {
      peer.ctl.send(JSON.stringify({ t: 'sig', kind, g: peer.gen, data } satisfies CtlMessage));
      return;
    } catch {}
  }
  wsSend({ type: 'rtc', to: peer.id, kind, data: { g: peer.gen, d: data } });
}

/** A signal of somebody's: from the server's `rtc`, or their `ctl`. `kind`, `g` and `data` are as they sent them. */
export function incoming(id: string, kind: unknown, g: unknown, data: unknown): void {
  if (!S.inCall || id === S.id) return;
  // Peer signaling that arrives before the server has answered our join waits (the call's
  // members offer as soon as we're on the roster).
  if (!S.admitted) {
    if (S.pendingRtc.length < 200) S.pendingRtc.push([id, kind, g, data]);
    return;
  }
  let peer = S.peers[id];
  if (kind === 'restart') {
    // The answerer rebuilt its pc and needs a fresh offer (only offerers make them).
    if (!iOffer(id)) return;
    if (peer) {
      if (peer.remoteGen === g) return; // already talking to it
      if (!peer.everConnected && Date.now() - peer.createdAt < RESTART_QUIET_MS) return; // offer in flight
      closePeer(id, 'restart requested');
    }
    ensurePeer(id, false);
    return;
  }
  if (kind === 'offer' && peer && peer.remoteGen && peer.remoteGen !== g) {
    closePeer(id, 'remote replaced');
    peer = undefined;
  }
  peer ??= ensurePeer(id, false);
  if (kind === 'offer') peer.remoteGen = g;
  else if (kind === 'answer') {
    if (!peer.remoteGen) peer.remoteGen = g;
    else if (peer.remoteGen !== g) return;
  } else if (kind === 'ice' && peer.remoteGen && peer.remoteGen !== g) return;
  handleSig(peer, kind, data);
}

function handleSig(peer: Peer, kind: unknown, data: unknown): void {
  const pc = peer.pc;
  if (kind === 'ice') {
    const candidate = readCandidate(data);
    if (!candidate) return;
    pc.addIceCandidate(candidate).then(null, function (e) {
      if (!peer.ignoreOffer) log('ice', e);
    });
    return;
  }
  if (kind !== 'offer' && kind !== 'answer') return;
  const collision = kind === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
  peer.ignoreOffer = !peer.polite && collision;
  if (peer.ignoreOffer) return;
  const theirs = readDescription(data);
  if (!theirs) {
    log('sdp', 'no description');
    return;
  }
  pc.setRemoteDescription(theirs)
    .then(function () {
      if (kind !== 'offer') {
        peer.negotiated = true;
        return;
      }
      attachLocal(peer); // answerer: send on the offered transceivers
      return pc.setLocalDescription().then(function () {
        peer.negotiated = true;
        sig(peer, 'answer', ours(pc));
      });
    })
    .then(null, function (e) {
      log('sdp', e);
    });
}

/** The description just set here, as it is sent. */
function ours(pc: RTCPeerConnection): RTCSessionDescriptionInit {
  if (!pc.localDescription) throw new Error('no local description');
  return dtxDesc(pc.localDescription.toJSON());
}

// Put our tracks on the (audio, video) transceivers. Offerer: at creation. Answerer: once the
// offer created them. The video transceiver exists even with the camera off, so a camera
// toggle is replaceTrack — never a renegotiation.
// Both senders go in ONE stream (S.local, the same object all call long), before the answer is
// made: a browser lip-syncs a person's audio and video only when they share a stream. The
// answerer's used to go out in none ("a=msid:-"), so whoever joined first got the later
// joiner's voice and picture drifting apart until a reload (2026-10-12).
function attachLocal(peer: Peer): void {
  for (const tr of peer.pc.getTransceivers()) {
    const kind = tr.receiver?.track?.kind;
    if ((kind !== 'audio' && kind !== 'video') || tr.stopped) continue;
    if (tr.direction !== 'sendrecv') {
      try {
        tr.direction = 'sendrecv';
      } catch {}
    }
    peer.tx[kind] ??= tr;
    if (kind === 'video') preferVp9(tr); // before the answer is made (it picks the codec)
    if (!peer.grouped[kind] && S.local && typeof tr.sender.setStreams === 'function') {
      try {
        tr.sender.setStreams(S.local);
        peer.grouped[kind] = true;
      } catch (e) {
        log('setStreams', e);
      }
    }
    const t = sendTrack(kind);
    if (tr.sender.track !== t)
      tr.sender.replaceTrack(t).then(null, function (e) {
        log('replaceTrack', e);
      });
  }
}

// preferCodec on a video transceiver, where the browser can (both ends do it: the offer lists
// codecs in the offerer's order, the answer picks in the answerer's).
function preferVp9(tr: RTCRtpTransceiver): void {
  try {
    if (!tr.setCodecPreferences || !window.RTCRtpReceiver || !RTCRtpReceiver.getCapabilities) return;
    const list = preferCodec(RTCRtpReceiver.getCapabilities('video')?.codecs, 'video/VP9');
    if (list) tr.setCodecPreferences(list);
  } catch (e) {
    log('codec', e);
  }
}

// announce: a non-offerer that builds its pc on its own (roster, reconcile) asks the offerer
// for a fresh offer; one built because an offer just arrived doesn't.
export function ensurePeer(id: string, announce: boolean): Peer {
  const there = S.peers[id];
  if (there) return there;
  const pc = new RTCPeerConnection(rtcConfig(serverIce, serverRelay));
  const remote = new MediaStream();
  // negotiated, fixed id: both sides have it with no glare and no extra round trip
  const ctl = pc.createDataChannel('ctl', { negotiated: true, id: 0 });
  // call photos' bytes, peer to peer (a 4K still is MBs: over the chat socket it queued every
  // chat line and signaling frame behind it). Its own channel so ctl is never stuck behind one.
  // A negotiated channel opens whatever the other side runs, so it's used only when the request
  // says the requester has it (takePhoto's p2p); an older peer never gets a byte on it.
  const photoCh = pc.createDataChannel('photo', { negotiated: true, id: 1 });
  photoCh.binaryType = 'arraybuffer';
  const peer: Peer = {
    id,
    pc,
    ctl,
    photoCh,
    polite: S.id !== null && isPolite(S.id, id),
    makingOffer: false,
    negotiated: false,
    ignoreOffer: false,
    remote,
    tx: {},
    grouped: {},
    audioEl: null,
    peerDown: initialPeerDown(),
    peerP: 0,
    adapt: initialAdapt(),
    avFrames: null,
    avAPkts: null,
    flow: null, // flowStep
    avLast: null,
    applied: { v: -1, a: -1 },
    badSince: null,
    inTier: null,
    level: 0,
    displayV: MOVIE_V, // (until the overlay reports how big their picture is: setDisplayHeights)
    sentDown: null,
    gen: newCallId(),
    remoteGen: null,
    createdAt: Date.now(),
    everConnected: false
  };
  S.peers[id] = peer;
  noteMember(peer);
  photoCh.onmessage = function (e) {
    const d: unknown = e.data;
    part('photos').then(
      function () {
        C.onPhotoData?.(peer, d);
      },
      function () {}
    );
  };
  ctl.onopen = function () {
    peer.sentDown = null;
    sendDownCaps(peer);
    ctlSend(peer, { t: 'pressure', p: S.myPressure });
    emit();
  };
  ctl.onmessage = function (e) {
    onCtl(peer, e.data);
  };
  ctl.onclose = function () {
    if (S.peers[id] === peer) closePeer(id, 'ctl closed');
  };
  pc.onicecandidate = function (e) {
    if (e.candidate) sig(peer, 'ice', e.candidate.toJSON());
  };
  pc.onnegotiationneeded = function () {
    // The answerer never starts the FIRST negotiation: its negotiated ctl channel alone
    // fires this event, and two first offers would just be glare to unwind.
    if (!peer.negotiated && !iOffer(id)) return;
    peer.makingOffer = true;
    void pc
      .setLocalDescription()
      .then(function () {
        sig(peer, 'offer', ours(pc));
      })
      .then(null, function (e) {
        log('offer', e);
      })
      .then(function () {
        peer.makingOffer = false;
      });
  };
  pc.ontrack = function (e) {
    if (!peer.remote.getTracks().includes(e.track)) peer.remote.addTrack(e.track);
    e.track.onunmute = emit;
    e.track.onmute = emit;
    if (e.track.kind === 'audio') playAudio(peer);
    emit();
  };
  pc.onconnectionstatechange = function () {
    const st = pc.connectionState;
    if (st === 'connected') {
      peer.badSince = null;
      peer.everConnected = true;
    } else if (st === 'disconnected' || st === 'failed') {
      if (peer.badSince === null) peer.badSince = Date.now();
      if (st === 'failed' && iOffer(id)) {
        try {
          pc.restartIce();
        } catch {}
      }
    }
    emit();
  };
  if (iOffer(id)) {
    // offerer: fixed transceiver order (audio, video) so both ends agree without inspection
    peer.tx.audio = pc.addTransceiver(sendTrack('audio') || 'audio', {
      direction: 'sendrecv',
      streams: S.local ? [S.local] : []
    });
    peer.tx.video = pc.addTransceiver(track('video') || 'video', {
      direction: 'sendrecv',
      streams: S.local ? [S.local] : []
    });
    preferVp9(peer.tx.video);
    if (S.local) peer.grouped = { audio: true, video: true };
  } else if (announce) {
    sig(peer, 'restart', null);
  }
  emit();
  return peer;
}

/** What the roster says of them. Somebody who isn't on it (a server that has just started) is as they last were. */
export function noteMember(peer: Peer): void {
  const m = memberOf(peer.id);
  if (!m) return;
  peer.user = m.user;
  peer.nick = m.nick;
  peer.remoteCam = !!m.cam;
  peer.remoteMic = !!m.mic;
  peer.grace = !!m.grace;
  peer.photos = m.photos === true;
  applyVol(peer); // (the name, by which their volume is kept, may be new)
}

export function closePeer(id: string, why: string): void {
  const peer = S.peers[id];
  if (!peer) return;
  log('close peer', id, why);
  delete S.peers[id];
  S.closedAt[id] = Date.now();
  try {
    peer.ctl.onclose = null;
    peer.ctl.close();
  } catch {}
  try {
    peer.photoCh.close();
  } catch {}
  try {
    peer.pc.close();
  } catch {}
  boostOff(peer);
  if (peer.audioEl) {
    try {
      peer.audioEl.srcObject = null;
      peer.audioEl.remove();
    } catch {}
  }
  emit();
}

function onCtl(peer: Peer, raw: unknown): void {
  const m = readCtl(raw);
  if (m?.t === 'sig') incoming(peer.id, m.kind, m.g, m.data);
  else if (m?.t === 'caps') peer.peerDown = m.down;
  else if (m?.t === 'pressure') peer.peerP = m.p;
  else if (m?.t === 'bye') closePeer(peer.id, 'bye');
}

// New credentials (a later call-ok: a rejoin, a reconnect): the pairs already up take them for
// their next ICE restart, the relay-only switch too. A browser that refuses the change keeps the ones it has.
export function noteIce(ice: IceServer[] | null, relay: boolean): void {
  serverIce = ice;
  serverRelay = relay;
  for (const peer of pairs()) {
    try {
      peer.pc.setConfiguration(rtcConfig(serverIce, serverRelay));
    } catch {}
  }
}
