export type StallHint = 'not-network' | 'network-starved' | 'unknown' | 'transient';
export type SrcKind = 'copy' | 'pieces' | 'mse-hls' | 'progressive' | 'none';

export interface PlayHealth {
  ahead: number;
  toEnd: boolean;
  ingestRate: number | null;
  stalled: boolean;
  stalledAt: number;
  stallKind: StallHint | 'seek' | 'startup' | '';
  starting: boolean;
  playing: boolean;
  srcKind: SrcKind;
  hereS?: number;
  t: number;
}

declare global {
  interface Window {
    __wpPlayHealth?: PlayHealth;
  }
}
