import { listDevices } from '../shared/devices.ts';
import { audioConstraints, setCam, setDevice, setMic, setMicProcessing } from './devices.ts';
import { setCaps, setDisplayHeights, setPrio, setPure, tick } from './links.ts';
import { closePeer } from './pairs.ts';
import { takePhoto } from './photos.ts';
import { join, leave, onFrame, setPhotos, setRoomPure, takeRejoin } from './session.ts';
import { resumeAudio, setPeerVolume, soundAgain, testSpeaker } from './sound.ts';
import { S, wsSend } from './state.ts';
import type { PhotoOfMe, State } from './types.ts';
import { snapshot } from './view.ts';
import type { Snapshot } from './view.ts';
import { setVoiceIso } from './voice-iso.ts';

/** Hears a snapshot now, and one for every change; gives back what ends it. */
function on(fn: (snap: Snapshot) => void): () => void {
  S.listeners.push(fn);
  try {
    fn(snapshot());
  } catch {}
  return function () {
    const i = S.listeners.indexOf(fn);
    if (i !== -1) S.listeners.splice(i, 1);
  };
}

const api = {
  /** The chat socket's way out. */
  attach(send: State['send']): void {
    S.send = send;
  },
  onFrame,
  join,
  leave,
  setMic,
  setCam,
  setCaps,
  setPrio,
  on,
  setContext(fn: State['context']): void {
    S.context = fn;
  },
  setVoiceIso,
  listDevices,
  setDevice,
  setMicProcessing,
  setPeerVolume,
  testSpeaker,
  setDisplayHeights,
  setPure,
  setRoomPure,
  soundAgain,
  setPhotos,
  takePhoto,
  onPhoto(fn: (ev: PhotoOfMe) => void): () => void {
    S.photoListeners.push(fn);
    return function () {
      const i = S.photoListeners.indexOf(fn);
      if (i !== -1) S.photoListeners.splice(i, 1);
    };
  },
  micConstraints(): MediaTrackConstraints {
    return audioConstraints(true);
  },
  reportEvent(data: object): void {
    wsSend({ type: 'call-event', data });
  },
  snapshot,
  resumeAudio,
  takeRejoin,
  inCall(): boolean {
    return S.inCall;
  },
  _debug: {
    peers(): State['peers'] {
      return S.peers;
    },
    tick,
    S,
    closePeer(id: string): void {
      closePeer(id, 'debug');
    },
    forceNextId(id: string): void {
      S.forceId = id;
    }
  }
};

/** The call (window.__wpCall), as the page uses it: `_debug` is the tests'. */
export type Call = Omit<typeof api, '_debug'>;
export type CallForTests = typeof api;

export function offerCall(): void {
  window.__wpCall = api;
  try {
    window.dispatchEvent(new Event('wp-call-ready'));
  } catch {}
}
