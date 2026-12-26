import type { HlsLoaders } from './pieces/read.ts';
import type { ItemSource, Item } from '../shared/jellyfin.ts';

type Bytes = number;
type BytesPerS = number;
type Seconds = number;

/** An item of the room's Up next list. pos: where the room is in a movie, s. */
export type ListItem = Item & { pos?: number };

export interface CopyJob {
  itemId: string;
  name: string;
  pct: number | null;
  text: string;
  share: boolean;
  mode: 'tail' | 'mid' | null;
}

export interface RollStatus {
  held: Bytes;
  aheadS: Seconds;
  open: boolean;
  fetching: boolean;
  size: Bytes;
  need: Bytes;
  nofit: boolean;
  all: boolean;
}

export interface RollInfo {
  item: string;
  aheadS: Seconds;
  link: BytesPerS;
  held: Bytes;
  budget: Bytes;
  frontS: Seconds;
  done: boolean;
  fetching: boolean;
  speed: BytesPerS;
  owner: boolean;
  last: {
    i: number;
    bytes: Bytes;
    ms: number;
    paced: boolean;
    lim: BytesPerS;
    link: BytesPerS;
    ahead0: Seconds;
  } | null;
  win: { at: number; from: number; to: number; want: number[]; missing: number; bursting: boolean } | null;
}

export interface RollSession {
  itemId: string;
  loaders(): HlsLoaders;
  url: string;
  at(t: number, seek?: boolean): void;
  info(): RollInfo;
  /** The sound track (Jellyfin index) its conversion carries, or null (the room's piecesSound). */
  sound(): number | null;
  /** Whether the server has converted it all; how far it has (s, Infinity once done). */
  done(): boolean;
  front(): number;
  frontLead: number;
  close(): void;
  /** The player streams the rest of it instead (the room is past what's converted). */
  toStream(): void;
}

export interface CopyAnswer {
  url: string | null;
  why: string;
  pct: number | null;
  sound?: number | null;
}

export interface CopyStatus {
  state: 'none' | 'partial' | 'done' | 'stale' | 'downloading';
  pct: number | null;
}

/** Whether Download now can do something, and what is in its way or under way. */
export interface NowState {
  readonly can: boolean;
  readonly why: '' | 'off' | 'downloading' | 'waiting' | 'none' | 'streamonly';
}

export interface LocalCopy {
  enabled(): boolean;
  open(): void;
  settingsInto(box: HTMLElement): void;
  /** Until what it returns is called. */
  onChange(heard: () => void): () => void;
  /** Whether a URL is a copy's, and not hls.js's MediaSource. */
  isCopyUrl(url: string): boolean;
  /** Episodes of each show kept ahead (Settings, Shows). */
  ahead(): number;
  /** Nothing downloads here (the dialog sets it). */
  streamOnly(): boolean;
  /** This user's Streaming only for the room came in. */
  prefChanged(): void;
  job(): CopyJob | null;
  /** The room's player starts loading this item. */
  makeWay(id: string): void;
  /** Its Up next list, first = next. */
  setRoomList(items: ListItem[] | null): void;
  status(itemId: string): CopyStatus;
  /** How a listed movie comes: '' until that is known. */
  movieHow(itemId: string): '' | 'refuse' | 'original' | 'convert';
  /** Whether all of a movie is wanted, or what fits. */
  whole(itemId: string): boolean;
  setWhole(itemId: string, on: boolean): void;
  nowState(): NowState;
  downloadNow(): Promise<string | number | null | undefined>;
  /** A movie in pieces, for the room's player; null: not a movie, copies off, can't here. pos: where it starts. */
  roll(itemId: string, o?: { pos?: number }): Promise<RollSession | null>;
  /** Why roll() last gave null (the room's play row). */
  rollWhy(): string;
  /** The sound track (Jellyfin index) roll() would carry, or null. */
  rollSound(itemId: string): Promise<number | null>;
  rollStatus(itemId: string): RollStatus | null;
  /** A movie's pieces are coming in: job() doesn't say. */
  rollBusy(): boolean;
  budget(): number;
  budgetSet(): number;
  usedBytes(): number;
  /** ms: the item's PlaybackInfo source. audio: the sound asked for, if any. early: it isn't on screen yet. */
  copyFor(itemId: string, ms: ItemSource, audio?: number | null, early?: boolean): Promise<CopyAnswer>;
  /** This copy won't decode. */
  copyBad(itemId: string): void;
  /** The sound picked in the player: the show's next copies carry it. `source`: Jellyfin's, with its tracks. */
  soundPick(show: string, source: ItemSource | null | undefined, index: number): void;
  getItem(itemId: string): Promise<Item>;
}

/** What a movie in pieces is opened for: the player, Download now, or ahead (neither). */
export interface RollAs {
  play?: boolean;
  now?: boolean;
  pos?: number;
}

declare global {
  interface Window {
    /** There once local-copy.js is: the room goes on without it. */
    __wpLocalCopy?: LocalCopy;
    /** A download shares the connection with the stream now, or did a moment ago. */
    __wpLcShare?: () => boolean;
  }
}
