// The movie held in pieces, and what the rest of the copies ask about it.
import { rollBudget } from '../roll-plan.ts';
import type { Pieces, RollPlan } from '../roll-plan.ts';
import { dict } from '../../shared/dict.ts';
import type { RollInfo, RollSession } from '../app.ts';
import type { RollRecord } from '../index-file.ts';
import type { Booking, Feeding } from '../job.ts';
import type { ConversionPlan } from '../plans.ts';
import { rollBytes } from '../record.ts';
import { budget, partSize, usedBytes } from '../settings.ts';
import { BASE, st } from '../state.ts';
import type { Item } from '../../shared/jellyfin.ts';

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
}
/** One with its folder, and as much of its index as there is. */
export type Placed = Session & { dir: FileSystemDirectoryHandle; rec: RollRecord };
export type Live = Placed & { ix: Index };
export const isPlaced = (s: Session): s is Placed => !!s.dir && !!s.rec;
export const isLive = (s: Session): s is Live => isPlaced(s) && !!s.ix;

/**
 * cur: the movie held in pieces now (one at a time): see open(). part: bytes of each of its parts, one size for as long as
 * the page is open. why: what open() had for the player last, when it gave it nothing (the room's play row).
 */
export const pieces: { cur: Session | null; readonly part: number; why: string } = {
  cur: null,
  part: partSize(),
  why: ''
};
/** The one that is open now, asked anew. */
export const openNow = (): Session | null => (pieces.cur && !pieces.cur.closed ? pieces.cur : null);
/** Parts of one are coming in. */
export function fetching(): boolean {
  const cur = openNow();
  return !!cur?.fetch || !!cur?.bursting;
}
/** The movie the player has in pieces. */
export function playingPieces(): string | null {
  const cur = openNow();
  return cur?.play ? cur.itemId : null;
}
/** The movie coming in without the player. */
export function filling(): { itemId: string; now: boolean } | null {
  const cur = openNow();
  return cur && !cur.play && (cur.fetch || cur.bursting || !cur.tick) ? { itemId: cur.itemId, now: cur.now } : null;
}
/** The record this tab writes to. */
export function liveRecord(): RollRecord | null {
  const cur = openNow();
  return cur?.owner && cur.rec ? cur.rec : null;
}
/** The movies the server has no room to keep a conversion of. */
export const noCache = new Set<string>();

export function rolls(): Record<string, RollRecord> {
  const idx = st.idx;
  return idx ? (idx.rolls = idx.rolls ?? dict()) : dict();
}
/** A part's file, in the movie's folder. */
export const partName = (i: number): string => 'p' + i;
/** The lock of the tab that fetches and deletes a movie's parts. */
export const rollLock = (itemId: string): string => 'wp-lc-roll:' + itemId;
/** Bytes of the conversion, up to b (exclusive). */
export function rangeUrl(s: Session, rec: RollRecord, a: number, b: number): string {
  const ticket = encodeURIComponent(s.job.file ?? ''),
    ver = encodeURIComponent(rec.ver ?? 'null');
  return `${BASE}/copies/file?t=${ticket}&from=${a}&to=${b}&ver=${ver}`;
}
// the bytes this movie may hold: what the other copies leave of the budget
export function shareOf(rec: RollRecord): number {
  return rollBudget(budget(), usedBytes() - rollBytes(rec), pieces.part);
}
