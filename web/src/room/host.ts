// The party room's page, for the scripts beside it (window.__wpHost, made in page-host.ts): room.js sets it before any
// of them loads, and they read it when they need it, never as they load.
import type { Item } from '../shared/jellyfin.ts';

/** The connection to the server, as this browser measured it: bits/s, 0 where nothing was. */
export interface Link {
  usual: number; // the median of the last 30 days
  now: number; // the last minutes'
  n: number; // samples
  fits: number; // the quality level `usual` carries
  auto: number; // and the one a copy is made in
}

/** What the page says a <video> is, where its src can't: a movie in pieces is hls.js on a blob. */
export interface Source {
  kind: 'pieces';
  hereS: number; // seconds on disk past the playhead
  end: number; // the item's
}

/** What's on, as far as it is known yet. */
export interface NowItem {
  Id: string;
  Name?: string;
  SeriesName?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
}

/** The overlay's socket, a channel on the room's own: what it uses of a WebSocket. */
export interface Channel {
  readyState: number;
  onopen: ((e: object) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: object) => void) | null;
  onerror: ((e: object) => void) | null;
  send(data: string): void;
  close(): void;
}

export type SettingsPart = 'chat' | 'call' | 'devices' | 'downloads' | 'room' | 'shows' | 'you';

export interface Host {
  /** The server's /config.json, as it came: whoever reads it checks it. */
  config(): Promise<unknown>;
  group(): string; // 'room:<id>'
  /** Who is signed in to Jellyfin: null before anybody is. */
  user(): string | null | undefined;
  userId(): string | null | undefined;
  token(): string | null | undefined;
  deviceId(): string;
  /** A Jellyfin path's whole address. */
  jellyfinUrl(path: string): string;
  item(id: string): Promise<Item>;
  nowItem(): NowItem | null;
  source(v: HTMLVideoElement): Source | null;
  pause(): void;
  /** What the stream gets and what it needs, bits/s: null while that isn't known. */
  stream(): { pipeBps(): number | null; contentBps(): number | null };
  /** Whether a setting is the room's own, in this browser. */
  roomSetting(key: string): boolean;
  pref(key: string, otherwise: string): string;
  pref(key: string, otherwise: null): string | null;
  setPref(key: string, value: string | null): void;
  /** This user's choice for this room: undefined until the room has said it. */
  streamOnly(): boolean | undefined;
  setStreamOnly(on: boolean): void;
  settingsSlot(): HTMLElement | null;
  openSettings(part: SettingsPart): void;
  settingsChanged(): void;
  /** The form that adds a GIF, drawn into `box`; `done` hears the GIF, or null when it's given up. */
  gifForm(box: HTMLElement, mine: boolean, done: (gif: object | null) => void): void;
  callSlot(): HTMLElement | null;
  infoUp(): boolean;
  picture(): HTMLElement | null;
  duckOn(): boolean;
  /** The movie this far down, 0..1. */
  duck(depth: number): void;
  socket(): Channel;
  link(): Link;
  linkSample(bps: number, src: 'copy' | 'pieces' | 'test'): void;
  levels(): number[];
}

declare global {
  interface Window {
    __wpHost?: Host;
  }
}

/** The page. Every script beside room.js loads after it is there; a page without one has no room. */
export function host(): Host {
  if (!window.__wpHost) throw new Error('no room on this page');
  return window.__wpHost;
}
