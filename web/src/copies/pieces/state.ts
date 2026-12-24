// The movie held in pieces, and the core it is a part of (window.__wpLocalCopyApp: local-copy.ts, loaded before this
// one). What a module of the core keeps for the tab is there alone: this script would have a copy of its own, so it
// imports only what keeps nothing, and asks the core for the rest.
import { rollBudget } from '../roll-plan.ts';
import type { Pieces, RollPlan } from '../roll-plan.ts';
import { dict } from '../../shared/dict.ts';
import type { CopiesApp, RollInfo, RollSession } from '../app.ts';
import type { RollRecord } from '../index-file.ts';
import type { Booking, Feeding } from '../job.ts';
import type { ConversionPlan } from '../plans.ts';
import { rollBytes } from '../record.ts';
import type { Item } from '../../shared/jellyfin.ts';

// ---- browser half ----
export function core(): CopiesApp {
  if (!window.__wpLocalCopyApp) throw new Error('local-copy.js comes first');
  return window.__wpLocalCopyApp;
}

export const FAKE_URL = 'https://wp-copy.invalid/movie.mp4';

/** A part on its way here. i: -1 for the init, which is always finished. */
export interface Fetching {
  i: number;
  ctrl: AbortController;
}
export interface PartFetch extends Fetching, Feeding {
  got: number;
  t0: number;
  ahead0: number; // s that were here as it began
}
/** The server's index, as far as it came. */
export interface Index extends Pieces {
  frontS: number; // s the server has converted, Infinity for all
}

/** A movie held in pieces: open for the player, or to fill its window ahead. */
export interface Session {
  itemId: string;
  play: boolean;
  now: boolean; // Download now
  pos: number; // where the room is, s
  closed: boolean;
  job: Booking;
  files: Map<number | 'init', File>;
  fetch: Fetching | null;
  bursting: boolean;
  samples: [at: number, bytes: number][];
  speed: number;
  item?: Item;
  plan?: ConversionPlan;
  root?: FileSystemDirectoryHandle;
  dir?: FileSystemDirectoryHandle;
  rec?: RollRecord;
  ix: Index | null;
  owner?: boolean; // this tab fetches and deletes its parts
  unlock?: () => void;
  ready?: Promise<Session | null>;
  api?: RollSession;
  ixP?: Promise<void> | null; // the index is being asked for
  last?: RollPlan;
  lastPart?: RollInfo['last'];
  tick?: number;
  ixT?: number;
  linger?: number;
  error?: unknown;
  late?: boolean; // the player went on without it
  full?: boolean; // no more parts are fetched
  fails?: number;
  retryAt?: number;
  linkAt?: number;
  wholeAt?: number; // the bytes it might hold when all of it fitted
  hits?: number;
  misses?: number;
}
/** One with its folder, and as much of its index as there is. */
export type Placed = Session & { dir: FileSystemDirectoryHandle; rec: RollRecord };
export type Live = Placed & { ix: Index };
export const isPlaced = (s: Session): s is Placed => !!s.dir && !!s.rec;
export const isLive = (s: Session): s is Live => isPlaced(s) && !!s.ix;

/** cur: the movie held in pieces now (one at a time): see open(). part: bytes of each of its parts. */
export const pieces: { cur: Session | null; part: number } = { cur: null, part: 0 };
/** The one that is open now, asked anew. */
export const openNow = (): Session | null => (pieces.cur && !pieces.cur.closed ? pieces.cur : null);

export function rolls(): Record<string, RollRecord> {
  const idx = core().st.idx;
  return idx ? (idx.rolls = idx.rolls ?? dict()) : dict();
}
export function ticketUrl(s: Session, path: string): string {
  return core().BASE + path + '?t=' + encodeURIComponent(s.job.file ?? '');
}
/** Bytes of the conversion, up to b (exclusive). */
export function rangeUrl(s: Session, rec: RollRecord, a: number, b: number): string {
  return ticketUrl(s, '/copies/file') + '&from=' + a + '&to=' + b + '&ver=' + encodeURIComponent(rec.ver ?? 'null');
}
// the bytes this movie may hold: what the other copies leave of the budget
export function shareOf(rec: RollRecord): number {
  return rollBudget(core().budget(), core().usedBytes() - rollBytes(rec), pieces.part);
}
