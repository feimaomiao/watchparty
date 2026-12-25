// Made by tests/gen_protocol.py from watchparty/messages.py. Not edited: change the server's file, then run
//   node tests/toolchain.ts run tests/gen_protocol.py

/**
 * The first message, and only that.
 *
 * back: how a reconnecting page lost its last socket (wire.back_note), play: where its player is
 * (wire.clean_play).
 */
export interface HelloIn {
  type: 'hello';
  groupId: string;
  user: string;
  token?: string;
  player?: boolean;
  back?: object;
  play?: object;
}

export type PageMessage =
  | MsgIn
  | ReactIn
  | NickIn
  | ColorIn
  | TypingIn
  | StickerIn
  | UnstickerIn
  | SuboffsetIn
  | SubfileIn
  | ClockIn
  | RoomMetaIn
  | ShowsIn
  | CopyPrefIn
  | CopyStateIn
  | TlPlayerIn
  | TimelineIn
  | CallIn
  | PhotoIn
  | CallStatsIn
  | CallEventIn;

/** gif: the one it carries (chat/gifs.py attach), which is then all there is. */
export interface MsgIn {
  type: 'msg';
  text?: string;
  gif?: Attached;
  item?: string;
  replyTo?: string;
}

export type Attached = MineAttached | KlipyAttached;

/** One of the sender's own (GET /profile-gifs/<id>.<ext>). */
export interface MineAttached {
  name: string;
  id: string;
  ext: string;
  w: number;
  h: number;
  kind: 'mine';
}

/**
 * One picked in the GIF search (room/gifsearch.py).
 *
 * Every page loads `url` from KLIPY itself: its rules forbid this server to fetch or keep the picture.
 */
export interface KlipyAttached {
  kind: 'klipy';
  id: string;
  url: string;
  w: number;
  h: number;
  name: string;
}

export interface ReactIn {
  type: 'react';
  id: string;
  emoji: string;
}

export interface NickIn {
  type: 'nick';
  nick: string;
}

export interface ColorIn {
  type: 'color';
  color: string;
}

export interface TypingIn {
  type: 'typing';
  state: boolean;
}

export interface StickerIn {
  type: 'sticker';
  e?: string;
  gif?: Attached;
  x: number;
  y: number;
  s: number;
}

export interface UnstickerIn {
  type: 'unsticker';
  id: string;
}

export interface SuboffsetIn {
  type: 'suboffset';
  item: string;
  s: number;
}

/** key None: Jellyfin's own subtitle again. */
export interface SubfileIn {
  type: 'subfile';
  item: string;
  sub?: number;
  key: string | null;
  fmt?: string;
}

export interface ClockIn {
  type: 'clock';
  c: number;
}

/** A change in Settings, This room or Shows: only what is there changes (party.edit_meta). */
export interface RoomMetaIn {
  type: 'room-meta';
  name?: string;
  access?: string;
  allowed?: string[];
  dropPause?: boolean;
  duck?: object;
  emoteSets?: string[];
  gifFilter?: string;
  subStyle?: object | null;
  theme?: object | null;
  shows?: unknown[];
}

export interface ShowsIn {
  type: 'shows';
  op: string;
  series?: string;
  next?: string | null;
  movie?: string;
}

export interface CopyPrefIn {
  type: 'copy-pref';
  streamOnly: boolean;
}

export interface CopyStateIn {
  type: 'copy-state';
  item: string;
  mode: string;
  ahead: number;
  held: number;
  budget: number;
  state: string;
  eta: number | null;
}

export interface TlPlayerIn {
  type: 'tl-player';
  on: boolean;
}

export type TimelineIn = TlLoadIn | TlCmdIn | TlReadyIn | TlWaitIn | TlEndedIn | TlNextIn;

export interface TlLoadIn {
  type: 'tl-load';
  item: string;
  pos: number;
  audio?: number;
  sub?: number;
  queue: string[];
  play: boolean;
}

/** via: what was pressed, for the log. */
export interface TlCmdIn {
  type: 'tl-cmd';
  op: string;
  pos?: number;
  rev?: number;
  via?: string;
}

export interface TlReadyIn {
  type: 'tl-ready';
  rev: number;
}

export interface TlWaitIn {
  type: 'tl-wait';
  rev: number;
  on: boolean;
}

export interface TlEndedIn {
  type: 'tl-ended';
  rev: number;
}

export interface TlNextIn {
  type: 'tl-next';
  op: string;
  item: string;
  rev: number;
  pos?: number;
}

export type CallIn = CallJoinIn | CallLeaveIn | CallMediaIn | CallPureIn | RtcIn;

/** resume: back in a call it was in, pure: which was in pure mode. */
export interface CallJoinIn {
  type: 'call-join';
  id?: string;
  cam: boolean;
  mic: boolean;
  photos: boolean;
  resume?: boolean;
  pure?: boolean;
}

export interface CallLeaveIn {
  type: 'call-leave';
}

export interface CallMediaIn {
  type: 'call-media';
  cam: boolean;
  mic: boolean;
  photos: boolean;
}

/** paused: switching to it paused the room's playback. */
export interface CallPureIn {
  type: 'call-pure';
  on: boolean;
  paused: boolean;
}

/** data: the pages' own, passed on as it is. */
export interface RtcIn {
  type: 'rtc';
  to: string;
  kind: string;
  data: unknown;
}

export type PhotoIn = PhotoReqIn | PhotoPartIn | PhotoEndIn | PhotoNoIn;

export interface PhotoReqIn {
  type: 'call-photo-req';
  to: string;
  rid: string;
  p2p?: boolean;
}

export interface PhotoPartIn {
  type: 'call-photo-part';
  rid: string;
  seq: number;
  data: string;
}

export interface PhotoEndIn {
  type: 'call-photo-end';
  rid: string;
  w: number;
  h: number;
  p2p?: boolean;
}

export interface PhotoNoIn {
  type: 'call-photo-no';
  rid: string;
  reason: string;
}

export interface CallStatsIn {
  type: 'call-stats';
  data: object;
}

export interface CallEventIn {
  type: 'call-event';
  data: object;
}

export type ServerMessage =
  | JoinedOut
  | ErrorOut
  | MsgOut
  | ReactOut
  | ProfileOut
  | PresentOut
  | TypingOut
  | EmotesOut
  | StickerOut
  | UnstickerOut
  | StickerNoOut
  | GifsOut
  | MyGifsOut
  | GifGoneOut
  | GifSearchOut
  | SuboffsetOut
  | SubfileOut
  | ClockOut
  | RoomMetaOut
  | RoomDeletedOut
  | ShowsOut
  | CopyPrefOut
  | CopyStatesOut
  | TimelineOut
  | TlWaitingOut
  | CallStateOut
  | CallOkOut
  | CallErrorOut
  | RtcOut
  | PhotoReqOut
  | PhotoPartOut
  | PhotoEndOut
  | PhotoNoOut;

/**
 * The answer to a hello: the room as it is.
 *
 * present: the names of `who`, for a page from before it. pics: {user: picture id} of the history's
 * writers. goneGifs: the ids of personal GIFs shown here that are in nobody's set any more. gifSearch: the
 * search key's id, None without a search. fresh: no room had this id, so this hello made one (a mistyped
 * link, or one whose room is gone). now: the server's clock, in ms.
 */
export interface JoinedOut {
  type: 'joined';
  room: string;
  you: string;
  nick: string;
  color: string;
  history: HistoryWire[];
  present: string[];
  who: Present[];
  pics: Record<string, string>;
  reactionSet: string[];
  emoteRev: number;
  build: string;
  call: CallView;
  stickers: StickerWire[];
  suboffsets: Record<string, number>;
  subfiles: Record<string, SubFile>;
  timeline: JoinedTimeline;
  meta: RoomMeta;
  shows: ShowWire[];
  gifs: Gif[];
  myGifs: OwnGif[];
  goneGifs: string[];
  gifSearch: string | null;
  streamOnly: boolean;
  fresh: boolean;
  now: number;
}

export interface HistoryWire {
  id: string;
  user: string;
  text: string;
  nick: string;
  item: string;
  color: string;
  replyTo: Reply | null;
  ts: number;
  reactions: Record<string, string[]>;
  gif?: Attached;
}

/** The quote a reply carries, frozen when it was sent. */
export interface Reply {
  id: string;
  user: string;
  nick: string;
  color: string;
  text: string;
  gif?: boolean;
}

/** Someone here. pic: the id of their account picture, "" for none. */
export interface Present {
  user: string;
  name: string;
  pic: string;
}

/** A room's call. pureBy: who switched it to pure mode. */
export interface CallView {
  members: MemberView[];
  pure: boolean;
  pureBy: string;
  purePaused: boolean;
}

export interface MemberView {
  id: string;
  user: string;
  nick: string;
  cam: boolean;
  mic: boolean;
  grace: boolean;
  photos: boolean;
}

export interface StickerWire {
  id: string;
  e: string;
  x: number;
  y: number;
  s: number;
  user: string;
  nick: string;
  color: string;
  ttl_ms: number;
  gif?: Attached;
}

/** A subtitle the room plays from its synced copy. key: its file's (subsync.py). */
export interface SubFile {
  sub: number;
  key: string;
  fmt: string;
}

export interface JoinedTimeline {
  item: string | null;
  pos: number;
  at: number;
  phase: Phase;
  rev: number;
  posRev: number;
  by: string;
  byNick: string;
  why: string;
  audio: number | null;
  sub: number | null;
  queue: string[];
  nextAt: number | null;
  stay: string;
  again?: boolean;
  waitingFor: Waiting[];
}

export type Phase = 'idle' | 'loading' | 'starting' | 'playing' | 'paused' | 'waiting';

/** Someone, by the name shown. */
export interface Waiting {
  user: string;
  name: string;
}

/** A room's settings, each only when set (room_meta). */
export interface RoomMeta {
  name?: string;
  by?: string;
  created?: number;
  access?: 'list';
  allowed?: string[];
  dropPause?: boolean;
  duck?: Duck;
  emoteSets?: string[];
  gifFilter?: 'high' | 'low' | 'off';
  subStyle?: SubStyle;
  theme?: Theme;
}

export interface Duck {
  on: boolean;
  db: number;
}

export interface SubStyle {
  font?: string;
  size?: number;
  color?: string;
  bg?: string;
  opacity?: number;
  pos?: number;
}

/** A room's colors, each only when picked (clean_theme). */
export interface Theme {
  accent?: string;
  bg?: string;
}

/** As frames and history.json carry it (shows_wire): a show has its nextAt too. */
export interface ShowWire {
  series?: string;
  next?: string | null;
  movie?: string;
  by: string;
  nextAt?: number;
}

/** A room's. by: who added it. */
export interface Gif {
  name: string;
  id: string;
  ext: string;
  w: number;
  h: number;
  size: number;
  by: string;
}

/** One of a person's own. size: in bytes. */
export interface OwnGif {
  name: string;
  id: string;
  ext: string;
  w: number;
  h: number;
  size: number;
}

/** Why a hello is refused (rooms-full: why a room's new name is). by, name: the invite-only room's. */
export interface ErrorOut {
  type: 'error';
  reason: 'bad-hello' | 'auth' | 'auth-unavailable' | 'room-deleted' | 'not-invited' | 'rooms-full';
  by?: string;
  name?: string;
}

export interface MsgOut {
  id: string;
  user: string;
  text: string;
  nick: string;
  item: string;
  color: string;
  replyTo: Reply | null;
  ts: number;
  reactions: Record<string, string[]>;
  gif?: Attached;
  type: 'msg';
}

/** users: everyone whose reaction this now is. */
export interface ReactOut {
  type: 'react';
  id: string;
  emoji: string;
  users: string[];
}

export interface ProfileOut {
  type: 'profile';
  nick: string;
  color: string;
}

export interface PresentOut {
  type: 'present';
  users: string[];
  who: Present[];
}

export interface TypingOut {
  type: 'typing';
  users: Waiting[];
}

export interface EmotesOut {
  type: 'emotes';
  rev: number;
}

/** evicted: the ids it pushed off the board. */
export interface StickerOut {
  id: string;
  e: string;
  x: number;
  y: number;
  s: number;
  user: string;
  nick: string;
  color: string;
  ttl_ms: number;
  gif?: Attached;
  type: 'sticker';
  evicted: string[];
}

export interface UnstickerOut {
  type: 'unsticker';
  id: string;
}

export interface StickerNoOut {
  type: 'sticker-no';
  reason: 'bad' | 'cooldown' | 'full';
  retry_ms: number;
}

export interface GifsOut {
  type: 'gifs';
  gifs: Gif[];
  op: 'add' | 'remove';
  name: string;
  user: string;
  nick: string;
}

/** A person's own GIFs, to that person alone. */
export interface MyGifsOut {
  type: 'my-gifs';
  gifs: OwnGif[];
}

/** A personal GIF shown in the room was removed: pages draw its name instead. */
export interface GifGoneOut {
  type: 'gif-gone';
  id: string;
}

/** The search key changed. id: the new one's, None without a search (room/gifsearch.py). */
export interface GifSearchOut {
  type: 'gif-search';
  id: string | null;
}

export interface SuboffsetOut {
  type: 'suboffset';
  item: string;
  s: number;
  user: string;
  nick: string;
}

/** key None (sub and fmt too): Jellyfin's own subtitle again. */
export interface SubfileOut {
  type: 'subfile';
  item: string;
  sub: number | null;
  key: string | null;
  fmt: string | null;
  user: string;
  nick: string;
}

/** c: the page's own number back, s: the server's clock in ms. */
export interface ClockOut {
  type: 'clock';
  c: number;
  s: number;
}

export interface RoomMetaOut {
  type: 'room-meta';
  meta: RoomMeta;
  user: string;
}

export interface RoomDeletedOut {
  type: 'room-deleted';
  user: string;
}

export interface ShowsOut {
  type: 'shows';
  shows: ShowWire[];
}

export interface CopyPrefOut {
  type: 'copy-pref';
  streamOnly: boolean;
}

export interface CopyStatesOut {
  type: 'copy-states';
  users: CopyUser[];
}

/**
 * What someone's page holds of what the room plays (hub.CopyState).
 *
 * state "away": their connection just died while the room plays on, and there are no amounts.
 */
export interface CopyUser {
  user: string;
  name: string;
  item: string | null;
  mode: string;
  state: string;
  eta: number | null;
  ahead?: number;
  held?: number;
  budget?: number;
}

export interface TimelineOut {
  item: string | null;
  pos: number;
  at: number;
  phase: Phase;
  rev: number;
  posRev: number;
  by: string;
  byNick: string;
  why: string;
  audio: number | null;
  sub: number | null;
  queue: string[];
  nextAt: number | null;
  stay: string;
  again?: boolean;
  type: 'timeline';
  now: number;
  waitingFor: Waiting[];
}

export interface TlWaitingOut {
  type: 'tl-waiting';
  rev: number;
  waitingFor: Waiting[];
}

export interface CallStateOut {
  members: MemberView[];
  pure: boolean;
  pureBy: string;
  purePaused: boolean;
  type: 'call-state';
}

/** relay: relayed pairs only. */
export interface CallOkOut {
  type: 'call-ok';
  id: string;
  peers: string[];
  ice?: IceServer[];
  relay?: boolean;
  probe?: Probe;
}

/** An RTCIceServer, as the browser takes it. */
export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/** The relay probe's socket, and the ticket that opens it (relayprobe.py). */
export interface Probe {
  path: string;
  ticket: string;
}

export interface CallErrorOut {
  type: 'call-error';
  reason: 'bad-id' | 'id-taken';
}

export interface RtcOut {
  type: 'rtc';
  from: string;
  kind: string;
  data: Json;
}

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface PhotoReqOut {
  type: 'call-photo-req';
  from: string;
  rid: string;
  user: string;
  nick: string;
  p2p?: boolean;
}

export interface PhotoPartOut {
  type: 'call-photo-part';
  from: string;
  rid: string;
  seq: number;
  data: string;
}

export interface PhotoEndOut {
  type: 'call-photo-end';
  from: string;
  rid: string;
  w: number;
  h: number;
  p2p?: boolean;
}

export interface PhotoNoOut {
  type: 'call-photo-no';
  from: string;
  rid: string;
  reason: string;
}

/** Every `type` the server sends, to tell a message of its from anything else (message.ts). */
export const SERVER_TYPES: ReadonlySet<string> = new Set<ServerMessage['type']>([
  'call-error',
  'call-ok',
  'call-photo-end',
  'call-photo-no',
  'call-photo-part',
  'call-photo-req',
  'call-state',
  'clock',
  'copy-pref',
  'copy-states',
  'emotes',
  'error',
  'gif-gone',
  'gif-search',
  'gifs',
  'joined',
  'msg',
  'my-gifs',
  'present',
  'profile',
  'react',
  'room-deleted',
  'room-meta',
  'rtc',
  'shows',
  'sticker',
  'sticker-no',
  'subfile',
  'suboffset',
  'timeline',
  'tl-waiting',
  'typing',
  'unsticker'
]);
