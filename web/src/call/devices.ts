// The microphone and the camera: opened, chosen, gone and back.
import { thrown } from '../shared/errors.ts';
import { lsSet } from '../shared/storage.ts';
import { noMedia } from './errors.ts';
import { applySink } from './sound.ts';
import { S, log, mediaFrame, pairs, reportError, setAudioSend, track, wsSend } from './state.ts';
import type { DeviceKind } from './types.ts';
import { emit } from './view.ts';
import { rebindVoiceIso } from './voice-iso.ts';

const CAM = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
const CAM_FULL = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
export const MIC_RETRY_MS = 5000; // how often a mic that's gone is asked for again
// ---- devices ----
export function audioConstraints(exact: boolean): MediaTrackConstraints {
  const a: MediaTrackConstraints = {
    echoCancellation: S.proc.ec,
    noiseSuppression: S.proc.ns,
    autoGainControl: S.proc.agc
  };
  if (exact && S.dev.mic) a.deviceId = { exact: S.dev.mic };
  return a;
}
export function sizeConstraints(h: number): MediaTrackConstraints {
  const c = h >= 1080 ? CAM_FULL : CAM;
  return { width: c.width, height: c.height, frameRate: c.frameRate };
}
// Every link's video encoding again: its scale-down depends on the camera's current height.
export function reapplyVideo(): void {
  for (const peer of pairs()) peer.applied.v = -1;
}
function videoConstraints(exact: boolean): MediaTrackConstraints {
  const v = sizeConstraints(S.capH);
  if (exact && S.dev.cam) v.deviceId = { exact: S.dev.cam };
  return v;
}
const GONE: ReadonlySet<string> = new Set(['OverconstrainedError', 'NotFoundError']);
const canAsk = (what: 'getUserMedia' | 'enumerateDevices'): boolean => !!navigator.mediaDevices?.[what];
// getUserMedia with the chosen devices; a chosen device that isn't there (unplugged, or a
// stale id) falls back to the system default. The choice is KEPT (plugging it back in and
// picking again works); devMiss says what happened.
export function getMedia(audio: boolean, video: boolean): Promise<MediaStream> {
  // An http:// page (not localhost) is an insecure context: no navigator.mediaDevices at all.
  // Calling through it threw out of join() before any promise, so the Join button did nothing
  // and reported nothing on a plain-http address.
  if (!canAsk('getUserMedia')) {
    return Promise.reject(noMedia(window.isSecureContext !== false));
  }
  const want = { audio: audio ? audioConstraints(true) : false, video: video ? videoConstraints(true) : false };
  return navigator.mediaDevices.getUserMedia(want).then(
    function (st) {
      if (audio) S.devMiss.mic = false;
      if (video) S.devMiss.cam = false;
      return st;
    },
    function (e: unknown) {
      const picked = (audio && S.dev.mic) || (video && S.dev.cam);
      if (!picked || !GONE.has(thrown(e).name)) throw e;
      return navigator.mediaDevices
        .getUserMedia({
          audio: audio ? audioConstraints(false) : false,
          video: video ? videoConstraints(false) : false
        })
        .then(function (st) {
          if (audio && S.dev.mic) S.devMiss.mic = true;
          if (video && S.dev.cam) S.devMiss.cam = true;
          wsSend({
            type: 'call-event',
            data: { ev: 'device-lost', detail: 'chosen ' + (audio ? 'mic' : 'camera') + ' not found, using default' }
          });
          return st;
        });
    }
  );
}
// A live device that goes away (unplugged) ends its track: pick up the default instead.
export function watchEnded(t: MediaStreamTrack, kind: 'mic' | 'cam'): void {
  t.addEventListener('ended', function () {
    if (!S.inCall || track(kind === 'mic' ? 'audio' : 'video') !== t) return;
    S.devMiss[kind] = true;
    wsSend({ type: 'call-event', data: { ev: 'device-lost', detail: kind + ' ended' } });
    if (kind === 'mic') reacquireMic().then(null, function () {});
    else
      reacquireCam().then(null, function () {
        void setCam(false);
      });
  });
}
// Swap the raw mic for a fresh one (device or processing change): S.local keeps ONE audio
// track; voice isolation keeps its context and processed track and only moves its source.
// breakFirst: close the old mic BEFORE opening the new one. Needed for a processing change on
// the same device: while the old capture is open Chrome hands the new track that capture's
// processing (echo cancellation stayed off; checked 2026-09-28). Costs a moment of silence;
// a device switch keeps make-before-break.
// No new mic and the old one is stopped: nothing is going out. The roster says so, and tick tries again.
function micDown(): void {
  if (S.micGone || !S.inCall || track('audio')?.readyState === 'live') return;
  S.micGone = true;
  S.micRetryAt = Date.now() + MIC_RETRY_MS;
  wsSend(mediaFrame());
}
export function reacquireMic(breakFirst = false): Promise<void> {
  if (!S.inCall || !S.local) return Promise.resolve();
  if (breakFirst) track('audio')?.stop();
  return getMedia(true, false).then(
    function (st) {
      const nt = st.getAudioTracks()[0];
      if (!nt) throw new Error('no audio track');
      if (!S.inCall || !S.local) {
        nt.stop();
        return;
      }
      const old = track('audio');
      if (old) {
        S.local.removeTrack(old);
        old.stop();
      }
      S.local.addTrack(nt);
      nt.enabled = S.mic;
      watchEnded(nt, 'mic');
      if (S.vi.node && S.vi.ac) rebindVoiceIso();
      else setAudioSend();
      if (S.micGone) {
        S.micGone = false;
        wsSend(mediaFrame());
      }
      emit();
    },
    function (e: unknown) {
      reportError('mic', e);
      micDown();
      emit();
      throw e;
    }
  );
}
function reacquireCam(): Promise<void> {
  if (!S.inCall || !S.cam) return Promise.resolve();
  return getMedia(false, true).then(function (st) {
    const nt = st.getVideoTracks()[0];
    if (!nt) throw new Error('no video track');
    if (!S.inCall || !S.cam || !S.local) {
      nt.stop();
      return;
    }
    const old = track('video');
    if (old) {
      S.local.removeTrack(old);
      old.stop();
    }
    S.local.addTrack(nt);
    watchEnded(nt, 'cam');
    setVideoTrack(nt);
    reapplyVideo();
    emit();
  });
}
export function setDevice(kind: DeviceKind, id: string): Promise<void> {
  if (!(kind in S.dev)) return Promise.resolve();
  S.dev[kind] = id || '';
  S.devMiss[kind] = false;
  lsSet('wp_dev_' + kind, S.dev[kind]);
  wsSend({ type: 'call-event', data: { ev: 'device-switch', detail: kind } });
  if (kind === 'spk') {
    for (const peer of pairs()) applySink(peer);
    emit();
    return Promise.resolve();
  }
  emit();
  return kind === 'mic' ? reacquireMic() : reacquireCam();
}
export function setMicProcessing(p: Partial<typeof S.proc>): Promise<void> {
  for (const k of ['ns', 'ec', 'agc'] as const) {
    const on = p[k];
    if (on === undefined) continue;
    S.proc[k] = on;
    lsSet('wp_mic_' + k, on ? '1' : '0');
  }
  // Chrome accepts applyConstraints for these and changes nothing (checked 2026-09-28):
  // they only take effect on a freshly opened mic.
  if (S.inCall) return reacquireMic(true).then(null, function () {});
  emit();
  return Promise.resolve();
}
/** What there is to choose from. A browser that hasn't been asked for a camera or a mic yet gives no labels. */
export type DeviceList = Record<DeviceKind, { id: string; label: string }[]> & { labeled: boolean };
export function listDevices(): Promise<DeviceList> {
  const out: DeviceList = { mic: [], cam: [], spk: [], labeled: false };
  if (!canAsk('enumerateDevices')) return Promise.resolve(out);
  return navigator.mediaDevices.enumerateDevices().then(function (ds) {
    ds.forEach(function (d) {
      const k =
        d.kind === 'audioinput' ? 'mic' : d.kind === 'videoinput' ? 'cam' : d.kind === 'audiooutput' ? 'spk' : null;
      if (!k || !d.deviceId) return;
      if (d.label) out.labeled = true;
      out[k].push({ id: d.deviceId, label: d.label || '' });
    });
    return out;
  });
}

export function setMic(on: boolean): void {
  S.mic = on;
  const t = track('audio');
  if (t) t.enabled = S.mic;
  if (S.vi.track) S.vi.track.enabled = S.mic;
  if (S.inCall) wsSend(mediaFrame());
  emit();
}

function setVideoTrack(t: MediaStreamTrack | null): void {
  for (const peer of pairs()) {
    const tr = peer.tx.video;
    if (tr)
      tr.sender.replaceTrack(t).then(null, function (e) {
        log('replaceTrack', e);
      });
  }
}
export function setCam(on: boolean): Promise<void> {
  if (!S.inCall) return Promise.resolve();
  if (!on) {
    if (S.camWait) {
      S.camGen++;
      S.camWait = null;
      emit();
    } // the camera still being asked won't land
    if (!S.cam) return Promise.resolve();
    const old = track('video');
    if (old) {
      S.local?.removeTrack(old);
      old.stop();
    }
    S.cam = false;
    setVideoTrack(null);
    wsSend(mediaFrame());
    emit();
    return Promise.resolve();
  }
  if (S.cam) return Promise.resolve();
  if (S.camWait) return S.camWait; // a second "on" while asking: the same request
  const gen = ++S.camGen;
  const w: Promise<void> = getMedia(false, true).then(
    function (st) {
      if (S.camWait === w) S.camWait = null;
      const t = st.getVideoTracks()[0];
      if (!S.inCall || !S.local || gen !== S.camGen || S.cam) {
        st.getTracks().forEach(function (x) {
          x.stop();
        });
        emit();
        return;
      }
      if (!t) throw new Error('no video track');
      S.local.addTrack(t);
      S.cam = true;
      setVideoTrack(t);
      watchEnded(t, 'cam');
      reapplyVideo();
      wsSend(mediaFrame());
      emit();
    },
    function (e: unknown) {
      if (S.camWait === w) S.camWait = null;
      emit();
      throw e;
    }
  );
  S.camWait = w;
  emit();
  return w;
}
