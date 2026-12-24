// What the copies' engine holds, for this tab. The dialog and the movies in pieces are scripts of their own
// (local-copy-dialog.js, local-copy-roll.js), loaded the first time they're needed: they reach it as LC.st and LC.share.
import { host } from '../room/host.ts';
import { dict } from '../shared/dict.ts';
import { CodedError } from '../shared/errors.ts';
import type { Item } from '../shared/jellyfin.ts';
import { serverPath } from '../shared/page.ts';
import type { ListItem, Parts } from './app.ts';
import type { CopyIndex } from './index-file.ts';
import type { Job } from './job.ts';
import type { Plan } from './plans.ts';
import type { Depth } from './spare.ts';
import type { Busy } from './words.ts';

/** window.__wpLocalCopyApp, as the core sees it: what the two parts put there. (Its own side of it: core.ts.) */
export const LC: Parts = {};
export const BASE = serverPath();

export const err = (code: string, msg?: string) => new CodedError(code, msg);
export function resolved(): Promise<void>;
export function resolved<T>(v: T): Promise<T>;
export function resolved(v?: unknown): Promise<unknown> {
  return Promise.resolve(v);
}

/** The copy on screen, and how far it got. */
interface Watch {
  id: string;
  url: string;
  max: number;
  dur: number;
  miss: number;
  episode: boolean;
}

interface State {
  enabled: boolean | null; // null until config.json answers
  idx: CopyIndex | null; // of the current store
  idxErr: string | number | null; // why the store can't be read (permission, unsupported)
  job: Job | null; // the download in progress
  urls: Record<string, { url: string; sig: string }>; // itemId → blob URLs for playback
  plans: Record<string, Plan>; // by itemId; cleared on download
  items: Record<string, Item>; // by itemId (getItem's)
  playing: string | null; // itemId currently playing from a copy
  playingAt?: number;
  watch: Watch | null;
  slot: Busy | null; // who holds the server's conversion slot, as its last refusal said (POST /copies/slot 409)
  note: string; // a one-off message for the manager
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

/** The download under way: asked anew, where a call in between may have begun or ended one. */
export const jobNow = (): Job | null => st.job;
/** A copy of it was deleted here, so it doesn't come by itself again. */
export const deletedHere = (id: string): boolean => (st.idx?.done[id] ?? 0) > 0;

// ready: the index is read (or 4 s went by: never hold playback up for long); the room's player waits
// for it before asking what it plays (copyFor)
export const { promise: ready, resolve: readyResolve } = later();
function later(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

// -- downloading --
export const token = (): string => host().token() || '';
export const jfAuth = (): string => 'MediaBrowser Token="' + token() + '"';

/** How often each item was tried by itself (NEXT_TRIES). */
export const tries = new Map<string, number>();
export const triesOf = (id: string): number => tries.get(id) ?? 0;
/** This one didn't count. */
export function untry(id: string): void {
  if (triesOf(id) > 0) tries.set(id, triesOf(id) - 1);
}

/** Downloads alongside the stream (share.ts). */
interface Share {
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
  peak: number; // the deepest bank this item, s
  peakMark: number; // the bank when it was last seen rising (by riseS)
  peakAt: number; // when that was
  peakItem: string | null; // the item they are of
  held: Depth | null; // shareDepth's thresholds from the last plateau this item
  depth: Depth | null; // shareDepth's thresholds now
  looked?: { eps: number; candidates: number; at: number; result?: string }; // what the last look found: tests, devtools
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

/** The party room's list. */
interface RoomList {
  list: ListItem[];
  quietAt: number; // (counted from page load: it may be about to stream)
  busy: boolean;
  waitT?: number; // Download now waiting for the slot
  waited: boolean;
}
export const room: RoomList = { list: [], quietAt: Date.now(), busy: false, waited: false };
