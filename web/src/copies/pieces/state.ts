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

export interface Fetching {
  i: number | 'init';
  ctrl: AbortController;
}
export interface PartFetch extends Fetching, Feeding {
  i: number;
  got: number;
  t0: number;
  aheadAtStartS: number;
}
export interface Index extends Pieces {
  frontS: number;
}

export interface Session {
  itemId: string;
  play: boolean;
  now: boolean;
  pos: number;
  closed: boolean;
  job: Booking;
  files: Map<number | 'init', File>;
  fetch: Fetching | null;
  bursting: boolean;
  samples: [at: number, bytes: number][];
  bytesPerS: number;
  item?: Item;
  plan?: ConversionPlan;
  dir?: FileSystemDirectoryHandle;
  rec?: RollRecord;
  ix: Index | null;
  owner?: boolean;
  unlock?: () => void;
  ready?: Promise<Session | null>;
  api?: RollSession;
  ixP?: Promise<void> | null;
  last?: RollPlan;
  lastPart?: RollInfo['last'];
  tick?: number;
  ixT?: number;
  askDoneT?: number;
  error?: unknown;
  late?: boolean;
  full?: boolean;
  fails?: number;
  retryAt?: number;
  linkSampledAt?: number;
  fittedWholeIn?: number;
}
export type Placed = Session & { dir: FileSystemDirectoryHandle; rec: RollRecord };
export type Live = Placed & { ix: Index };
export const isPlaced = (s: Session): s is Placed => !!s.dir && !!s.rec;
export const isLive = (s: Session): s is Live => isPlaced(s) && !!s.ix;

export const pieces: { cur: Session | null; readonly part: number; why: string } = {
  cur: null,
  part: partSize(),
  why: ''
};
export const openNow = (): Session | null => (pieces.cur && !pieces.cur.closed ? pieces.cur : null);
export function fetching(): boolean {
  const cur = openNow();
  return !!cur?.fetch || !!cur?.bursting;
}
export function playingPieces(): string | null {
  const cur = openNow();
  return cur?.play ? cur.itemId : null;
}
export function filling(): { itemId: string; now: boolean } | null {
  const cur = openNow();
  return cur && !cur.play && (cur.fetch || cur.bursting || !cur.tick) ? { itemId: cur.itemId, now: cur.now } : null;
}
export function liveRecord(): RollRecord | null {
  const cur = openNow();
  return cur?.owner && cur.rec ? cur.rec : null;
}
export const noCache = new Set<string>();

export function rolls(): Record<string, RollRecord> {
  const idx = st.idx;
  return idx ? (idx.rolls = idx.rolls ?? dict()) : dict();
}
export const partName = (i: number): string => 'p' + i;
export const rollLock = (itemId: string): string => 'wp-lc-roll:' + itemId;
export function rangeUrl(s: Session, rec: RollRecord, a: number, b: number): string {
  const ticket = encodeURIComponent(s.job.file ?? ''),
    ver = encodeURIComponent(rec.ver ?? 'null');
  return `${BASE}/copies/file?t=${ticket}&from=${a}&to=${b}&ver=${ver}`;
}
export function shareOf(rec: RollRecord): number {
  return rollBudget(budget(), usedBytes() - rollBytes(rec), pieces.part);
}
