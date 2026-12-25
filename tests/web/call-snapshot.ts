// What call.js says of a call (web/src/call/view.ts), for the tests of what is made of it: a person in it, and all of it.
import type { PeerView, Snapshot } from '../../web/src/call/view.ts';
import { dict } from '../../web/src/shared/dict.ts';

/** There is nothing to hear or see in it. */
class Silence extends EventTarget implements MediaStream {
  readonly active = false;
  readonly id = '';
  readonly onaddtrack = null;
  readonly onremovetrack = null;
  addTrack() {}
  removeTrack() {}
  clone = () => new Silence();
  getTracks = () => [];
  getAudioTracks = () => [];
  getVideoTracks = () => [];
  getTrackById = () => null;
}
const NO_TIER = { v: 0, a: 0 };

/** Bob: connected, his microphone on, no camera. */
export const person = (more?: Partial<PeerView>): PeerView => ({
  stream: new Silence(),
  state: 'connected',
  name: 'Bob',
  user: 'bob',
  hasVideo: false,
  flowing: false,
  remoteCam: false,
  remoteMic: true,
  grace: false,
  soundFallback: null,
  tier: NO_TIER,
  inTier: null,
  badMs: null,
  stillMs: null,
  quietMs: null,
  slowMs: null,
  retryMs: 15000,
  held: false,
  level: 0,
  vol: 1,
  localMute: false,
  photos: false,
  shooting: false,
  ...more
});

const NO_CALL: Snapshot = {
  inCall: false,
  id: null,
  members: [],
  roster: { seq: 0, live: true },
  audioBlocked: false,
  local: {
    stream: null,
    mic: false,
    micGone: false,
    cam: false,
    camPending: false,
    voiceIso: { want: false, state: 'off', err: '' },
    dev: { mic: '', cam: '', spk: '' },
    devMiss: { mic: false, cam: false, spk: false },
    proc: { ns: true, ec: true, agc: true },
    canSink: true
  },
  caps: { up: { v: 'high', a: 64000 }, down: { v: 'high', a: 64000 } },
  prio: 'movie',
  pressure: 0,
  peers: dict(),
  pure: false,
  free: false,
  capH: 720,
  roomPure: { on: false, by: '', paused: false, live: true },
  photos: { mine: false, allOn: false, off: [] }
};
type More = Partial<Omit<Snapshot, 'local'>> & { local?: Partial<Snapshot['local']> };
/** With no call, `more` aside. */
export const snapshot = ({ local, ...more }: More = {}): Snapshot => ({
  ...NO_CALL,
  ...more,
  local: { ...NO_CALL.local, ...local }
});
