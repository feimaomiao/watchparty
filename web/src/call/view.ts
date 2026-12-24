// The call as the overlay sees it: a snapshot for every change.
import type { MemberView } from '../shared/protocol.gen.ts';
import { dict } from '../shared/dict.ts';
import { C } from './parts.ts';
import { photosAllOn } from './picture.ts';
import { CAN_SINK, VOL_DEFAULT, applyVol } from './sound.ts';
import { S, log, memberOf, pairs, reportError } from './state.ts';
import type { Caps, Tier } from './tiers.ts';
import type { Peer, State } from './types.ts';

export const GRACE_MS = 15000; // ICE failed/disconnected this long -> the peer is gone
const EMIT_COALESCE_MS = 40; // the peers' getStats answers of one tick land within this

/** One person, for their tile. */
export interface PeerView {
  stream: MediaStream;
  state: RTCPeerConnectionState;
  name: string;
  user: string;
  hasVideo: boolean;
  flowing: boolean;
  remoteCam: boolean;
  remoteMic: boolean;
  grace: boolean;
  soundFallback: string | null;
  tier: Tier;
  inTier: Peer['inTier'];
  // what's wrong with the link, ms (overlay linkNote): since ICE lost it, the picture last moved,
  // anything was last heard, the picture began to crawl; null: not so
  badMs: number | null;
  stillMs: number | null;
  quietMs: number | null;
  slowMs: number | null;
  retryMs: number;
  held: boolean;
  level: number;
  vol: number;
  localMute: boolean;
  photos: boolean;
  shooting: boolean;
}
export interface Snapshot {
  inCall: boolean;
  id: string | null;
  members: MemberView[];
  roster: State['roster'];
  audioBlocked: boolean;
  local: Pick<State, 'mic' | 'micGone' | 'cam' | 'dev' | 'devMiss' | 'proc'> & {
    stream: MediaStream | null;
    camPending: boolean;
    voiceIso: Pick<State['vi'], 'want' | 'state' | 'err'>;
    canSink: boolean;
  };
  caps: Caps;
  prio: State['prio'];
  pressure: number;
  peers: Record<string, PeerView>;
  pure: boolean;
  free: boolean;
  capH: number;
  roomPure: State['roomPure'];
  /** off: the OTHER people who haven't turned photos on (I can see my own setting) */
  photos: { mine: boolean; allOn: boolean; off: string[] };
}
export function snapshot(): Snapshot {
  const peers = dict<PeerView>(),
    now = Date.now();
  for (const p of pairs()) {
    const id = p.id,
      m = memberOf(id);
    if (m) {
      p.user = m.user;
      p.nick = m.nick;
      p.remoteCam = !!m.cam;
      p.remoteMic = !!m.mic;
      p.grace = !!m.grace;
      p.photos = m.photos === true;
    }
    if (p.audioEl) applyVol(p); // the name (the volume's key) may be new
    const vt = p.remote.getVideoTracks()[0],
      vol = S.vol[p.user ?? ''];
    peers[id] = {
      stream: p.remote,
      state: p.pc.connectionState,
      name: p.nick || p.user || '',
      user: p.user || '',
      hasVideo: !!p.remoteCam && !!vt && !vt.muted,
      flowing: !!vt && !vt.muted && vt.readyState === 'live',
      remoteCam: !!p.remoteCam,
      remoteMic: p.remoteMic !== false,
      grace: !!p.grace,
      soundFallback: p.boostFail || null,
      tier: { ...p.applied },
      inTier: p.inTier,
      badMs: p.badSince === null ? null : now - p.badSince,
      stillMs: p.flow?.seen ? now - p.flow.moveAt : null,
      quietMs: p.flow ? now - p.flow.heardAt : null,
      slowMs: p.flow?.slowAt ? now - p.flow.slowAt : null,
      retryMs: GRACE_MS,
      held: pausedFor(p),
      level: p.level || 0,
      vol: vol?.v ?? VOL_DEFAULT,
      localMute: !!vol?.m,
      photos: !!p.photos,
      shooting: C.photoPending?.(id) ?? false
    };
  }
  const off = S.members.filter(m => m.photos !== true && m.id !== S.id).map(m => m.nick || m.user || 'guest');
  return {
    inCall: S.inCall,
    id: S.id,
    members: S.members.slice(),
    roster: { ...S.roster },
    audioBlocked: S.audioBlocked,
    local: {
      stream: S.local,
      mic: S.mic,
      micGone: S.micGone,
      cam: S.cam,
      camPending: !!S.camWait,
      voiceIso: { want: S.vi.want, state: S.vi.state, err: S.vi.err },
      dev: { ...S.dev },
      devMiss: { ...S.devMiss },
      proc: { ...S.proc },
      canSink: CAN_SINK
    },
    caps: { up: { ...S.caps.up }, down: { ...S.caps.down } },
    prio: S.prio,
    pressure: S.myPressure,
    peers,
    pure: S.pure,
    free: S.free,
    capH: S.capH,
    roomPure: { ...S.roomPure },
    photos: { mine: S.photos, allOn: photosAllOn(S.members), off }
  };
}
// Stats move the speaking levels of every peer once a second, each in its own getStats answer:
// one render for all of them (the overlay's renderCall is a whole-UI pass), not one per peer.
export function emitSoon(): void {
  if (S.emitT) return;
  S.emitT = setTimeout(function () {
    S.emitT = null;
    emit();
  }, EMIT_COALESCE_MS);
}
export function emit(): void {
  if (S.emitT) {
    clearTimeout(S.emitT);
    S.emitT = null;
  }
  const snap = snapshot();
  for (const heard of S.listeners) {
    try {
      heard(snap);
    } catch (e) {
      log('listener', e);
      reportError('ui', e);
    }
  }
}
// Their camera is held back on purpose: this screen asks for none, or a struggling movie here or there
export function pausedFor(peer: Peer): boolean {
  return peer.adapt?.v === 0 || !!peer.sentDown?.startsWith('0/');
}
