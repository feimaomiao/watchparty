// What the copies' scripts share on the page, and what the rest of it asks of them.
import type { HlsLoaders } from './pieces/read.ts';
import type { ItemSource, Item } from '../shared/jellyfin.ts';
import type { Core } from './core.ts';
import type { RollRecord } from './index-file.ts';

/** An item of the room's Up next list. pos: where the room is in a movie, s. */
export type ListItem = Item & { pos?: number };

/** The download under way. */
export interface CopyJob {
  itemId: string;
  name: string;
  pct: number | null; // null: how big it gets isn't known
  text: string;
  share: boolean; // alongside a stream
  mode: 'tail' | 'mid' | null; // how, when it is
}

/** What this browser has of a movie of the list, in pieces. */
export interface RollStatus {
  held: number; // bytes
  aheadS: number;
  open: boolean;
  fetching: boolean;
  size: number;
  need: number; // bytes all of it takes
  nofit: boolean; // more than it may take, so not all of it comes
  all: boolean;
}

/** How a movie in pieces is doing. */
export interface RollInfo {
  item: string;
  aheadS: number; // seconds on disk past the room
  link: number; // bytes/s the connection brings
  held: number; // bytes
  budget: number;
  frontS: number; // seconds the server has converted, Infinity for all
  done: boolean; // the server has converted all of it
  fetching: boolean;
  speed: number;
  owner: boolean; // this tab fetches it (another one may)
  last: { i: number; bytes: number; ms: number; paced: boolean; lim: number; link: number; ahead0: number } | null;
  win: { at: number; from: number; to: number; want: number[]; missing: number; bursting: boolean } | null;
}

/** A movie in pieces as the player holds it (R.P.roll). */
export interface RollSession {
  itemId: string;
  loaders(): HlsLoaders;
  url: string;
  /** Where the room is. */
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

/** What the room's player plays of an item. */
export interface CopyAnswer {
  url: string | null; // of a whole copy here
  why: string; // the `reason` of its play row, when there's none
  pct: number | null; // how much of a copy is here
  sound?: number | null; // the track it sounds like, when that is known
}

export interface CopyStatus {
  state: 'none' | 'partial' | 'done' | 'stale' | 'downloading';
  pct: number | null;
}

/** window.__wpLocalCopy: what the room's scripts ask. */
export interface LocalCopy {
  enabled(): boolean;
  /** The manager. */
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
  nowState(): { can: boolean; why: string };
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

/** What the two parts put on LC, once each has loaded. */
export interface Parts {
  parts?: { dialog?: boolean; roll?: boolean };
  // the dialog's (local-copy-dialog.js)
  dlg?: HTMLElement | null; // the manager, while it is open
  openManager?(): void;
  renderManager?(): void;
  settingsInto?(box: HTMLElement): void;
  // the movies in pieces' (local-copy-roll.ts)
  rollOpen?(itemId: string, o: RollAs): Promise<RollSession | null>;
  rollWhy?: string;
  /** Downloads a movie of the list ahead; true while one is coming in. */
  rollPrefetch?(item: Item, pos: number): boolean;
  /** Download now: null, or the code of what stopped it. */
  rollNow?(item: Item, pos: number): Promise<string | number | null>;
  /** What was wanted of it came in lately. */
  rollFilled?(id: string): boolean;
  /** What was tried is tried again (all of them, or that movie). */
  rollForget?(id?: string): void;
  rollSettle?(id: string): Promise<void>;
  /** The server has no room to keep its conversion. */
  rollNoCache?(id: string): boolean;
  /** The movie the player has. */
  rollPlaying?(): string | null;
  /** The movie coming in without the player. */
  rollFill?(): { itemId: string; now: boolean } | null;
  rollStatus?(itemId: string): RollStatus | null;
  rollRemove?(itemId: string): Promise<void>;
  rollBusy?(): boolean;
  rollYield?(): boolean;
  /** The record this tab writes to. */
  liveRoll?(): RollRecord | null;
}

/**
 * window.__wpLocalCopyApp, LC: local-copy.ts makes it, with what core.ts lists, and each part adds its own. A part may
 * be of another build than the core (a page that was open through an update), so a name on it is there to stay.
 */
export type CopiesApp = Parts & Core;

declare global {
  interface Window {
    __wpLocalCopyApp?: CopiesApp;
    /** There once local-copy.js is: the room goes on without it. */
    __wpLocalCopy?: LocalCopy;
    /** A download shares the connection with the stream now, or did a moment ago. */
    __wpLcShare?: () => boolean;
    /** For the end-to-end scripts. */
    __WP_LC_TEST__?: Pick<Core, 'st' | 'share'>;
  }
}
