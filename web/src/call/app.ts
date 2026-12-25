// What call.ts and its parts share on the page, window.__wpCallApp: call.ts makes it, and each part adds its own.
import type {
  CallErrorOut,
  CallOkOut,
  CallStateOut,
  JoinedOut,
  PhotoEndOut,
  PhotoNoOut,
  PhotoPartOut,
  PhotoReqOut,
  RtcOut
} from '../shared/protocol.gen.ts';
import type { Call } from './api.ts';
import type { reapplyVideo, sizeConstraints } from './devices.ts';
import type { log, memberOf, reportError, track, wsSend } from './state.ts';
import type { Peer, Photo, State } from './types.ts';
import type { emit } from './view.ts';

/** What the server offers in `call-ok` while /admin has the relay probe on. */
export interface ProbeOffer {
  path?: unknown;
  ticket?: unknown;
}

export type PhotoFrame = PhotoReqOut | PhotoPartOut | PhotoEndOut | PhotoNoOut;
/** The messages that are the call's. Of `joined` it gets what concerns it. */
export type CallFrame =
  Pick<JoinedOut, 'type' | 'room' | 'call'> | CallStateOut | CallOkOut | CallErrorOut | RtcOut | PhotoFrame;

/** What the parts use of the call's state, and of what stands on it: S is there once, in call.js, so a part imports
 * types of that and the pure modules, nothing else (test_web_lint.py). */
export interface CallCore {
  S: State;
  emit: typeof emit;
  log: typeof log;
  memberOf: typeof memberOf;
  reapplyVideo: typeof reapplyVideo;
  reportError: typeof reportError;
  sizeConstraints: typeof sizeConstraints;
  track: typeof track;
  wsSend: typeof wsSend;
}

/** What the parts add, each once it has loaded. */
export interface CallParts {
  parts?: { photos?: boolean; relayprobe?: boolean }; // which have loaded
  // the relay probe's (call-relayprobe.ts)
  relayStart?(offer: ProbeOffer | null | undefined): void;
  relayStop?(): void;
  relayTake?(cb: (stats: object | null) => void): void;
  // call photos' (call-photos.ts)
  photoPending?(id: string): boolean;
  onPhotoData?(peer: Peer, data: unknown): void;
  onPhotoFrame?(f: PhotoFrame): void;
  endPhotoReq?(rid: string, shot: Photo | null, reason?: string): void;
  takePhoto?(id: string): Promise<Photo>;
}

export type CallApp = CallCore & CallParts;

declare global {
  // what only some browsers have
  interface AudioContext {
    readonly sinkId?: unknown;
    setSinkId?(id: string): Promise<void>;
  }
  interface RTCRtpTransceiver {
    readonly stopped?: boolean; // before `direction` said it
  }
  interface Window {
    __wpCallApp?: CallApp;
    __wpCall?: Call;
    /** One call a page: a second call.js (a harness's own stand-in is the first) stays inert. */
    __wpCallStarted?: boolean;
    __wpCallDebug?: boolean;
    /** The pure helpers, and the numbers some tests change. */
    __WP_CALL_TEST__?: object;
  }
}
