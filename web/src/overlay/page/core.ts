// The overlay's state, and O as chat-overlay.ts begins it. This folder is chat-overlay.js's alone (test_web_lint.py):
// a part has a bundle of its own, and takes O from the page (app.ts overlayApp).
import { host } from '../../room/host.ts';
import { dict } from '../../shared/dict.ts';
import { serverUrl } from '../../shared/page.ts';
import type { ErrorOut, Gif, MineAttached } from '../../shared/protocol.gen.ts';
import type {
  EmoteGrid,
  Emoticon,
  GifView,
  NamedEmote,
  OverlayCall,
  OverlayGifSearch,
  OverlayState,
  OverlayStickers,
  PickGif,
  PickItem
} from '../app.ts';
import type { ChatMessage, LineMeta, Reactions, ReplyTo } from '../messages.ts';
import type { NowPlaying } from '../words.ts';

/** This server, whole: a script error's file is a whole URL (errSource matches it against this). */
export const BASE = serverUrl();

/** A message on the page. */
export interface Row {
  el: HTMLElement;
  msg: ChatMessage;
  reactions: Reactions;
  flash: number | null; // the timer of its flash, when a reply jumped to it
}
/** One set of GIFs in one place: the cells stay the same elements as the list changes. */
export interface GifGrid {
  el: HTMLElement;
  grid: HTMLElement;
  items: PickItem[];
  list: PickGif[] | null;
}

/** What only chat-overlay.js reads, beside what the scripts share. */
interface State extends OverlayState {
  // this viewer, and who is here
  nick: string;
  color: string;
  present: string[];
  pics: Record<string, string>; // account pictures: user -> id ('' for none), of everyone here and in the chat's history
  instanceName: string;
  build: string; // the server's, as this tab began
  // the chat
  newInPanel: number;
  rows: Map<string, Row>; // by message id
  msgRowCount: number;
  lastMsgMeta: LineMeta | null;
  dividerShown: boolean;
  replyTo: ReplyTo | null;
  nowPlaying: NowPlaying | null;
  typingActive: boolean;
  lastTypingSent: number;
  typingTimer: number | null;
  acItems: (Emoticon | NamedEmote)[];
  acIndex: number;
  // the socket
  authFail: ErrorOut['reason'] | null;
  backoff: number;
  // emotes and GIFs
  emotes7: OverlayState['emoteMap']; // the server's 7TV map (/emotes.json)
  emoteRev: number;
  emoteMapLoaded: boolean;
  emoteFetching: boolean;
  emotePending: boolean;
  warmed: Set<string>; // 7TV picture URLs already fetched ahead, or past WARM_MAX (warmEmotes)
  gifs: Gif[]; // the room's own GIFs, in the order they were added
  myGifs: MineAttached[]; // the viewer's own (asMine)
  gifView: GifView | null; // the search, in the picker
  goneGifs: Set<string>; // attached GIFs with no picture (any more), by gifKey: their name is drawn
  allGrids: Map<string, EmoteGrid>;
  gifGrids: Map<string, GifGrid>;
  gifSets: Map<string, HTMLElement>;
  // the elements
  btn: HTMLElement | null;
  chatHover: boolean;
  dockHover: boolean;
  dockAwake: boolean;
  dockWakeWired: boolean;
  dockIdleTimer: number | null;
  viewSig: string | null; // what everything floating was last placed by
  pureSent: boolean | null;
}
export const state: State = {
  call: {},
  stk: {},
  groupId: null,
  ws: null,
  user: null,
  nick: '',
  color: '',
  setOpen: false,
  present: [],
  pics: dict(),
  instanceName: '',
  build: '',
  open: false,
  unread: 0,
  newInPanel: 0,
  emoteRev: 0,
  emoteMapLoaded: false,
  emoteFetching: false,
  emotePending: false,
  reactionSet: [],
  rows: new Map(),
  msgRowCount: 0,
  authFail: null,
  backoff: 1000,
  panel: null,
  btn: null,
  dock: null,
  setPanel: null,
  callRoot: null,
  camcol: null,
  callSnap: null,
  camSpot: null,
  micTest: null,
  emotes7: dict(),
  warmed: new Set(),
  gifs: [],
  myGifs: [],
  gifView: null,
  goneGifs: new Set(),
  emoteMap: dict(),
  allGrids: new Map(),
  gifGrids: new Map(),
  gifSets: new Map(),
  acItems: [],
  acIndex: -1,
  recentEmotes: [],
  lastMsgMeta: null,
  dividerShown: false,
  replyTo: null,
  typingActive: false,
  lastTypingSent: 0,
  typingTimer: null,
  nowPlaying: null,
  stickers: dict(),
  fx: null,
  tray: null,
  stkDrag: null,
  chatHover: false,
  chatIdleTimer: null,
  dockHover: false,
  dockAwake: false,
  dockWakeWired: false,
  dockIdleTimer: null,
  dockShownAt: 0,
  dockWokeAt: 0,
  dockW: -1,
  viewSig: null,
  pureSent: null
};

const missing = (): never => {
  throw new Error('a part of the overlay has not loaded');
};
/**
 * What the parts put on O, before they have: overlay-call.js, overlay-stickers.js and overlay-gifsearch.js, loaded
 * beside this one, in order, before start()'s second half (parts.ts). The room's page may press a button before that:
 * what it reaches (chat-overlay.ts __wpOverlay) does nothing yet.
 */
const noParts: OverlayCall & OverlayStickers & OverlayGifSearch = {
  meter: null,
  joinCall: () => Promise.resolve(false),
  toggleTray() {},

  callBridge: missing,
  toCall: missing,
  setPureCall: missing,
  toggle: missing,
  chatButtonClick: missing,
  relayout: missing,
  callReattach: missing,
  checkTiles: missing,
  ensureCamCol: missing,
  ensureStage: missing,
  placeStage: missing,
  slotEl: missing,
  popTheme: missing,
  reportDisplaySize: missing,
  wireDock: missing,
  renderDock: missing,
  toggleCallMenu: missing,
  refreshDevices: missing,
  renderDevices: missing,
  renderCallQuality: missing,
  renderPeople: missing,
  startMicMeter: missing,
  stopMicMeter: missing,
  stopMicTest: missing,

  addSticker: missing,
  removeSticker: missing,
  clearStickers: missing,
  onStickerNo: missing,
  refreshStickerFaces: missing,
  placeFx: missing,
  fxPref: missing,
  maybeToast: missing,
  dropToasts: missing,
  placeTray: missing,
  trayGifs: missing,
  dropLostDrag: missing,

  gifSearchInto: missing,
  gifSearchIs: missing,
  gifFilterIs: missing
};
/** The parts' functions. State a part changes lives on `state`; this side calls the parts through O, once they are in. */
export const O = noParts;

/**
 * The page's Jellyfin access token. The server asks Jellyfin whose it is, and THAT account is
 * who this socket is, whatever `user` says (review 2026-10-10: any name could be typed there).
 */
export const accessToken = (): string => host().token() || '';
