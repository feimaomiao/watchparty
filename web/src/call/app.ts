// What call.ts and its parts share on the page, window.__wpCallApp: call.ts makes it, and each part adds its own.
import type { own } from '../shared/dict.ts';
import type { PhotoEndOut, PhotoNoOut, PhotoPartOut, PhotoReqOut } from '../shared/protocol.gen.ts';
import type { api } from './api.ts';
import type { sizeConstraints } from './devices.ts';
import type { reapplyVideo } from './links.ts';
import type { newCallId } from './pairing.ts';
import type { STILL, photoSize, photosAllOn, Size, stillPick } from './picture.ts';
import type { log, memberOf, reportError, track, wsSend } from './state.ts';
import type { Peer, Photo, State } from './types.ts';
import type { emit } from './view.ts';

/** What the server offers in `call-ok` while /admin has the relay probe on. */
export interface ProbeOffer {
  path?: unknown;
  ticket?: unknown;
}

export type PhotoFrame = PhotoReqOut | PhotoPartOut | PhotoEndOut | PhotoNoOut;

/** What the parts use of the call. They import types of it alone: S is there once, in call.js. */
export interface CallCore {
  PHOTO_MAX: Size;
  PHOTO_PART: number;
  PHOTO_WAIT_MS: number;
  S: State;
  STILL: typeof STILL;
  emit: typeof emit;
  log: typeof log;
  memberOf: typeof memberOf;
  newCallId: typeof newCallId;
  own: typeof own;
  photoSize: typeof photoSize;
  photosAllOn: typeof photosAllOn;
  reapplyVideo: typeof reapplyVideo;
  reportError: typeof reportError;
  sizeConstraints: typeof sizeConstraints;
  stillPick: typeof stillPick;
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

/** The call (window.__wpCall), as the overlay uses it. */
export type Call = typeof api;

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
