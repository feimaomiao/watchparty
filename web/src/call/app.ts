// What others hand the call and hear of it: the server's messages, and what is on window.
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

/** What the server offers in `call-ok` while /admin has the relay probe on. */
export interface ProbeOffer {
  path?: unknown;
  ticket?: unknown;
}

export type PhotoFrame = PhotoReqOut | PhotoPartOut | PhotoEndOut | PhotoNoOut;
/** The messages that are the call's. Of `joined` it gets what concerns it. */
export type CallFrame =
  Pick<JoinedOut, 'type' | 'room' | 'call'> | CallStateOut | CallOkOut | CallErrorOut | RtcOut | PhotoFrame;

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
    __wpCall?: Call;
    /** One call a page: a second call.js (a harness's own stand-in is the first) stays inert. */
    __wpCallStarted?: boolean;
    __wpCallDebug?: boolean;
    /** The pure helpers, and the numbers some tests change. */
    __WP_CALL_TEST__?: object;
  }
}
