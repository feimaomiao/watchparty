// What the call keeps (S, state.ts) and what it keeps of each person in it (Peer).
import type { MemberView, PageMessage } from '../shared/protocol.gen.ts';
import type { Adapt } from './pressure.ts';
import type { AvWatch, Flow, Sample } from './stats.ts';
import type { Caps, PureLog, Tier } from './tiers.ts';
import type { Snapshot } from './view.ts';
import type { BoostState, Duck } from './voice.ts';

export type Kind = 'audio' | 'video';

/** The path a voice past 100% takes through Web Audio (sound.ts). */
export interface Boost {
  src: MediaStreamAudioSourceNode;
  gain: GainNode;
  lim: WaveShaperNode;
  mon: { an: AnalyserNode; late: DelayNode }[]; // what comes out of it, for the check: one stretch after the other
  chk?: { at: number; clock: number; st: BoostState };
  track: MediaStreamTrack;
  v: number;
}

/** One person: the connection to them, what goes each way, and how it does. */
export interface Peer {
  id: string;
  pc: RTCPeerConnection;
  ctl: RTCDataChannel;
  photoCh: RTCDataChannel;
  gen: string; // this pc's, and theirs (`g` in every signal)
  remoteGen: unknown;
  polite: boolean;
  makingOffer: boolean;
  negotiated: boolean;
  ignoreOffer: boolean;
  createdAt: number;
  everConnected: boolean;
  badSince: number | null; // when ICE lost it
  tx: { [K in Kind]?: RTCRtpTransceiver };
  grouped: { [K in Kind]?: boolean }; // sent in S.local's stream
  remote: MediaStream;
  audioEl: HTMLAudioElement | null;
  audioBlocked?: boolean; // the browser wants a click before it plays
  // what the roster says of them
  user?: string;
  nick?: string;
  remoteCam?: boolean;
  remoteMic?: boolean;
  grace?: boolean;
  photos?: boolean;
  // the tiers: what they ask for, their movie's pressure, what the link carries, what is set
  peerDown: Tier;
  peerP: number;
  adapt: Adapt;
  applied: Tier; // -1: not yet
  displayV: number; // what their picture's size on this screen is worth
  sentDown: string | null; // the last caps sent to them
  inTier: { height: number; fps: number | null } | null; // what arrives
  pureLog?: PureLog | null;
  // the stats
  level: number;
  flow: Flow | null;
  stillQuiet?: boolean;
  avFrames: number | null;
  avLast: number | null;
  avAPkts: number | null;
  rep?: { c: Sample; t: number }; // as last reported
  duckRtp?: number; // the last voice packet looked at, and when it was new
  duckRtpAt?: number;
  // a voice past 100%
  boost?: Boost | null;
  boostMuted?: boolean; // its element is muted, by us
  boostFail?: string | null;
  photoIn?: { rid: string; w: number; h: number; size: number; chunks: ArrayBuffer[]; got: number } | null;
}

/** A photo as the overlay gets it. */
export interface Photo {
  blob: Blob;
  w: number;
  h: number;
  id: string;
  user: string;
  name: string;
}
/** Somebody took one of me. */
export interface PhotoOfMe {
  kind: 'of-me';
  by: string;
  user: string;
  blob: Blob;
  w: number;
  h: number;
}
/** One I asked for. */
export interface PhotoRequest {
  id: string;
  parts: string[];
  resolve(photo: Photo): void;
  reject(e: Error): void;
  t0: number;
  timer: number;
}

export type DeviceKind = 'mic' | 'cam' | 'spk';

/** Playback on this side, of one person. */
export interface Volume {
  v?: number; // 1: as it comes
  m?: boolean; // muted
}

export interface State {
  /** The chat socket (the overlay's). */
  send: ((m: PageMessage) => void) | null;
  id: string | null;
  inCall: boolean;
  joining: { resolve(): void; reject(e: Error): void } | null;
  local: MediaStream | null;
  mic: boolean;
  cam: boolean;
  dev: Record<DeviceKind, string>;
  devMiss: Record<DeviceKind, boolean>;
  boostStalled: boolean;
  micGone: boolean;
  micRetryAt: number;
  proc: { ns: boolean; agc: boolean; ec: boolean };
  vol: Record<string, Volume>;
  caps: Caps;
  prio: 'movie' | 'cams';
  refreshedAt: number;
  pure: boolean;
  capH: number;
  fullAt: number | null;
  capBusy: boolean;
  capAsks: number;
  capAskedAt: number;
  free: boolean;
  freeAt: number;
  roomPure: { on: boolean; by: string; paused: boolean; live: boolean };
  photos: boolean;
  photoReq: Record<string, PhotoRequest>;
  photoBusy: boolean;
  photoListeners: ((ev: PhotoOfMe) => void)[];
  members: MemberView[];
  roster: { seq: number; live: boolean };
  joinGen: number;
  joinWait: Promise<void> | null;
  camGen: number;
  camWait: Promise<void> | null;
  peers: Record<string, Peer>;
  myPressure: number;
  sentPressure: number;
  listeners: ((snap: Snapshot) => void)[];
  emitT: number | null;
  timer: number | null;
  room: string | null;
  lastRoom: string | null;
  rejoinChecked: boolean;
  closedAt: Record<string, number>;
  avWatch: Record<string, AvWatch>;
  audioBlocked: boolean;
  forceId: string | null;
  admitted: boolean;
  pendingRtc: [id: string, kind: unknown, g: unknown, data: unknown][];
  dispPx: Record<string, number | undefined> | null;
  /** What the overlay adds to a stats row: its layout settings. */
  context: (() => object | null | undefined) | null;
  vi: {
    want: boolean;
    state: 'off' | 'starting' | 'on' | 'failed';
    gen: number;
    ac: AudioContext | null;
    node: AudioWorkletNode | null;
    src: MediaStreamAudioSourceNode | null;
    track: MediaStreamTrack | null;
    err: string | null;
  };
  duck: { timer: number | null; st: Duck; at: number; sent: number; onMs: number; allMs: number };
}
