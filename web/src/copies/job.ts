import { CodedError } from '../shared/errors.ts';
import type { CutPhase, Cut } from './cuts.ts';
import type { CopyRecord } from './index-file.ts';
import type { PartSink } from './sink.ts';

export interface Booking {
  itemId: string;
  auto: boolean;
  file?: string;
  ver?: string | null;
  source?: string;
  lease?: string | null;
  renewT?: number;
  rec?: CopyRecord;
}

export interface Feeding {
  ctrl: AbortController;
  reading?: boolean;
  lastByteAt?: number;
  lim?: number;
  paced?: boolean;
}

export interface Attempt {
  at: number;
  bytes0: number;
  phase: CutPhase;
}

export interface Job extends Booking, Feeding {
  state: 'planning' | 'downloading' | 'retrying' | 'verifying';
  samples: [at: number, bytes: number][];
  speed: number;
  t0: number;
  hidden0: boolean;
  root?: FileSystemDirectoryHandle;
  dir?: FileSystemDirectoryHandle;
  sink?: PartSink;
  from?: number;
  share?: boolean;
  shareBytes?: number;
  linkOk?: boolean;
  linkAt?: number;
  held?: boolean;
  callToast?: boolean;
  lastEmit?: number;
  stopBy?: string;
  att?: Attempt;
  cuts?: Cut[];
  drops?: number;
  stalls?: number;
  waitMs?: number;
  proto?: string;
  waitShown?: boolean;
  serverCheck?: boolean;
}

/** A signal tells of its abort once: whoever listens after hears nothing. */
export function goOn(job: Pick<Job, 'ctrl'>): void {
  if (job.ctrl.signal.aborted) throw new CodedError('stopped');
}

export type Running = Job & { rec: CopyRecord; root: FileSystemDirectoryHandle; url: string };
export type Writing = Running & { dir: FileSystemDirectoryHandle };
