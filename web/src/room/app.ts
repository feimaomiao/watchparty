// What the party room's scripts share on the page (window.__wpRoomApp, R): room.ts makes it, each part puts its own
// functions on it, and R.ready starts the page once the last one has. State any part changes lives on R. A part calls
// the others' functions through R, when it needs them: they are there once the page has started, not as it loads.
import type { CopyAnswer, RollSession } from '../copies/app.ts';
import type { Api } from '../home/api.ts';
import type { CodedError } from '../shared/errors.ts';
import type { DeviceProfile, Item, ItemSource } from '../shared/jellyfin.ts';
import type { Search } from '../shows/search.ts';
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
import type { helpers } from './helpers.ts';
import type { Host, Link, SettingsPart } from './host.ts';
import type { Health } from './player-health.ts';
import type { AssRenderer, PgsRenderer } from './player/renderers.ts';
import type { Boost } from './player/volume.ts';
import type { HlsPlayer } from './player/hls.ts';
import type { Look, Meta } from './settings.ts';
import type { Shown } from './shown.ts';
import type { Left } from './shows.ts';
import type { Cue, SyncAnswer } from './subtitles.ts';

/** The timeline, as its last frame said (R.TL). */
export type Timeline = JoinedTimeline;

/** Time a player was looked at while it stood still, ms (loading.ts visibleMs keeps it). */
export interface Seen {
  ms: number;
  at: number;
}

/**
 * What a load asks for. A track is Jellyfin's index, a subtitle -1 for none: those the room asked for, and `start`,
 * where. Then the fallbacks; `why`: why a load with noCopy has none; `trigger`: what asked for this load, for its play
 * row: item, join, track, fallback, retry (one that doesn't say is a reload, never an item start); `tries`: loads of
 * this that took too long before it.
 */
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
/** What a load of the item that is on changes of the one before it (player/load.ts loadAgain): it says why it is there. */
export type Reload = LoadOptions & { trigger: string };

/** The player of the item that is on (R.P): player/load.ts makes it, and it is filled in as the load goes on. */
export interface Player {
  item: string;
  // what was asked
  audioPick: number | null | undefined;
  subPick: number | null | undefined;
  startAt: number; // s
  h264: boolean; // as H.264 alone
  burn: number | null | undefined; // the subtitle Jellyfin draws into the picture
  noDirect: boolean;
  noCopy: boolean;
  trigger: string; // what asked for this load
  tries: number; // loads of this before it that took too long
  // how the load goes
  t0: number;
  hidden0: boolean; // begun in a hidden tab
  loading: boolean;
  stage: 'info' | 'copy' | 'media'; // what it waits for
  meta: boolean; // its <video> knows how long it is
  placed?: boolean; // and has been put where the room is: until then it stands at 0, whatever it was loaded for
  early?: 'info' | 'media'; // made ready while the item before played: its details, or its file too
  srcSet?: string; // the file its <video> was loading already
  why: string; // why it isn't a copy
  failWhy?: string; // what stopped it
  played?: string; // how it went, once its play row is out
  hadPicture?: boolean;
  playT?: number; // its timers
  loadT?: number;
  retryT?: number;
  progress?: number;
  // what plays
  info?: Item;
  show?: string; // the series, or the movie itself: what its choices are kept under
  duration?: number;
  profile?: DeviceProfile; // what Jellyfin was asked with
  ms?: ItemSource;
  psid?: string; // Jellyfin's PlaySessionId
  v?: HTMLVideoElement;
  readyV?: HTMLVideoElement | null; // the one made ready for it, `v` once its questions are answered
  kind: 'hls' | 'file';
  method?: 'DirectPlay' | 'DirectStream' | 'Transcode';
  jf?: boolean; // Jellyfin's own stream
  copy?: boolean; // from this browser's disk, whole or in pieces
  pct?: CopyAnswer['pct'];
  roll?: RollSession | null; // in pieces
  hls?: HlsPlayer;
  abr?: { tp: { t: number; bps: number; shared: boolean }[]; frags: { bytes: number; dur: number; at: number }[] };
  ptsShift?: number; // how late hls.js puts the picture, s, the last time it timed it
  sound?: number | null; // the track heard, as far as it is known
  boost?: Boost | null;
  needGesture?: boolean;
  reported?: boolean; // Jellyfin's session knows of it
  done?: boolean; // the room moved on from it
  stuckFor?: (Seen & { rev: number }) | null;
  holeFor?: Seen | null;
  // its subtitles
  subNow?: number;
  octo?: AssRenderer | null; // what draws ASS
  pgs?: PgsRenderer | null; // and pictures
  cues?: Cue[] | null;
  syncFor?: string | null; // the check against the sound: of which subtitle and sound (none was asked for yet: undefined)
  syncT?: number;
  sync?: SyncAnswer | null;
  syncPrev?: number | null; // the room's offset before Apply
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
  suboffsets: Record<string, number>; // item -> s
  subfiles: Record<string, SubFile>; // item -> the subtitle the room plays synced to the sound (subsync.py)
  TL: Timeline | null;
  P: Player | null; // the player for the current item
  failed: boolean; // it can't play the item: it doesn't count for the room's start gate (tl-player off)
  bitrate: number | null; // measured once per page (or the Quality picked), bits/s
  advanceTo: string | null; // the item the room just moved on to (player/load.ts: a listed show follows)
  leftItem: Left | null; // the episode it left for that, until the next one is known
  noteWaiting: Timeline | null; // a load's pop-up waiting for its title
  // what of this rev has been said to the room (said.ts forgetSaid)
  sentReadyRev: number;
  sentEndedRev: number;
  sentNextRev: number;
  waitOn: boolean;
  playTimer: number | undefined;
  seeking: boolean; // a seek of ours is under way
  shown: Shown; // what room-bar.tsx draws of it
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
  playerBack: () => void;
  pref: Host['pref'];
  setPref: Host['setPref'];
  setPrefOf: (room: string, key: string, value: string | null) => void;
  freshRoom: (id: string) => void;
  link: () => Link;
  linkSample: Host['linkSample'];
  linkStandIn: () => number;
  stream: ReturnType<Host['stream']>;
  search: Search; // "Play something…"
  qualityMenu: () => void;
  pickQuality: (level: string) => void;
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

/** What room-player.ts puts on R. */
export interface RoomPlayer {
  loadItem: (id: string, o?: LoadOptions) => void;
  loadAgain: (p: Player, changes: Reload) => void;
  reloadAt: (t: number, action: string) => void;
  stopItem: () => void;
  dropFrame: () => void;
  copyCheck: () => void;
  aheadTick: () => void;
  dropAhead: () => void;
  usualLoadMs: (p: Player) => number;
  report: (kind: 'Playing' | 'Progress' | 'Stopped', p?: Player | null) => Promise<unknown>;
  renderBar: () => void;
  setSub: (index: number) => void;
  pickSound: (index: number) => void;
  pickSub: (index: number) => void;
  shiftSubs: (by: number) => void;
  applyOffset: () => void;
  applySync: () => void;
  hideSyncChip: () => void;
  renderSubStyle: () => void;
  trySubStyle: (change: Partial<Look>) => void;
  setSubStyle: (change: Partial<Look>) => void;
  dropSubStyle: () => void;
  resetSubStyle: () => void;
  toggleCc: () => void;
  setVolume: (v: number) => void;
  applyVolume: () => void;
  toggleMute: () => void;
  duckTo: (depth: number) => void;
  duckLease: () => void;
  toggleFullscreen: () => void;
}

/** What room-shows.tsx puts on R. */
export interface RoomShows {
  onShows: (list: ShowWire[]) => void;
  renderShows: () => void;
  wireShows: () => void;
  showOf: (key: string) => ShowWire | null;
  advanceShow: (series: string, episode: string, by: number) => void;
  addToList: (id: string, movie: boolean, next?: string | null) => void;
  feedCopies: () => void;
  sendCopyState: () => void;
}

/** What room-info.tsx puts on R. */
export interface RoomInfo {
  renderInfo: () => void;
  /** What the room is doing has changed (who a start waits for, and for how long): the card's one moving line. */
  infoState: () => void;
  infoShown: () => boolean;
  /** The picture plays here: its title card goes. */
  infoPlayed: () => void;
  /** Where the call's cameras go while they have half of the stage. */
  infoSlot: () => HTMLElement | null;
  askItem: (id: string | undefined) => void;
  itemInfo: (id: string | undefined) => Item | null;
  /** The room's home, with what is on in a small window: false when there is nothing to leave for it. */
  goHome: () => boolean;
  /** Back to the picture; false: it was there. */
  leaveHome: () => boolean;
}

/** What room-home.tsx puts on R. */
export interface RoomHome {
  /** The homepage, or a room's menu: once this browser is signed in. */
  startHome: () => void;
  startRoomNav: () => void;
  openSettings: (part?: SettingsPart) => void;
  closeSettings: () => void;
  /** Where the chat's own parts of Settings go. */
  settingsSlot: () => HTMLElement | null;
  /** A part came or went. */
  settingsChanged: () => void;
  renderRoomName: () => void;
  /** Settings, This room, as the room is now; `fresh`: it is only just up. */
  renderRoomSet: (fresh?: boolean) => void;
  isAdmin: () => Promise<boolean>;
  roomsApi: Api;
}

/** What room-gifs.tsx and room-colors.tsx put on R. */
export interface RoomParts {
  // room-gifs.tsx
  renderGifs(gifs?: Gif[]): void;
  renderMyGifs(gifs: OwnGif[]): void;
  gifForm(box: HTMLElement, mine: boolean, done: (gif: object | null) => void): void;
  // room-colors.tsx
  showTheme(theme: Theme | null | undefined): void;
  resetTheme(): void;
  /** One being picked, on this page only; undefined: no longer. */
  previewTheme(theme: Theme | null | undefined): void;
  keptColors(theme: Theme | null | undefined): string | null;
}

export type RoomApp = RoomState &
  RoomCore &
  RoomSync &
  RoomPlayer &
  RoomShows &
  RoomHome &
  RoomInfo &
  RoomParts &
  typeof helpers;

declare global {
  interface Window {
    /** /config.json, asked for by room.html before the scripts are there. */
    __wpConfigP?: Promise<unknown>;
    __wpRoomApp?: RoomApp;
  }
  interface WindowEventMap {
    /** Settings opened, shut, or at another part (home/sheets.ts). */
    'wp-settings': CustomEvent<{ open: boolean; part: string }>;
  }
}

/** R, for a part: room.html loads room.js before them all. room.js itself asks for what a test may have replaced. */
export function roomApp(): RoomApp {
  if (!window.__wpRoomApp) throw new Error('room.js is not on this page');
  return window.__wpRoomApp;
}
