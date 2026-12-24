// Into the call and out of it, and what the server says of it (onFrame).
import { dict } from '../shared/dict.ts';
import { parseJson } from '../shared/json.ts';
import { isServerMessage, neverHeard } from '../shared/message.ts';
import type { CallView, MemberView } from '../shared/protocol.gen.ts';
import { lsSet } from '../shared/storage.ts';
import type { ProbeOffer } from './app.ts';
import { getMedia, watchEnded } from './devices.ts';
import { tick, unpaired } from './links.ts';
import { newCallId, readMark, rejoinPlan } from './pairing.ts';
import type { RejoinMark } from './pairing.ts';
import { closePeer, ctlSend, ensurePeer, incoming, noteIce } from './pairs.ts';
import { C, part } from './parts.ts';
import { readRtc } from './signal.ts';
import { VOL_DEFAULT, boostContext, restBoost, wakeBoost } from './sound.ts';
import { S, joinFrame, log, mediaFrame, pairs, wsSend } from './state.ts';
import { emit } from './view.ts';
import { startVoiceIso, stopVoiceIso, viContext, viOnGesture } from './voice-iso.ts';

const TICK_MS = 1000;
// the rejoin mark is per TAB (sessionStorage): a reload keeps it, another tab never sees it
const REJOIN_KEY = 'wp_call_rejoin';
export function rejoinMark(v: RejoinMark | null): void {
  try {
    if (v) sessionStorage.setItem(REJOIN_KEY, JSON.stringify(v));
    else sessionStorage.removeItem(REJOIN_KEY);
  } catch {}
}
// One shot, once the room is known: the plan (and the mark is spent either way).
export function takeRejoin(): { cam: boolean } | null {
  if (S.rejoinChecked || !S.lastRoom) return null;
  S.rejoinChecked = true;
  let mark: RejoinMark | null = null;
  try {
    mark = readMark(parseJson(sessionStorage.getItem(REJOIN_KEY))) ?? null;
  } catch {}
  rejoinMark(null);
  return S.inCall ? null : rejoinPlan(mark, S.lastRoom, Date.now());
}
// ---- roster ----
export function setPhotos(on: boolean): void {
  S.photos = on;
  lsSet('wp_call_photos', S.photos ? '1' : '0');
  if (S.inCall) wsSend(mediaFrame());
  emit();
}

// from: 'state' (call-state: a change as it happened) or 'joined' (the roster found on a
// (re)connect); none = the same roster gone over again
function onRoster(members: MemberView[] | undefined, from?: 'state' | 'joined'): void {
  S.members = members || [];
  if (from) S.roster = { seq: S.roster.seq + 1, live: from === 'state' };
  if (!S.inCall || !S.admitted) {
    emit();
    return;
  }
  for (const m of S.members) if (unpaired(m)) ensurePeer(m.id, true);
  // Absence from the roster is NOT a reason to close: after a server restart the roster is
  // rebuilt one rejoin at a time. A peer that really left says bye / closes its channel.
  emit();
}

function stopLocal(): void {
  if (S.local) {
    S.local.getTracks().forEach(function (t) {
      try {
        t.stop();
      } catch {}
    });
  }
  S.local = null;
}

// ---- public API ----
export function onFrame(f: unknown): void {
  if (!isServerMessage(f)) return;
  switch (f.type) {
    case 'joined':
      if (typeof f.room === 'string') S.lastRoom = f.room;
      if (S.inCall && S.room === null) S.room = S.lastRoom; // call started before any joined
      // A new chat socket (reconnect or server restart). Reset the server-derived view, keep
      // the call: same id, peer connections, tracks, caps.
      S.members = [];
      // (a member keeps its pure mode here: a restarted server knows none, and the resume below brings it back)
      if (f.call && (!S.inCall || f.call.pure)) notePure(f.call, false);
      if (f.call) onRoster(f.call.members, 'joined');
      // resume: back into the roster with the same id (and the call's pure mode, see joinFrame)
      if (S.inCall) wsSend(joinFrame(true));
      emit();
      return;
    case 'call-state':
      notePure(f, true);
      onRoster(f.members, 'state');
      return;
    case 'call-ok': {
      noteIce(Array.isArray(f.ice) ? f.ice : null, f.relay === true); // (none now = none: a relay taken away)
      const asked = S.joining;
      S.joining = null;
      asked?.resolve();
      S.admitted = true;
      for (const id of f.peers ?? []) ensurePeer(id, true);
      onRoster(S.members);
      const waiting = S.pendingRtc;
      S.pendingRtc = [];
      for (const signal of waiting) incoming(...signal);
      if (f.probe) relayProbe(f.probe);
      emit();
      return;
    }
    case 'call-error': {
      const asked = S.joining;
      if (asked) {
        S.joining = null;
        teardown(false);
        asked.reject(new Error(f.reason || 'error'));
      }
      emit();
      return;
    }
    case 'rtc': {
      if (!S.inCall || typeof f.from !== 'string') return;
      const { g, d } = readRtc(f.data);
      incoming(f.from, f.kind, g, d);
      return;
    }
    case 'call-photo-req':
    case 'call-photo-part':
    case 'call-photo-end':
    case 'call-photo-no':
      if (!S.inCall) return;
      part('photos').then(
        function () {
          C.onPhotoFrame?.(f);
        },
        function () {}
      );
      return;
    // the overlay's and the room's
    case 'error':
    case 'msg':
    case 'react':
    case 'profile':
    case 'present':
    case 'typing':
    case 'emotes':
    case 'sticker':
    case 'unsticker':
    case 'sticker-no':
    case 'gifs':
    case 'my-gifs':
    case 'gif-gone':
    case 'gif-search':
    case 'suboffset':
    case 'subfile':
    case 'clock':
    case 'room-meta':
    case 'room-deleted':
    case 'shows':
    case 'copy-pref':
    case 'copy-states':
    case 'timeline':
    case 'tl-waiting':
      return;
    default:
      neverHeard(f);
  }
}
// pure call is the whole call's mode (10-10): kept by the server, in every call-state
// live: from a call-state (a switch just happened), not a joined (the state as found)
function notePure(v: CallView, live: boolean): void {
  S.roomPure = { on: !!v.pure, by: v.pureBy || '', paused: !!v.purePaused, live };
}
// Switch it for everyone in the call; paused = this page just paused the group's playback.
export function setRoomPure(on: boolean, paused: boolean): void {
  if (!S.inCall) return;
  wsSend({ type: 'call-pure', on, paused });
}

export function join(opts?: { cam?: boolean }): Promise<void> {
  if (S.inCall) return Promise.resolve();
  if (S.joinWait) return S.joinWait; // clicked again while the browser asks: the same join
  const wantCam = !!opts?.cam;
  rejoinMark(null);
  // inside the click (see startVoiceIso). With no user activation (the automatic rejoin after a
  // reload) a context would stay suspended and fail, so voice isolation waits for the first click.
  const gesture = !navigator.userActivation || navigator.userActivation.isActive;
  const viAc = S.vi.want && gesture ? viContext() : null;
  if (gesture && VOL_DEFAULT > 1) boostContext(); // the boosted voices need a running context: made in the click
  // the one a leave suspended (teardown), woken again; with no click (an automatic rejoin) only once
  // the page has had one, else the first click does it (boostOnClick)
  const woke = gesture || navigator.userActivation.hasBeenActive;
  if (woke) wakeBoost();
  const gen = ++S.joinGen;
  const w: Promise<void> = getMedia(true, wantCam)
    .then(null, function (e: unknown) {
      if (viAc) viAc.close().then(null, function () {});
      throw e;
    })
    .then(function (stream) {
      if (gen !== S.joinGen) {
        // left (or changed group) while the browser asked
        stream.getTracks().forEach(function (t) {
          t.stop();
        });
        if (viAc) viAc.close().then(null, function () {});
        const gone = new Error('join cancelled');
        gone.name = 'JoinCancelled';
        throw gone;
      }
      S.local = stream;
      S.cam = wantCam;
      S.mic = true;
      stream.getAudioTracks().forEach(function (t) {
        watchEnded(t, 'mic');
      });
      stream.getVideoTracks().forEach(function (t) {
        watchEnded(t, 'cam');
      });
      S.id = S.forceId || newCallId();
      S.forceId = null;
      S.inCall = true;
      S.sentPressure = -1;
      S.room = S.lastRoom;
      S.closedAt = dict();
      S.avWatch = dict();
      S.admitted = false;
      S.duck.onMs = S.duck.allMs = 0;
      S.pendingRtc = [];
      if (viAc)
        startVoiceIso(viAc); // raw mic goes out until it's running
      else if (S.vi.want) viOnGesture();
      if (!S.timer) S.timer = setInterval(tick, TICK_MS);
      const p = new Promise<void>(function (resolve, reject) {
        S.joining = { resolve, reject };
      });
      wsSend(joinFrame());
      onRoster(S.members);
      return p;
    });
  S.joinWait = w;
  const settled = function () {
    if (S.joinWait === w) S.joinWait = null;
  };
  w.then(settled, settled);
  return w;
}

// The relay probe (call-relayprobe.js): while /admin has it on, call-ok offers it, and my page
// also times voice-sized packets through the server and back; the numbers ride my stats rows.
function relayProbe(offer: ProbeOffer): void {
  part('relayprobe').then(
    function () {
      if (S.inCall) C.relayStart?.(offer);
    },
    function (e) {
      log('relay probe', e);
    }
  );
}
function teardown(tellServer: boolean): void {
  C.relayStop?.();
  S.joinGen++;
  S.camGen++;
  S.joinWait = null;
  S.camWait = null; // a pending join / camera won't land
  for (const peer of pairs()) {
    ctlSend(peer, { t: 'bye' });
    closePeer(peer.id, 'leave');
  }
  stopVoiceIso(true);
  S.vi.gen++;
  S.vi.state = 'off';
  stopLocal();
  // out of the call nothing plays through the boost context: stop its audio thread (join resumes it)
  restBoost();
  if (tellServer && S.inCall) wsSend({ type: 'call-leave' });
  S.inCall = false;
  S.id = null;
  S.cam = false;
  S.room = null;
  S.audioBlocked = false;
  S.admitted = false;
  S.pendingRtc = [];
  S.dispPx = null;
  S.fullAt = null;
  S.micGone = false;
  for (const rid of Object.keys(S.photoReq)) C.endPhotoReq?.(rid, null, 'left');
  if (S.timer) {
    clearInterval(S.timer);
    S.timer = null;
  }
}
// why: what asked (the overlay passes the trigger) -- reported so a leave nobody meant can be traced
export function leave(why?: string): void {
  if (S.inCall) wsSend({ type: 'call-event', data: { ev: 'leave', detail: why || 'api' } });
  if (why !== 'pagehide') rejoinMark(null);
  teardown(true);
  emit();
}
