// What the call keeps, and the few functions every part of it uses. call.ts alone loads this: call-photos.js gets S and
// the functions from window.__wpCallApp, or it would have a state of its own.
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
  // chosen devices (deviceId, '' = system default) and whether the chosen one was missing
  dev: { mic: lsGet('wp_dev_mic') || '', cam: lsGet('wp_dev_cam') || '', spk: lsGet('wp_dev_spk') || '' },
  devMiss: { mic: false, cam: false, spk: false },
  boostStalled: false, // a boost context's clock stopped (boostCheck): the next click makes a new one
  micGone: false,
  micRetryAt: 0, // the mic stopped and none came back: tick keeps trying
  // the browser's own mic processing (echo cancellation off: for headphones)
  proc: {
    ns: lsGet('wp_mic_ns') !== '0',
    agc: lsGet('wp_mic_agc') !== '0',
    ec: lsGet('wp_mic_ec') !== '0'
  },
  // per-person playback on THIS side only, by user name: { user: { v: 0..1, m: muted } }
  vol: parseVol(lsGet('wp_call_vol')),
  caps: parseCaps(lsGet('wp_call_caps')),
  // what wins on THIS viewer's link when the movie's buffer drains: 'movie' (the call sheds)
  // or 'cams' (the call never sheds for the movie; the movie's own quality still adapts)
  prio: lsGet('wp_call_prio') === 'cams' ? 'cams' : 'movie',
  refreshedAt: 0,
  // pure call (the overlay owns the setting and says so: setPure): this viewer's receive
  // ceiling goes from 720p to 1080p. capH = the camera's capture height (captureTarget).
  pure: false,
  capH: 720,
  fullAt: null,
  capBusy: false,
  capAsks: 0, // how often the camera was asked for capH, and when last (captureShort)
  capAskedAt: 0,
  // the link is free (linkFree, held FREE_HOLD_MS): the same 1080p ceiling as pure call
  free: false,
  freeAt: 0,
  // the CALL's pure mode (server-owned: anyone in the call switches it for everyone), who
  // switched it last and whether that paused the movie -- from call-state / joined
  roomPure: { on: false, by: '', paused: false, live: false },
  // call photos: my setting (off by default; everyone in the call must have it on), photos I
  // asked for (by request id), whether my camera is busy taking one
  photos: lsGet('wp_call_photos') === '1',
  photoReq: dict(),
  photoBusy: false,
  photoListeners: [],
  members: [],
  // how the roster last came (the overlay's join / leave pop-ups): seq counts the server's rosters,
  // live = a change as it happened (call-state), not the state found on (re)connect (joined)
  roster: { seq: 0, live: false },
  // a getUserMedia still being asked (join / camera on): the gen it must still match when the
  // browser answers -- a leave or camera-off meanwhile bumps it (review 2026-10-10 #6)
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
  // the server has answered this join (call-ok): pairs may be made. false while joining
  admitted: false,
  pendingRtc: [],
  dispPx: null, // what the overlay last reported (setDisplayHeights)
  context: null,
  // voice isolation (RNNoise): want = the setting; state off|starting|on|failed; while on,
  // `track` (processed) is what peers get and the raw mic stays for mute/meter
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
  // the movie's duck (duckBeat): st = duckStep's, sent = the depth the page has, onMs/allMs = time
  // ducked of the time polled, this call
  duck: { timer: null, st: { armMs: 0, holdMs: 0, depth: 0 }, at: 0, sent: 0, onMs: 0, allMs: 0 }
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
/** Everyone's pair, one after another; one that is closed on the way is left out. */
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
/** How many lines my camera really gives: 0 without one, or when it doesn't say. */
export function cameraLines(): number {
  try {
    return track('video')?.getSettings().height || 0;
  } catch {
    return 0;
  }
}
// What peers receive: the voice-isolated mic while it's running, else the raw one. The ONE
// place that decides — attachLocal (new pairs) and voice-isolation changes (live pairs) both
// go through it.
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
// What the server keeps about me in the roster: camera, mic, and whether I allow call photos.
export function mediaFrame(): CallMediaIn {
  return { type: 'call-media', cam: S.cam, mic: micOn(), photos: S.photos };
}
function micOn() {
  return S.mic && !S.micGone;
}
export function joinFrame(resume = false): CallJoinIn {
  const f: CallJoinIn = { type: 'call-join', id: S.id ?? undefined, cam: S.cam, mic: micOn(), photos: S.photos };
  // a resume also says whether the call was in pure mode: after a server restart the first one
  // back restores it
  if (resume) {
    f.resume = true;
    f.pure = S.roomPure.on;
  }
  return f;
}
/** Whether this browser can play on a chosen speaker. */
export const CAN_SINK = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

export function memberOf(id: string): MemberView | null {
  return S.members.find(m => m.id === id) ?? null;
}

// Errors the call code would otherwise swallow, as call-events (at most one per message a
// minute; the server rate-limits too).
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
