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

export interface ProbeOffer {
  path?: unknown;
  ticket?: unknown;
}

export type PhotoFrame = PhotoReqOut | PhotoPartOut | PhotoEndOut | PhotoNoOut;
export type CallFrame =
  Pick<JoinedOut, 'type' | 'room' | 'call'> | CallStateOut | CallOkOut | CallErrorOut | RtcOut | PhotoFrame;

declare global {
  interface AudioContext {
    readonly sinkId?: unknown;
    setSinkId?(id: string): Promise<void>;
  }
  interface RTCRtpTransceiver {
    readonly stopped?: boolean;
  }
  interface Window {
    __wpCall?: Call;
    __wpCallStarted?: boolean;
    __wpCallDebug?: boolean;
  }
}
