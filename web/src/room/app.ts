// What the party room's scripts share on the page (window.__wpRoomApp, R): room.ts makes it, each part puts its own
// functions on it, and R.ready starts the page once the last one has. State any part changes lives on R. A part calls
// the others' functions through R, when it needs them: they are there once the page has started, not as it loads.
import type { RollSession } from '../copies/app.ts';
import type { CodedError } from '../shared/errors.ts';
import type { Item, ItemSource } from '../shared/jellyfin.ts';
import type {
  CopyUser,
  Gif,
  JoinedTimeline,
  OwnGif,
  PageMessage,
  Present,
  ShowWire,
  SubFile,
  Theme,
  TlWaitingOut
} from '../shared/protocol.gen.ts';
import type { Dict } from './dict.ts';
import type { helpers } from './helpers.ts';
import type { Host, Link, SettingsPart } from './host.ts';
import type { Health } from './player-health.ts';
import type { Meta } from './settings.ts';
import type { Left } from './shows.ts';

/** The timeline, as its last frame said (R.TL). */
export type Timeline = JoinedTimeline;

/** Time a player was looked at while it stood still, ms (loading.ts visibleMs keeps it). */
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
  startAt?: number; // where it was asked to start, s
  why?: string; // what this load is for, when it isn't the first
  trigger?: string;
  hidden0?: boolean; // begun in a hidden tab
  early?: string; // made ready while the item before played
  failWhy?: string;
  sound?: number | null; // the track heard, as far as it is known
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

/** This browser's sign-in at Jellyfin (Quick Connect). */
export interface SignIn {
  server?: string;
  user?: string; // its id
  name?: string;
  token: string;
}

/** What any of the parts reads and writes. */
export interface RoomState {
  BASE: string; // the path this server is served under
  JF: string; // Jellyfin as this browser reaches it (config.json jellyfinPublicUrl)
  jfMin: string | undefined; // config.json jellyfinMin: the oldest Jellyfin that works here
  subsyncOn: boolean; // config.json subsync: this server can check subtitles against the sound
  appName: string; // config.json instanceName (the chat panel's title too)
  A: SignIn | null;
  roomId: string | null;
  me: string;
  myName: string; // this viewer's name among `present`
  present: string[]; // who's in the room, by the names shown
  who: Present[]; // the same people
  joined: boolean; // the room has answered (joined) at least once
  offline: boolean; // the socket is gone, until the next joined
  roomMeta: Meta; // (a room with a name is kept until it is deleted)
  gifSearch: boolean; // the server has a GIF search
  streamOnly: boolean | undefined; // this user's choice for this room: undefined until joined
  SHOWS: ShowWire[];
  HOLDERS: CopyUser[]; // the copy-states frame, and when it came
  holdersAt: number;
  suboffsets: Dict<number>; // item -> s
  subfiles: Dict<SubFile>; // item -> the subtitle the room plays synced to the sound (subsync.py)
  showInfo: Dict<Item>; // series id -> item
  TL: Timeline | null;
  P: Player | null; // the player for the current item
  failed: boolean; // it can't play the item: it doesn't count for the room's start gate (tl-player off)
  bitrate: number | null; // measured once per page (or the Quality picked), bits/s
  advanceTo: string | null; // the item the room just moved on to (room-player.js: a listed show follows)
  leftItem: Left | null; // the episode it left for that, until the next one is known
  noteWaiting: Timeline | null; // a load's pop-up waiting for its title
  // what of this rev has been said to the room
  sentReadyRev: number;
  sentEndedRev: number;
  sentNextRev: number;
  waitOn: boolean;
  rewaitAt: number; // when to look again at a player stalled across a reconnect
  playTimer: number | undefined;
  seeking: boolean; // a seek of ours is under way, since seekAt
  seekAt: number;
  holeAt: { item: string; pos: number } | null; // the last hole a load was tried for
  focusAt: number; // when the window last came to the front
  dragging: boolean; // the seek bar
}

/** A button on the stage's message: a link, or something to do. */
export type MsgAction = { label: string } & ({ href: string } | { fn: () => void });

export interface JellyfinAsk {
  method?: string;
  body?: object;
  keepalive?: boolean;
}

/** What room.ts puts on R as it loads, beside the pure helpers: the parts read these as they load. */
export interface RoomCore {
  $: (id: string) => HTMLElement | null;
  /** Says a part is in: the page starts with the last one. */
  ready: (part: string) => void;
  /** To the server; false when the socket didn't take it (a latch on what was said must not outlive such a frame). */
  send: (m: PageMessage) => boolean;
  /** A change of the room's by this viewer: false, and a pop-up, when the room can't be reached. */
  sendChange: (m: PageMessage) => boolean;
  sNow: () => number; // the server's clock, ms
  jf: (path: string, ask?: JellyfinAsk) => Promise<unknown>;
  item: (id: string) => Promise<Item>;
  abs: (path: string) => string;
  withKey: (path: string) => string;
  authHeader: () => string;
  deviceId: () => string;
  signOut: () => void;
  err: (code: string, text?: string) => CodedError;
  /** What the page has to say on the stage; '' takes it away. */
  msg: (text: string, action?: MsgAction) => void;
  status: (text: string) => void;
  playerFailed: (text: string) => void;
  pref: Host['pref'];
  setPref: Host['setPref'];
  setPrefOf: (room: string, key: string, value: string | null) => void;
  freshRoom: (id: string) => void;
  link: () => Link;
  linkSample: Host['linkSample'];
  linkStandIn: () => number;
  stream: ReturnType<Host['stream']>;
  qualityMenu: () => void;
  avEmpty: () => void;
  pickSub: (index: number) => void;
  tel: (op: string, trigger?: string) => void;
  loadScriptOnce: (file: string) => Promise<unknown>;
}

/** What room-sync.ts puts on R. */
export interface RoomSync {
  onTimeline: (tl: Timeline | null, quiet?: boolean) => void;
  onWaiting: (m: TlWaitingOut) => void;
  heardStates: () => void;
  rejoined: () => void;
  tick: () => void;
  notice: (text: string | null, icon?: string) => void;
  statusText: () => string;
  sayHealth: (sent?: boolean) => Health;
  settleLeft: (now: Item | null) => void;
  apply: () => void;
  checkReady: () => void;
  sayStalled: (v: HTMLVideoElement) => void;
  sendEnded: () => void;
  itemEnd: () => number;
  curPos: () => number;
  nextStart: () => number | null;
  startItem: (id: string, resume?: boolean) => void;
  seekRoom: (pos: number) => void;
  togglePlay: (from?: string | Event) => void;
  mediaKey: (op: string) => void;
  playAgain: () => void;
  playNext: () => void;
  cancelNext: () => void;
  pressSkip: () => void;
  skipKey: () => void;
}

/** What the parts still in JavaScript put on R. */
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
  openSettings(part: SettingsPart): void;
  settingsSlot(): HTMLElement | null;
  settingsChanged(): void;
  renderRoomName(): void;
  renderRoomSet(fresh?: boolean): void;
  // room-gifs.js
  renderGifs(gifs?: Gif[]): void;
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

export type RoomApp = RoomState & RoomCore & RoomSync & RoomParts & typeof helpers;

/**
 * R's functions before their parts have loaded. R starts with these, so that it is whole for tsc from the start, and
 * each part writes its own over them. Nothing calls one before R.ready has counted every part in.
 */
export const noParts: RoomSync & RoomParts = {
  onTimeline: missing,
  onWaiting: missing,
  heardStates: missing,
  rejoined: missing,
  tick: missing,
  notice: missing,
  statusText: missing,
  sayHealth: missing,
  settleLeft: missing,
  apply: missing,
  checkReady: missing,
  sayStalled: missing,
  sendEnded: missing,
  itemEnd: missing,
  curPos: missing,
  nextStart: missing,
  startItem: missing,
  seekRoom: missing,
  togglePlay: missing,
  mediaKey: missing,
  playAgain: missing,
  playNext: missing,
  cancelNext: missing,
  pressSkip: missing,
  skipKey: missing,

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
    __wpRoomApp?: RoomApp;
  }
}

/** R, for a part: room.html loads room.js before them all. room.js itself asks for what a test may have replaced. */
export function roomApp(): RoomApp {
  if (!window.__wpRoomApp) throw new Error('room.js is not on this page');
  return window.__wpRoomApp;
}
