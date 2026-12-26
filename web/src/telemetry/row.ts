import type { SrcKind, StallHint } from './health.ts';
import type { Marks, TraceEnd } from './trace.ts';

export interface Common {
  ts: string;
  user: string;
  deviceId: string;
  item: string;
  src: string;
  srcKind: SrcKind;
  pos: number;
  hidden: boolean;
  hereS: number | undefined;
  downlink: number | undefined;
  rtt: number | undefined;
  effectiveType: string | undefined;
}

export type StallEnd = 'playing' | 'loadstart' | 'swap' | 'hidden' | 'pagehide';

export interface StallStart extends Common {
  type: 'stall';
  aheadAtStall: number;
  ingestRate: number | null;
  sinceSeekMs: number | null;
  hint: StallHint;
  sinceLoadMs: number;
  phase: 'seek' | 'startup' | 'play';
  ranges: number;
  gapAhead: number | undefined;
  readyState: number;
  networkState: number;
}
export interface StallRow extends StallStart {
  durationMs: number;
  recovered: boolean;
  endedBy: StallEnd;
  pausedMs: number;
  posMoved: number;
  aheadAtEnd: number;
  framesDuring: number | undefined;
}

export interface ErrorRow extends Common {
  type: 'error';
  errorCode: number;
}

export interface SampleRow extends Common {
  type: 'sample';
  ahead: number;
  rate: number | null;
  sinceLastMs: number | null;
  paused: boolean;
  seeked: boolean;
  readyState: number;
  playbackRate: number;
  droppedFrames: number | undefined;
  totalFrames: number | undefined;
  probeMs: number | undefined;
  probeConn: 'n' | 'r' | undefined;
}

export interface StartupRow extends Common {
  type: 'startup';
  trigger: string;
  reason: TraceEnd;
  startHidden: boolean;
  durationMs: number;
  marks: Marks;
  res: string;
}

export type Row = StallRow | ErrorRow | SampleRow | StartupRow;
