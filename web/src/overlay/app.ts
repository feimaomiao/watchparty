// What the overlay's scripts share on the page (window.__wpOverlayApp, O): chat-overlay.js makes it, with the state and
// its own functions, and loads the parts beside itself (overlay-call.js, overlay-stickers.js, overlay-gifsearch.js).
// Each puts its functions on it and says O.ready; the overlay starts once all three have. A part calls the others'
// through O, when it needs them: they are there once the overlay has started, not as the part loads.
//
// A part in TypeScript imports what is pure instead of taking it from O. What only it keeps is an object of its own
// type, which it puts at state.call or state.stk for the tests.
import type { Call } from '../call/api.ts';
import type { PeerView, Snapshot } from '../call/view.ts';
import type { Channel, Host } from '../room/host.ts';
import type {
  Attached,
  CallErrorOut,
  CallOkOut,
  CallStateOut,
  Gif,
  JoinedOut,
  MemberView,
  MsgOut,
  PhotoEndOut,
  PhotoNoOut,
  PhotoPartOut,
  PhotoReqOut,
  RtcOut,
  StickerNoOut,
  StickerWire
} from '../shared/protocol.gen.ts';
import type { GifAsk } from './gifs.ts';

// ---- what is drawn: emotes and GIFs ----

/** What a word is drawn as: 7TV's picture, or one of the room's GIFs, which has its size. */
export interface Emote {
  url: string;
  srcset?: string;
  zw?: boolean; // drawn over the one before it
  gif?: boolean;
  w?: number;
  h?: number;
}
export type EmoteMap = Record<string, Emote>;
export type NamedEmote = Emote & { name: string };

/** A GIF to pick: one of the room's, drawn by its name, or one a message carries. */
export type PickGif = Gif | Attached;

/** An emoticon: as typed, its emoji, and what that is called. */
export interface Emoticon {
  name: string;
  char: string;
  label: string;
}

/** What a message's text is made of. */
export type Token = { type: 'text'; value: string } | ({ type: 'emoji' } & Emoticon) | EmoteToken;
export type EmoteToken = { type: 'emote'; zw: boolean } & NamedEmote;

/** A cell of a grid of emotes, which the search hides and shows. */
export interface PickItem {
  id?: string; // a GIF's
  lower: string; // its name, for the search
  el: HTMLElement;
  shown: boolean;
}
/** The grid of all emotes: made once for a map. */
export interface EmoteGrid {
  map: EmoteMap;
  grid: HTMLElement;
  items: PickItem[];
}
/** What was picked in a grid. */
export interface Picked {
  el: HTMLElement;
  name: string | null;
}

// ---- where things are ----

/** The area something may be in: the window without the column at its side. x0: where it starts. */
export interface View {
  x0: number;
  w: number;
  h: number;
}
/** A place, and with a size a box: px, or (stickers) shares of the picture. */
export interface At {
  left: number;
  top: number;
}
export interface Box extends At {
  width: number;
  height: number;
}
/** A place as it is kept: shares of the free space, then what else the box keeps (its width). */
export type SavedPos = [fx: string, fy: string, ...more: string[]];

export type Mode = 'sidebar' | 'float';
/** This viewer's layout settings; `pure` is the whole call's. */
export interface LayoutPrefs {
  chatMode: string;
  videoMode: string;
  chat: boolean;
  self: boolean;
  view: 'speaker' | 'everyone';
  camMax: number; // cameras at once, 0: all
  pick: Record<string, string>; // user -> 'pin' or 'hide'
  pure: boolean;
}
/** What the settings come to now. */
export interface Layout {
  chat: boolean;
  chatMode: Mode;
  videoMode: Mode;
  chatFloat: boolean;
  pure: boolean;
}
export interface DragOptions {
  /** From the corner grip: `width` says how wide it gets, `height` too where it can. left: the grip is at the left. */
  resize?: boolean;
  left?: boolean;
  width?(w: number, room: number): number;
  height?(h: number, room: number): number;
  /** The area it stays in: the one over the movie. */
  view?(): View;
}

/** A camera's window (Floating video). */
export interface CamBox {
  key: string;
  el: HTMLElement;
  grip: HTMLElement;
  place(): void;
  inner?: HTMLElement; // the speaker view's: the grid in it
  fresh?: boolean;
}

// ---- the call, as the chat's half needs it ----

/** The dock's call button. */
export interface CallButton {
  state: 'hidden' | 'in' | 'live' | 'idle';
  text: string;
  title: string;
  disabled: boolean;
}
export type CallMembers = Pick<Snapshot, 'inCall' | 'members'>;
/** Who is in the call: user -> the name shown. */
export type Roster = Record<string, string>;
export interface RosterStep {
  seen: Roster;
  joined: string[];
  left: string[];
}
/** What a camera's tile is asked about (tileTrouble). */
export interface TileLook {
  connected: boolean;
  hidden: boolean;
  w: number;
  h: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  vw: number;
  vh: number;
  srcOk: boolean;
  paused: boolean;
  frames: number | null; // painted, now and at the last look; null: this browser doesn't count them
  lastFrames: number | null;
}
/** What a tile says of its link. over: it lies over a picture that still shows. */
export interface TileNote {
  text: string;
  over: boolean;
}
export type LinkLook = Pick<
  PeerView,
  'state' | 'grace' | 'badMs' | 'retryMs' | 'held' | 'hasVideo' | 'stillMs' | 'quietMs' | 'slowMs'
>;
export interface Cam {
  id: string;
  user: string;
  speaking: boolean;
}
export interface CamPrefs {
  max?: number; // 0: all
  pick?: Record<string, string>;
  spot?: string | null; // whom this viewer made large
  speaker?: boolean;
}
/** What the rotation keeps from one look to the next, by call id: talking since, last spoke, on screen since. */
export interface CamState {
  talk: Record<string, number>;
  last: Record<string, number>;
  on: Record<string, number>;
  large: string | null;
  largeSince: number;
}
export interface CamRotation {
  shown: string[];
  extra: string[];
  large: string | null;
  st: CamState;
}
/** The frames that are the call's, for toCall. Of `joined` it gets what concerns it. */
export type CallFrame =
  | Pick<JoinedOut, 'type' | 'room' | 'call'>
  | CallStateOut
  | CallOkOut
  | CallErrorOut
  | RtcOut
  | PhotoReqOut
  | PhotoPartOut
  | PhotoEndOut
  | PhotoNoOut;

// ---- the state ----

/** A sticker on the board. No `el`: not drawn here, and counted all the same. */
export interface BoardSticker {
  user: string;
  cost: number;
  timers: number[];
  el: HTMLElement | null;
  x?: number;
  y?: number;
  s?: number;
  e?: string;
  gif?: Attached;
}
/** A sticker under the pointer. */
export interface StickerDrag {
  scale: number;
  btn: HTMLElement;
  cancel(): void;
  cx?: number;
  cy?: number;
}
/** The GIF search in one place. */
export interface GifView {
  hide(): void;
  /** Whether it is up; if so it has the focus now. */
  focus(): boolean;
}

/** What more than one of the overlay's scripts reads or writes, and the tests (__WATCHPARTY_TEST__.state). */
export interface OverlayState {
  /** What only overlay-call.js keeps, and only overlay-stickers.js: they fill them in. */
  call: object;
  stk: object;
  groupId: string | null; // the page's one room, for its life
  ws: Channel | null;
  user: string | null;
  /** The chat is open, seen or not (chatVisible). */
  open: boolean;
  setOpen: boolean; // the room's Settings sheet is up: the chat's parts in it are drawn
  unread: number;
  reactionSet: string[];
  recentEmotes: string[];
  /** What names draw: 7TV's and the room's GIFs in one. */
  emoteMap: EmoteMap;
  // the elements, once they are made
  panel: HTMLElement | null;
  dock: HTMLElement | null;
  setPanel: HTMLElement | null; // the chat's and the call's parts of Settings
  callRoot: HTMLElement | null; // the cameras: in the panel, or in the column of their own
  camcol: HTMLElement | null;
  fx: HTMLElement | null; // the layer over the picture
  tray: HTMLElement | null;
  /** The call's last snapshot: null until call.js is there. */
  callSnap: Snapshot | null;
  /** The camera windows, by call id. Nobody has made any yet: undefined. */
  boxes?: Record<string, CamBox>;
  camSpot: string | null; // whom this viewer made large
  micTest: MediaStream | null;
  stickers: Record<string, BoardSticker>;
  stkDrag: StickerDrag | null;
  // the dock's hiding
  dockShownAt: number; // when it came back last, 0: not yet
  dockWokeAt: number;
  dockW: number; // how wide it was when it was placed
  chatIdleTimer: number | null;
}

// ---- the functions ----

/** What chat-overlay.js puts on O. */
export interface OverlayCore {
  state: OverlayState;
  /** Says a part is in: the overlay starts with the last one. */
  ready(part: 'call' | 'stk' | 'gifsearch'): void;
  host(): Host;
  accessToken(): string;
  // the pop-ups and the chat's lines
  /** `key`: a notice with the same one takes the last one's place. Gives back the key, null for no text. */
  notice(text: string | null | undefined, key?: string | null, icon?: string): string | null;
  addSystemLine(panel: HTMLElement | null, text: string): HTMLElement | null;
  clearDivider(): void;
  clearNewbar(panel: HTMLElement | null): void;
  renderBadge(): void;
  /** The chat is on screen, so its messages are seen. */
  chatVisible(): boolean;
  /** The floating chat is solid again for a while. fresh: there is something new in it. */
  wakeChat(fresh?: boolean): void;
  // settings
  prefGet(key: string, otherwise: string): string;
  prefGet(key: string, otherwise: null): string | null;
  prefSet(key: string, value: string): void;
  layoutPrefs(): LayoutPrefs;
  currentLayout(): Layout;
  camPicks(): Record<string, string>;
  setCamPick(user: string, pick: string): void;
  camTurn(user: string): number;
  setCamTurn(user: string, deg: number): void;
  renderSettings(): void;
  openSettings(): void;
  // the layout and the dock
  applyLayout(): void;
  applyChatAlpha(): void;
  placeDock(): void;
  renderDockLook(): void;
  wakeDock(): void;
  // what floats over the movie
  NO_DRAG: string;
  FLOAT_MARGIN: number;
  /** Keys and wheel in `el` stay in it. scrollSel: what in it may scroll. */
  contain(el: HTMLElement, scrollSel?: string): void;
  /** The wheel over a slider of `el` that matches `sel` moves it. */
  wheelRange(el: HTMLElement, sel: string): void;
  /** Moves or resizes `el` with the pointer that went down in `e`; `done` hears where it ends, unless it never moved. */
  dragBox(e: PointerEvent, el: HTMLElement, o: DragOptions, done: (rect: DOMRect) => void): void;
  floatView(): View;
  savedPos(key: string): SavedPos | null;
  savePos(key: string, el: HTMLElement, more?: string | number): void;
  // people
  myNames(): string[];
  picUrl(user: string): string;
  /** Puts `user`'s picture before their name `who`. */
  facePic(who: Element | null, user: string): void;
  mkPic(url: string, cls: string, doc: Document): HTMLImageElement;
  // emotes and GIFs
  /** An icon of the icon font before an element's text, or after it; '' takes it off. */
  setIcon(el: Element | null, name: string, after?: boolean): void;
  /** The grid of all emotes for one place: `build` wires it, once. */
  allGrid(place: string, build: (grid: HTMLElement) => void): EmoteGrid;
  /** The room's GIFs and the viewer's own for one place. all: a set with none is shown too. n: how many are. */
  gifSets(
    place: string,
    q: string,
    build: (grid: HTMLElement, mine: boolean) => void,
    all?: boolean
  ): { el: HTMLElement; n: number };
  /** Shows what matches; how many do. */
  filterAll(grid: { items: PickItem[] }, q: string | null | undefined): number;
  pickedName(e: Event, root: HTMLElement): Picked | null;
  debounced<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void;
  SEARCH_DEBOUNCE_MS: number;
  mkEmoteHead(label: string): HTMLElement;
  mkEmoteImg(e: NamedEmote): HTMLImageElement;
  appendTokens(parent: HTMLElement, tokens: Token[], names: string[]): void;
  attachedTokens(gif: Attached): Token[];
  /** An attached GIF's picture is gone. key: gifKey's. */
  gifGone(key: string): void;
  plainEmote(name: string): Emote | null;
  noteRecent(name: string): void;
}

/** What is pure, for a part still in JavaScript. */
export interface OverlayPure {
  dict<T>(): Record<string, T>;
  own(o: object, key: string): boolean;
  displayName(nick: string | null | undefined, user: string | null | undefined): string;
  validColor(s: unknown): string;
  colorForUser(name: string | null | undefined): string;
  mentionsMe(text: string | null | undefined, names: string[]): boolean;
  movieVideo(): HTMLVideoElement | null;
  moviePlaying(v: Pick<HTMLVideoElement, 'paused' | 'ended'> | null): boolean;
  // emotes and GIFs
  tokenizeEmotes(text: string | null | undefined, map: EmoteMap): Token[];
  emoticonList(query: string, limit: number): Emoticon[];
  klipyUrl(url: unknown): string;
  gifKey(gif: Attached): string;
  gifAsk(gif: Attached): GifAsk;
  // the call's
  callButtonView(snap: CallMembers | null | undefined): CallButton;
  callRoster(members: MemberView[], selfId: string | null, selfUser: string | null): Roster;
  rosterStep(seen: Roster, now: Roster, live: boolean): RosterStep;
  tileTrouble(look: TileLook): string[];
  linkNote(p: LinkLook, shownMs: number): TileNote;
  gridLayout(n: number): { cols: number; rows: number; scroll: boolean };
  speakerCols(n: number): number;
  rotateCams(cams: Cam[], prefs: CamPrefs, prev: CamState | null, now: number): CamRotation;
  stageRects(n: number, w: number, h: number, speaker?: boolean): Box[];
  flyBox(from: Box, to: Box, p: number): Box;
  photoFileName(name: string, d: Date): string;
  // places
  floatPlace(fx: string | number, fy: string | number, w: number, h: number, vw: number, vh: number, x0?: number): At;
  floatFrac(
    left: number,
    top: number,
    w: number,
    h: number,
    vw: number,
    vh: number,
    x0?: number
  ): { fx: number; fy: number };
  floatWidth(w: string | number | undefined, vw: number): number;
  // stickers
  STICKER_BASE: number;
  STICKER_BUDGET: number;
  STICKER_S_STEP: number;
  snapScale(s: unknown): number;
  stickerCost(s: number): number;
  contentRect(r: Box, vw: number, vh: number): Box;
  stickerBox(rect: Box, x: number, y: number, s: number): At & { size: number };
  stickerFrac(rect: Box | null, cx: number, cy: number): { x: number; y: number } | null;
  toastDurationMs(text: string | null | undefined): number;
  toastShouldShow(m: Omit<MsgOut, 'type'>, me: string | null, replay?: boolean): boolean;
}

/** What overlay-call.js puts on O. */
export interface OverlayCall {
  /** The meter of the microphone's level, while there is one. */
  meter: { ac: AudioContext; raf: number; track: MediaStreamTrack } | null;
  /** The call (call.js), listened to from its first use here; null until it has loaded. */
  callBridge(): Call | null;
  /** A frame of the call's: kept until call.js has loaded. */
  toCall(m: CallFrame): void;
  /** Into the call; true once in it. */
  joinCall(cam: boolean): Promise<boolean>;
  setPureCall(on: boolean): void;
  /** Opens or closes the chat; the dock's button also switches it back on. */
  toggle(): void;
  chatButtonClick(): void;
  /** Lays everything out again: a setting changed. */
  relayout(): void;
  callReattach(root: HTMLElement): void;
  checkTiles(): void;
  ensureCamCol(): HTMLElement;
  ensureStage(): HTMLElement;
  placeStage(): void;
  /** The place the room's page has for the call, while that is where it goes. */
  slotEl(): HTMLElement | null;
  popTheme(): void;
  reportDisplaySize(): void;
  // the dock and Settings
  wireDock(): void;
  renderDock(snap: Snapshot | null): void;
  toggleCallMenu(open?: boolean): void;
  refreshDevices(): void;
  renderDevices(settings: HTMLElement, inCall: boolean): void;
  renderCallQuality(): void;
  renderPeople(settings: HTMLElement, inCall: boolean): void;
  startMicMeter(track: MediaStreamTrack): void;
  stopMicMeter(): void;
  stopMicTest(): void;
}

/** What overlay-stickers.js puts on O. */
export interface OverlayStickers {
  /** evicted: the ids it pushed off; replayed: it was there before this page was. */
  addSticker(m: StickerWire & { evicted?: string[]; replayed?: boolean }): void;
  /** quick: it fades. */
  removeSticker(id: string, quick?: boolean): void;
  clearStickers(): void;
  onStickerNo(m: StickerNoOut): void;
  /** What stickers draw may have changed. */
  refreshStickerFaces(): void;
  placeFx(): void;
  /** Whether what is over the picture is on: 'wp_fx_stickers', 'wp_fx_toasts'. */
  fxPref(key: string): boolean;
  /** A message, over the picture, if it should be. */
  maybeToast(m: Omit<MsgOut, 'type'>, replay?: boolean): void;
  dropToasts(): void;
  toggleTray(open?: boolean): void;
  placeTray(): void;
  trayGifs(): { el: HTMLElement; n: number };
  /** A sticker whose button is gone isn't dragged any more. */
  dropLostDrag(): void;
}

/** What overlay-gifsearch.js puts on O. */
export interface OverlayGifSearch {
  /** The search, in the picker or the tray: `wire` hears a grid it can be picked in. */
  gifSearchInto(box: HTMLElement, wire: (grid: HTMLElement) => void): GifView;
  /** The server's search: which key it has, none for no search. */
  gifSearchIs: (id: string | null | undefined) => void;
  gifFilterIs: (filter: string | null | undefined) => void;
}

/** The overlay's actions and what they show, for the room's page (window.__wpOverlay): its info view has buttons for them. */
export interface OverlayActions {
  view(): OverlayView;
  chat(): void;
  /** Into the call: in the click that asks, for the microphone's prompt. */
  call(cam: boolean): Promise<boolean>;
  stickers(): void;
}
export interface OverlayView {
  chat: boolean; // it is open
  unread: number;
  inCall: boolean;
  members: string[]; // who is in the call, each name once
  canCall: boolean;
}

/** The harnesses' way in (they run without a server), there in production too. */
interface TestHook {
  /** Every pop-up there was; one that took another's place has its entry. */
  notices?: { key: string; text: string; icon: string }[];
}

export type OverlayApp = OverlayCore & OverlayPure & OverlayCall & OverlayStickers & OverlayGifSearch;

declare global {
  interface HTMLElement {
    /** The GIF a cell of a grid stands for (.wp-gif-pick). */
    _wpGif?: PickGif;
  }
  interface Window {
    __wpOverlayApp?: OverlayApp;
    __wpOverlay?: OverlayActions;
    __WATCHPARTY_TEST__?: TestHook;
    /** /emotes.json, asked for as the page loads (room.html); null once it is taken. */
    __wpEmotesPrefetch?: { url: string; p: Promise<Response> } | null;
  }
}

/** O, for a part: chat-overlay.js loads it, so it is there. */
export function overlayApp(): OverlayApp {
  if (!window.__wpOverlayApp) throw new Error('chat-overlay.js is not on this page');
  return window.__wpOverlayApp;
}
