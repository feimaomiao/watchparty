// The download under way (st.job): what each part of the way keeps on it.
import { CodedError } from '../shared/errors.ts';
import type { CutPhase, Cut } from './cuts.ts';
import type { CopyRecord } from './index-file.ts';
import type { PartSink } from './sink.ts';

/** What the server's one conversion slot is booked for (bookSlot): a download's, or a movie's in pieces. */
export interface Booking {
  itemId: string;
  auto: boolean; // by itself, not by hand
  file?: string; // the server's own copy of the conversion: the ticket for it
  ver?: string | null; // and which fetch of it that is
  source?: string; // 'cache' | 'shared' | 'jellyfin'
  lease?: string | null;
  renewT?: number;
  rec?: CopyRecord;
}

/** What feed() writes down as the bytes come. */
export interface Feeding {
  ctrl: AbortController;
  reading?: boolean; // waiting on the network, not on the pace
  lastByteAt?: number;
  lim?: number; // bytes/s, the last limit it was held to
  paced?: boolean; // it was, at some time
}

/** One attempt at the bytes, for the note on what cut it. */
export interface Attempt {
  at: number;
  bytes0: number;
  phase: CutPhase;
}

export interface Job extends Booking, Feeding {
  state: 'planning' | 'downloading' | 'retrying' | 'verifying';
  samples: [at: number, bytes: number][];
  speed: number; // bytes/s
  t0: number;
  hidden0: boolean; // the tab was hidden as it began
  root?: FileSystemDirectoryHandle;
  dir?: FileSystemDirectoryHandle;
  sink?: PartSink;
  from?: number; // bytes there were as it began
  share?: boolean; // alongside a stream
  shareBytes?: number;
  linkOk?: boolean; // only the connection holds it back: its speed says what that brings
  linkAt?: number;
  held?: boolean; // paced now
  callToast?: boolean;
  lastEmit?: number;
  stopBy?: string;
  att?: Attempt;
  cuts?: Cut[];
  drops?: number;
  stalls?: number;
  waitMs?: number;
  proto?: string;
  waitShown?: boolean; // its check waits for this tab to be in front
  serverCheck?: boolean;
}

/** Between two steps: throws once it is stopped. (A signal tells of its abort once: whoever listens after hears nothing.) */
export function goOn(job: Pick<Job, 'ctrl'>): void {
  if (job.ctrl.signal.aborted) throw new CodedError('stopped');
}

/** One that knows what it writes, and where. */
export type Running = Job & { rec: CopyRecord; root: FileSystemDirectoryHandle; url: string };
/** And has its folder. */
export type Writing = Running & { dir: FileSystemDirectoryHandle };
