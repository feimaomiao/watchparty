import { host } from '../room/host.ts';
import { dict } from '../shared/dict.ts';
import { CodedError } from '../shared/errors.ts';
import type { Item } from '../shared/jellyfin.ts';
import { serverPath } from '../shared/page.ts';
import type { ListItem } from './app.ts';
import { isDeleted } from './index-file.ts';
import type { CopyIndex } from './index-file.ts';
import type { Job } from './job.ts';
import type { Plan } from './plans.ts';
import type { Depth } from './spare.ts';
import type { Busy } from './words.ts';

export const BASE = serverPath();

export const err = (code: string, msg?: string) => new CodedError(code, msg);
export function resolved(): Promise<void>;
export function resolved<T>(v: T): Promise<T>;
export function resolved(v?: unknown): Promise<unknown> {
  return Promise.resolve(v);
}

interface Watch {
  id: string;
  url: string;
  max: number;
  dur: number;
  miss: number;
  episode: boolean;
}

export interface State {
  enabled: boolean | null;
  idx: CopyIndex | null;
  idxErr: string | number | null;
  job: Job | null;
  urls: Record<string, { url: string; sig: string }>;
  plans: Record<string, Plan>;
  items: Record<string, Item>;
  playing: string | null;
  playingAt?: number;
  watch: Watch | null;
  slot: Busy | null;
  note: string;
  folderName?: string;
}
export const st: State = {
  enabled: null,
  idx: null,
  idxErr: null,
  job: null,
  urls: dict(),
  plans: dict(),
  items: dict(),
  playing: null,
  watch: null,
  slot: null,
  note: ''
};

export const jobNow = (): Job | null => st.job;
export const deletedHere = (id: string): boolean => isDeleted(st.idx?.done, id);

export const { promise: ready, resolve: readyResolve } = later();
function later(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

export const token = (): string => host().token() || '';
export const jfAuth = (): string => 'MediaBrowser Token="' + token() + '"';

export const tries = new Map<string, number>();
export const triesOf = (id: string): number => tries.get(id) ?? 0;
export function untry(id: string): void {
  if (triesOf(id) > 0) tries.set(id, triesOf(id) - 1);
}

export interface Share {
  calmAt: number;
  hist: [at: number, ahead: number][];
  busy: boolean;
  retryAt: number;
  mode: 'tail' | 'mid' | null;
  why: string | null;
  spell: { job: Job; mode: Share['mode']; item: string } | null;
  endedAt: number;
  rateBps: number;
  pipe: number | null;
  content: number | null;
  ahead: number;
  left: number;
  peak: number;
  peakMark: number;
  peakAt: number;
  peakItem: string | null;
  held: Depth | null;
  depth: Depth | null;
  looked?: { eps: number; candidates: number; at: number; result?: string };
}
export const share: Share = {
  calmAt: Date.now(),
  hist: [],
  busy: false,
  retryAt: 0,
  mode: null,
  why: null,
  spell: null,
  endedAt: 0,
  rateBps: 0,
  pipe: null,
  content: null,
  ahead: 0,
  left: 0,
  peak: 0,
  peakMark: 0,
  peakAt: 0,
  peakItem: null,
  held: null,
  depth: null
};

interface RoomList {
  list: ListItem[];
  quietAt: number;
  busy: boolean;
  waitT?: number;
  waited: boolean;
}
export const room: RoomList = { list: [], quietAt: Date.now(), busy: false, waited: false };
