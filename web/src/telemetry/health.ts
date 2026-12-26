export type StallHint = 'not-network' | 'network-starved' | 'unknown' | 'transient';
export type SrcKind = 'copy' | 'pieces' | 'mse-hls' | 'progressive' | 'none';

export type Seconds = number;
export type EpochMs = number;
export type RealTimeRate = number;

export interface PlayHealth {
  ahead: Seconds;
  toEnd: boolean;
  ingestRate: RealTimeRate | null;
  stalled: boolean;
  stalledAt: EpochMs;
  stallKind: StallHint | 'seek' | 'startup' | '';
  starting: boolean;
  playing: boolean;
  srcKind: SrcKind;
  hereS?: Seconds;
  t: EpochMs;
}

declare global {
  interface Window {
    __wpPlayHealth?: PlayHealth;
  }
}
