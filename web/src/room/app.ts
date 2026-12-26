import type { CopyAnswer, RollSession } from '../copies/app.ts';
import type { keptColors, themeColors } from '../colors/math.ts';
import type { Api } from '../home/api.ts';
import type { Ask } from '../ui/ask.ts';
import type { DeviceProfile, Item, ItemSource } from '../shared/jellyfin.ts';
import type { SignIn } from '../shared/sign-in.ts';
import type { CMD_VIA } from '../shared/limits.gen.ts';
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
import type { TelOp } from '../telemetry/tel.ts';

export type Timeline = JoinedTimeline;

export interface Seen {
  ms: number;
  at: number;
}

export interface Wanted {
  audio?: number | null;
  sub?: number | null;
  burn?: number | null;
  start?: number;
}
export interface Fallbacks {
  h264?: boolean;
  noDirect?: boolean;
  noCopy?: boolean;
  why?: string;
  tries?: number;
}
export interface LoadOptions extends Wanted, Fallbacks {
  trigger?: string;
}
export type Reload =
  | ({ kind: 'pick' } & Pick<Wanted, 'audio' | 'sub' | 'burn'>)
  | ({ kind: 'fallback' } & Fallbacks)
  | ({ kind: 'retry' } & Pick<Fallbacks, 'noCopy' | 'why'>)
  | { kind: 'again'; trigger: string; start?: number; tries?: number };
export type CmdVia = (typeof CMD_VIA)[number];

export interface Player {
  item: string;
  audioPick: number | null | undefined;
  subPick: number | null | undefined;
  startAt: number;
  h264: boolean;
  burn: number | null | undefined;
  noDirect: boolean;
  noCopy: boolean;
  trigger: string;
  tries: number;
  t0: number;
  hidden0: boolean;
  loading: boolean;
  stage: 'info' | 'copy' | 'media';
  meta: boolean;
  placed: boolean;
  early?: 'info' | 'media';
  srcSet?: string;
  why: string;
  failWhy?: string;
  played?: string;
  hadPicture?: boolean;
  playT?: number;
  loadT?: number;
  retryT?: number;
  progress?: number;
  info?: Item;
  show?: string;
  duration?: number;
  profile?: DeviceProfile;
  ms?: ItemSource;
  psid?: string;
  v?: HTMLVideoElement;
  readyV?: HTMLVideoElement | null;
  kind: 'hls' | 'file';
  method?: 'DirectPlay' | 'DirectStream' | 'Transcode';
  jf?: boolean;
  copy?: boolean;
  pct?: CopyAnswer['pct'];
  roll?: RollSession | null;
  hls?: HlsPlayer;
  abr?: { tp: { t: number; bps: number; shared: boolean }[]; frags: { bytes: number; dur: number; at: number }[] };
  ptsShift?: number;
  sound?: number | null;
  boost?: Boost | null;
  needGesture?: boolean;
  reported?: boolean;
  done?: boolean;
  stuckFor?: (Seen & { rev: number }) | null;
  holeFor?: Seen | null;
  heldFor?: Seen | null;
  subNow?: number;
  octo?: AssRenderer | null;
  pgs?: PgsRenderer | null;
  cues?: Cue[] | null;
  syncFor?: string;
  syncT?: number;
  sync?: SyncAnswer | null;
  syncPrev?: number | null;
}

export interface RoomState {
  BASE: string;
  JF: string;
  jfMin: string | undefined;
  subsyncOn: boolean;
  appName: string;
  A: SignIn | null;
  roomId: string | null;
  me: string;
  myName: string;
  present: string[];
  who: Present[];
  joined: boolean;
  offline: boolean;
  fresh: boolean;
  shut: { readonly name: string; readonly by: string } | null;
  roomMeta: Meta;
  gifSearch: boolean;
  streamOnly: boolean | undefined;
  SHOWS: ShowWire[];
  HOLDERS: CopyUser[];
  holdersAt: number;
  suboffsets: Record<string, number>;
  subfiles: Record<string, SubFile>;
  TL: Timeline | null;
  P: Player | null;
  failed: boolean;
  bitrate: number | null;
  advanceTo: string | null;
  leftItem: Left | null;
  noteWaiting: Timeline | null;
  sentReadyRev: number;
  sentEndedRev: number;
  sentNextRev: number;
  waitOn: boolean;
  playTimer: number | undefined;
  seeking: boolean;
  shown: Shown;
}

export interface MsgAction {
  readonly label: string;
  readonly fn: () => void;
}

export interface JellyfinAsk {
  method?: string;
  body?: object;
  keepalive?: boolean;
}

export interface RoomCore {
  send: (m: PageMessage) => boolean;
  sendChange: (m: PageMessage) => boolean;
  sNow: () => number;
  jf: (path: string, ask?: JellyfinAsk) => Promise<unknown>;
  item: (id: string) => Promise<Item>;
  signOut: () => void;
  pref: Host['pref'];
  setPref: Host['setPref'];
  setPrefOf: (room: string, key: string, value: string | null) => void;
  startSettingsEmpty: (room: string) => void;
  link: () => Link;
  linkSample: Host['linkSample'];
  linkStandIn: () => number;
  stream: ReturnType<Host['stream']>;
  search: Search;
  qualityMenu: () => void;
  pickQuality: (level: string) => void;
  tel: (op: TelOp, trigger?: string) => void;
}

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
  togglePlay: (from?: CmdVia | Event) => void;
  mediaKey: (op: string) => void;
  playAgain: () => void;
  playNext: () => void;
  cancelNext: () => void;
  pressSkip: () => void;
  skipKey: () => void;
}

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

export interface RoomInfo {
  renderInfo: () => void;
  infoState: () => void;
  infoShown: () => boolean;
  infoPlayed: () => void;
  infoSlot: () => HTMLElement | null;
  askItem: (id: string | undefined) => void;
  itemInfo: (id: string | undefined) => Item | null;
  goHome: () => boolean;
  leaveHome: () => boolean;
}

export interface RoomHome {
  startHome: () => void;
  startRoomNav: () => void;
  openSettings: (part?: SettingsPart) => void;
  closeSettings: () => void;
  settingsSlot: () => HTMLElement | null;
  settingsChanged: () => void;
  renderRoomName: () => void;
  renderRoomSet: (fresh?: boolean) => void;
  isAdmin: () => Promise<boolean>;
  roomsApi: Api;
  sure: Ask['sure'];
}

export interface RoomGifs {
  renderGifs: (gifs?: readonly Gif[]) => void;
  renderMyGifs: (gifs?: readonly OwnGif[]) => void;
  gifForm: (box: HTMLElement, mine: boolean, done: (gif: object | null) => void) => void;
}

export interface RoomColors {
  showTheme: (theme: Theme | null | undefined) => void;
  resetTheme: () => void;
  previewTheme: (theme: Theme | null | undefined) => void;
  keptColors: typeof keptColors;
  themeColors: typeof themeColors;
}

export interface Part<On> {
  readonly on: On;
  readonly draw: () => void;
}

export type RoomApp = RoomState &
  RoomCore &
  RoomSync &
  RoomPlayer &
  RoomShows &
  RoomHome &
  RoomInfo &
  RoomGifs &
  RoomColors &
  typeof helpers;

declare global {
  interface Window {
    __wpConfigP?: Promise<unknown>;
    __wpRoomApp?: RoomApp;
  }
  interface WindowEventMap {
    /** Settings opened, shut, or at another part (home/sheets.ts). */
    'wp-settings': CustomEvent<{ open: boolean; part: string }>;
  }
}
