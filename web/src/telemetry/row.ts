// A row of telemetry.jsonl as this page sends it (docs/telemetry.md says what each field is for).
import type { SrcKind, StallHint } from './health.ts';
import type { Marks, TraceEnd } from './trace.ts';

export interface Row {
  type: 'stall' | 'error' | 'sample' | 'startup';
  ts: string;
  user: string;
  deviceId: string; // tells two browsers of one viewer apart
  item: string;
  src: string;
  srcKind: SrcKind;
  pos: number;
  hidden: boolean;
  hereS?: number;
  downlink?: number;
  rtt?: number;
  effectiveType?: string;
}

/** Why a stall was over: it played, a new src, the element went away, the tab was hidden or left. */
export type StallEnd = 'playing' | 'loadstart' | 'swap' | 'hidden' | 'pagehide';

export interface StallRow extends Row {
  aheadAtStall?: number;
  ingestRate?: number | null;
  sinceSeekMs?: number | null;
  hint?: StallHint;
  sinceLoadMs?: number;
  phase?: 'seek' | 'startup' | 'play';
  ranges?: number;
  gapAhead?: number;
  readyState?: number;
  networkState?: number;
  durationMs?: number;
  recovered?: boolean;
  endedBy?: StallEnd;
  pausedMs?: number;
  posMoved?: number;
  aheadAtEnd?: number;
  framesDuring?: number;
}

export interface ErrorRow extends Row {
  errorCode?: number;
}

export interface SampleRow extends Row {
  ahead?: number;
  rate?: number | null;
  sinceLastMs?: number | null;
  paused?: boolean;
  seeked?: boolean;
  readyState?: number;
  playbackRate?: number;
  droppedFrames?: number;
  totalFrames?: number;
  probeMs?: number;
  probeConn?: 'n' | 'r';
}

export interface StartupRow extends Row {
  trigger?: string;
  reason?: TraceEnd;
  startHidden?: boolean;
  durationMs?: number;
  marks?: Marks;
  res?: string;
}
