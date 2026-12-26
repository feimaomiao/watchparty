import { dict } from '../shared/dict.ts';
import { thrown } from '../shared/errors.ts';
import { parseJson } from '../shared/json.ts';
import type { CallJoinIn, CallMediaIn, MemberView, PageMessage } from '../shared/protocol.gen.ts';
import { flag, number, shape } from '../shared/shape.ts';
import { lsGet } from '../shared/storage.ts';
import { parseCaps } from './tiers.ts';
import type { Kind, Peer, State, Volume } from './types.ts';

export function log(...what: unknown[]): void {
  try {
    if (window.__wpCallDebug) console.debug('[call]', ...what);
  } catch {}
}

export const S: State = {
  send: null,
  id: null,
  inCall: false,
  joining: null,
  local: null,
  mic: true,
  cam: false,
  dev: { mic: lsGet('wp_dev_mic') || '', cam: lsGet('wp_dev_cam') || '', spk: lsGet('wp_dev_spk') || '' },
  devMiss: { mic: false, cam: false, spk: false },
  boostStalled: false,
  micGone: false,
  micRetryAt: 0,
  proc: {
    ns: lsGet('wp_mic_ns') !== '0',
    agc: lsGet('wp_mic_agc') !== '0',
    ec: lsGet('wp_mic_ec') !== '0'
  },
  vol: parseVol(lsGet('wp_call_vol')),
  caps: parseCaps(lsGet('wp_call_caps')),
  prio: lsGet('wp_call_prio') === 'cams' ? 'cams' : 'movie',
  refreshedAt: 0,
  pure: false,
  capH: 720,
  fullAt: null,
  capBusy: false,
  capAsks: 0,
  capAskedAt: 0,
  free: false,
  freeAt: 0,
  roomPure: { on: false, by: '', paused: false, live: false },
  photos: lsGet('wp_call_photos') === '1',
  photoReq: dict(),
  photoBusy: false,
  photoListeners: [],
  members: [],
  roster: { seq: 0, live: false },
  joinGen: 0,
  joinWait: null,
  camGen: 0,
  camWait: null,
  peers: dict(),
  myPressure: 0,
  sentPressure: -1,
  listeners: [],
  emitT: null,
  timer: null,
  room: null,
  lastRoom: null,
  rejoinChecked: false,
  closedAt: dict(),
  avWatch: dict(),
  audioBlocked: false,
  forceId: null,
  admitted: false,
  pendingRtc: [],
  dispPx: null,
  context: null,
  vi: {
    want: lsGet('wp_voiceiso') === '1',
    state: 'off',
    gen: 0,
    ac: null,
    node: null,
    src: null,
    track: null,
    err: null
  },
  duck: { timer: null, st: { loudMs: 0, holdLeftMs: 0, depth: 0 }, at: 0, sent: 0, onMs: 0, allMs: 0 }
};

function parseVol(json: string | null): Record<string, Volume> {
  const out = dict<Volume>(),
    readVolume = shape({}, { v: number, m: flag });
  for (const [user, o] of Object.entries(parseJson(json) ?? {})) {
    const vol = readVolume(o);
    if (vol) out[user] = vol;
  }
  return out;
}
export function* pairs(): Generator<Peer> {
  for (const id of Object.keys(S.peers)) {
    const peer = S.peers[id];
    if (peer) yield peer;
  }
}
export function track(kind: Kind): MediaStreamTrack | null {
  if (!S.local) return null;
  const t = kind === 'audio' ? S.local.getAudioTracks() : S.local.getVideoTracks();
  return t[0] ?? null;
}
export function cameraLines(): number {
  try {
    return track('video')?.getSettings().height || 0;
  } catch {
    return 0;
  }
}
export function sendTrack(kind: Kind): MediaStreamTrack | null {
  if (kind === 'audio' && S.vi.state === 'on' && S.vi.track) return S.vi.track;
  return track(kind);
}
export function setAudioSend(): void {
  const t = sendTrack('audio');
  for (const peer of pairs()) {
    const tr = peer.tx.audio;
    if (tr && tr.sender.track !== t)
      tr.sender.replaceTrack(t).then(null, function (e) {
        log('replaceTrack', e);
        reportError('audio', e);
      });
  }
}
export function wsSend(m: PageMessage): void {
  try {
    S.send?.(m);
  } catch (e) {
    log('send failed', e);
  }
}
export function mediaFrame(): CallMediaIn {
  return { type: 'call-media', cam: S.cam, mic: micOn(), photos: S.photos };
}
function micOn() {
  return S.mic && !S.micGone;
}
export function joinFrame(resume = false): CallJoinIn {
  const f: CallJoinIn = { type: 'call-join', id: S.id ?? undefined, cam: S.cam, mic: micOn(), photos: S.photos };
  if (resume) {
    f.resume = true;
    f.pure = S.roomPure.on;
  }
  return f;
}
export const CAN_SINK = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

export function memberOf(id: string): MemberView | null {
  return S.members.find(m => m.id === id) ?? null;
}

const reported = new Map<string, number>();
export function reportError(where: string, e: unknown): void {
  const { name, message } = thrown(e);
  const msg = where + ': ' + (name || message || String(e));
  const now = Date.now();
  if (now - (reported.get(msg) ?? -Infinity) < 60000) return;
  reported.set(msg, now);
  wsSend({
    type: 'call-event',
    data: { ev: 'error', err: name || 'Error', detail: msg.slice(0, 200) }
  });
}
