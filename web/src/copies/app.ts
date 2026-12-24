// The party copies on the page (window.__wpLocalCopy, local-copy.js), as far as a script in TypeScript asks them. The
// JavaScript beside them uses more: what isn't here has no reader that tsc sees.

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
  need?: number; // bytes, of the one that is open
}

/** How a movie in pieces is doing. */
export interface RollInfo {
  aheadS: number; // seconds on disk past the room
  done: boolean; // the server has converted all of it
}

/** A movie in pieces as the player holds it (R.P.roll). */
export interface RollSession {
  info(): RollInfo;
  done(): boolean;
}

export interface LocalCopy {
  isCopyUrl(url: string): boolean;
  job(): CopyJob | null;
  /** A movie's pieces are coming in: job() doesn't say. */
  rollBusy(): boolean;
  rollStatus(itemId: string): RollStatus | null;
  onChange(heard: () => void): void;
  /** This user's Streaming only for the room came in. */
  prefChanged(): void;
  /** The sound picked in the player: the show's next copies carry it. `source`: Jellyfin's, with its tracks. */
  soundPick(show: string, source: unknown, index: number): void;
}

/**
 * What local-copy.js and its two parts share (window.__wpLocalCopyApp, LC): the first makes it, each part adds its own
 * once it has loaded. Here is what the dialog, still in JavaScript, puts there; the rest is for the port of the other
 * two to write down, state (`st`, `share`) included.
 */
export interface CopiesApp {
  parts?: { dialog?: boolean; roll?: boolean }; // which have loaded
  dlg?: HTMLElement | null; // the manager, while it is open
  openManager?(): void;
  renderManager?(): void;
  settingsInto?(box: HTMLElement): void;
}

declare global {
  interface Window {
    __wpLocalCopyApp?: CopiesApp;
    /** There once local-copy.js is: the room goes on without it. */
    __wpLocalCopy?: LocalCopy;
    /** A download shares the connection with the stream now, or did a moment ago. */
    __wpLcShare?: () => boolean;
  }
}
