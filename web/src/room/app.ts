// What the party room's scripts share on the page (window.__wpRoomApp, R): room.js makes it, each part puts its own
// functions on it, and R.ready starts the page once the last one has. Here is what room.js and room-sync.js use that
// is not theirs: the player as the parts see it, and what the parts still in JavaScript put there. The rest is
// written in those two; whoever moves them types it, and declares window.__wpRoomApp of both.
import type { RollSession } from '../copies/app.ts';
import type { Item, ItemSource } from '../shared/jellyfin.ts';
import type { Gif, OwnGif, ShowWire, Theme, TimelineOut } from '../shared/protocol.gen.ts';

/** The timeline, as its last frame said (R.TL). */
export type Timeline = Omit<TimelineOut, 'type'>;

/** Time a player was looked at while it stood still, ms (room.js visibleMs keeps it). */
export interface Seen {
  ms: number;
  at: number;
}

/** What a load asks for: room-player.js says what each means. A track is Jellyfin's index, a subtitle -1 for none. */
export interface LoadOptions {
  audio?: number | null;
  sub?: number | null;
  start?: number;
  h264?: boolean;
  burn?: number | null;
  noDirect?: boolean;
  noCopy?: boolean;
  why?: string;
  trigger?: string;
  tries?: number;
}

/** The player of the item that is on (R.P). room-player.js makes it, and fills it in as the load goes on. */
export interface Player {
  item: string;
  loading: boolean;
  meta: boolean; // its <video> knows how long it is
  kind: 'hls' | 'file';
  t0: number;
  tries: number;
  audioPick?: number | null;
  subPick?: number | null;
  burn?: number | null;
  subNow?: number;
  h264?: boolean; // asked for as H.264 alone
  v?: HTMLVideoElement;
  info?: Item;
  show?: string; // the series, or the movie itself: what its choices are kept under
  ms?: ItemSource;
  duration?: number;
  method?: 'DirectPlay' | 'DirectStream' | 'Transcode';
  jf?: boolean; // Jellyfin's own stream
  copy?: boolean; // from this browser's disk, whole or in pieces
  roll?: RollSession | null; // in pieces
  abr?: { tp: { t: number; bps: number; shared: boolean }[]; frags: { bytes: number; dur: number; at: number }[] };
  ptsShift?: number;
  needGesture?: boolean;
  hadPicture?: boolean;
  reported?: boolean;
  done?: boolean;
  octo?: object | null; // the ASS subtitles' renderer
  pgs?: object | null; // the picture subtitles'
  cues?: { start: number; end: number; text: string }[] | null;
  stuckFor?: (Seen & { rev: number }) | null;
  holeFor?: Seen | null;
}

/** What the parts put on R. */
export interface RoomParts {
  // room-player.js
  loadItem(id: string, o?: LoadOptions): void;
  reloadAt(t: number, action: string): void;
  stopItem(): void;
  dropFrame(): void;
  copyCheck(): void;
  aheadTick(): void;
  dropAhead(): void;
  usualLoadMs(p: Player): number;
  report(kind: 'Playing' | 'Progress' | 'Stopped', p?: Player): Promise<unknown>;
  renderBar(): void;
  setSub(index: number): void;
  subOffset(): number;
  applyOffset(): void;
  applySync(): void;
  hideSyncChip(): void;
  renderSubStyle(): void;
  wireSubStyle(): void;
  toggleCc(): void;
  setVolume(v: number): void;
  applyVolume(): void;
  toggleMute(): void;
  duckTo(depth: number): void;
  duckLease(): void;
  toggleFullscreen(): void;
  // room-info.js
  renderInfo(): void;
  infoState(): void;
  infoShown(): boolean;
  infoSlot(): HTMLElement | null;
  askItem(id: string | undefined): void;
  itemInfo(id: string | undefined): Item | null;
  goHome(): boolean;
  leaveHome(): boolean;
  // room-shows.js
  onShows(list: ShowWire[]): void;
  renderShows(): void;
  wireShows(): void;
  showOf(key: string): ShowWire | null;
  advanceShow(series: string, episode: string, by: number): void;
  addToList(id: string, movie: boolean, next?: string | null): void;
  feedCopies(): void;
  sendCopyState(): void;
  // room-home.js
  startHome(): void;
  startRoomNav(): void;
  openSettings(part: string): void;
  settingsSlot(): HTMLElement | null;
  settingsChanged(): void;
  renderRoomName(): void;
  renderRoomSet(fresh?: boolean): void;
  // room-gifs.js
  renderGifs(gifs: Gif[]): void;
  renderMyGifs(gifs: OwnGif[]): void;
  gifForm(box: HTMLElement, mine: boolean, done: (gif: object | null) => void): void;
  // room-colors.js
  showTheme(theme: Theme | null | undefined): void;
  resetTheme(): void;
  keptColors(theme: Theme | null | undefined): string | null;
}

const missing = (): never => {
  throw new Error('a part of the room has not loaded');
};

/**
 * R's functions before their parts have loaded. R starts with these, so that it is whole for tsc from the start, and
 * each part writes its own over them. Nothing calls one before R.ready has counted every part in.
 */
export const noParts: RoomParts = {
  loadItem: missing,
  reloadAt: missing,
  stopItem: missing,
  dropFrame: missing,
  copyCheck: missing,
  aheadTick: missing,
  dropAhead: missing,
  usualLoadMs: missing,
  report: missing,
  renderBar: missing,
  setSub: missing,
  subOffset: missing,
  applyOffset: missing,
  applySync: missing,
  hideSyncChip: missing,
  renderSubStyle: missing,
  wireSubStyle: missing,
  toggleCc: missing,
  setVolume: missing,
  applyVolume: missing,
  toggleMute: missing,
  duckTo: missing,
  duckLease: missing,
  toggleFullscreen: missing,
  renderInfo: missing,
  infoState: missing,
  infoShown: missing,
  infoSlot: missing,
  askItem: missing,
  itemInfo: missing,
  goHome: missing,
  leaveHome: missing,
  onShows: missing,
  renderShows: missing,
  wireShows: missing,
  showOf: missing,
  advanceShow: missing,
  addToList: missing,
  feedCopies: missing,
  sendCopyState: missing,
  startHome: missing,
  startRoomNav: missing,
  openSettings: missing,
  settingsSlot: missing,
  settingsChanged: missing,
  renderRoomName: missing,
  renderRoomSet: missing,
  renderGifs: missing,
  renderMyGifs: missing,
  gifForm: missing,
  showTheme: missing,
  resetTheme: missing,
  keptColors: missing
};

declare global {
  interface Window {
    /** /config.json, asked for by room.html before the scripts are there. */
    __wpConfigP?: Promise<unknown>;
  }
}
