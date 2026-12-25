// What the call offers the page (window.__wpCall): the overlay's buttons and settings, and what the tests reach in by.
import { audioConstraints, listDevices, setCam, setDevice, setMic, setMicProcessing } from './devices.ts';
import { setCaps, setDisplayHeights, setPrio, setPure, tick } from './links.ts';
import { closePeer } from './pairs.ts';
import { C, part } from './parts.ts';
import { join, leave, onFrame, setPhotos, setRoomPure, takeRejoin } from './session.ts';
import { resumeAudio, setPeerVolume, soundAgain, testSpeaker } from './sound.ts';
import { S, wsSend } from './state.ts';
import type { Photo, PhotoOfMe, State } from './types.ts';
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
  // the overlay hands over a getter for what it owns (layout settings) for the stats reports,
  // and reports its own events (join outcomes) through the same pipe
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
  // call photos: the setting, a photo of one person (resolves {blob, w, h, id, user, name}),
  // and events for the overlay ({kind: 'of-me', by, user, blob, w, h} when someone took mine)
  setPhotos,
  takePhoto(id: string): Promise<Photo> {
    return part('photos').then(function () {
      if (!C.takePhoto) throw new Error('photos did not load');
      return C.takePhoto(id);
    });
  },
  onPhoto(fn: (ev: PhotoOfMe) => void): () => void {
    S.photoListeners.push(fn);
    return function () {
      const i = S.photoListeners.indexOf(fn);
      if (i !== -1) S.photoListeners.splice(i, 1);
    };
  },
  /** For the overlay's mic test before a join. */
  micConstraints(): MediaTrackConstraints {
    return audioConstraints(true);
  },
  reportEvent(data: object): void {
    wsSend({ type: 'call-event', data });
  },
  snapshot,
  resumeAudio,
  takeRejoin,
  /** (cheap: local-copy.js asks it while downloading) */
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

/** The overlay may use it from here on, and hands over the frames it kept. */
export function offerCall(): void {
  window.__wpCall = api;
  try {
    window.dispatchEvent(new Event('wp-call-ready'));
  } catch {} // overlay flushes queued frames
}
