import type { DeviceKind } from '../shared/devices.ts';
import type { MemberView, PageMessage } from '../shared/protocol.gen.ts';
import type { Adapt } from './pressure.ts';
import type { AvWatch, Flow, Sample } from './stats.ts';
import type { Caps, PureLog, Tier } from './tiers.ts';
import type { Snapshot } from './view.ts';
import type { BoostState, Duck } from './voice.ts';

export type Kind = 'audio' | 'video';

export interface Boost {
  src: MediaStreamAudioSourceNode;
  gain: GainNode;
  lim: WaveShaperNode;
  mon: { an: AnalyserNode; late: DelayNode }[];
  chk?: { at: number; clock: number; st: BoostState };
  track: MediaStreamTrack;
  v: number;
}

export interface Peer {
  id: string;
  pc: RTCPeerConnection;
  ctl: RTCDataChannel;
  photoCh: RTCDataChannel;
  gen: string;
  remoteGen: unknown;
  polite: boolean;
  makingOffer: boolean;
  negotiated: boolean;
  ignoreOffer: boolean;
  createdAt: number;
  everConnected: boolean;
  badSince: number | null;
  tx: { [K in Kind]?: RTCRtpTransceiver };
  grouped: { [K in Kind]?: boolean };
  remote: MediaStream;
  audioEl: HTMLAudioElement | null;
  audioBlocked?: boolean;
  user?: string;
  nick?: string;
  remoteCam?: boolean;
  remoteMic?: boolean;
  grace?: boolean;
  photos?: boolean;
  peerDown: Tier;
  peerP: number;
  adapt: Adapt;
  applied: Tier;
  displayV: number;
  sentDown: string | null;
  inTier: { height: number; fps: number | null } | null;
  pureLog?: PureLog | null;
  level: number;
  flow: Flow | null;
  stillQuiet?: boolean;
  avFrames: number | null;
  avLast: number | null;
  avAPkts: number | null;
  rep?: { c: Sample; t: number };
  duckRtp?: number;
  duckRtpAt?: number;
  boost?: Boost | null;
  mutedByUs?: boolean;
  boostFail?: string | null;
  photoIn?: { rid: string; w: number; h: number; size: number; chunks: ArrayBuffer[]; got: number } | null;
}

export interface Photo {
  blob: Blob;
  w: number;
  h: number;
  id: string;
  user: string;
  name: string;
}
export interface PhotoOfMe {
  kind: 'of-me';
  by: string;
  user: string;
  blob: Blob;
  w: number;
  h: number;
}
export interface PhotoRequest {
  id: string;
  parts: string[];
  resolve(photo: Photo): void;
  reject(e: Error): void;
  t0: number;
  timer: number;
}

export interface Volume {
  v?: number;
  m?: boolean;
}

export interface State {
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
