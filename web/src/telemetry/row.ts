// The rows of telemetry.jsonl as this page sends them (docs/telemetry.md says what each field is for).
// A field that can be missing is still named where the row is made (`x: undefined`, which JSON leaves out): one
// that is dropped from there then fails tsc.
import type { SrcKind, StallHint } from './health.ts';
import type { Marks, TraceEnd } from './trace.ts';

/** What every row says: who, what is on, and from where. */
export interface Common {
  ts: string;
  user: string;
  deviceId: string; // tells two browsers of one viewer apart
  item: string;
  src: string;
  srcKind: SrcKind;
  pos: number;
  hidden: boolean;
  hereS: number | undefined; // a movie in pieces only
  // navigator.connection's, in the browsers that have it
  downlink: number | undefined;
  rtt: number | undefined;
  effectiveType: string | undefined;
}

/** Why a stall was over: it played, a new src, the element went away, the tab was hidden or left. */
export type StallEnd = 'playing' | 'loadstart' | 'swap' | 'hidden' | 'pagehide';

/** A stall as it begins. */
export interface StallStart extends Common {
  type: 'stall';
  aheadAtStall: number;
  ingestRate: number | null;
  sinceSeekMs: number | null;
  hint: StallHint;
  sinceLoadMs: number;
  phase: 'seek' | 'startup' | 'play';
  ranges: number;
  gapAhead: number | undefined; // no range at the playhead
  readyState: number;
  networkState: number;
}
/** ... and once it is over, as it is sent. */
export interface StallRow extends StallStart {
  durationMs: number;
  recovered: boolean;
  endedBy: StallEnd;
  pausedMs: number;
  posMoved: number;
  aheadAtEnd: number;
  framesDuring: number | undefined; // a browser that counts no frames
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
  // a browser that counts no frames
  droppedFrames: number | undefined;
  totalFrames: number | undefined;
  // no probe came back, or nothing says which connection it rode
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
