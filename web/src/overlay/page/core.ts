// The overlay's state. This folder is chat-overlay.js's alone (test_web_lint.py), and so is what stands on it: the call's
// view (callview/) and the stickers (stickers/).
import type { Snapshot } from '../../call/view.ts';
import { host } from '../../room/host.ts';
import type { Channel } from '../../room/host.ts';
import { dict } from '../../shared/dict.ts';
import { serverUrl } from '../../shared/page.ts';
import type { ErrorOut, Gif, MineAttached } from '../../shared/protocol.gen.ts';
import type { BoardSticker, CamBox, EmoteMap, StickerDrag } from '../app.ts';
import type { ReplyTo } from '../messages.ts';
import type { NowPlaying } from '../words.ts';
import { chat } from './chat.ts';

/** This server, whole: a script error's file is a whole URL (errSource matches it against this). */
export const BASE = serverUrl();

/**
 * What more than one module reads, and the tests (__WATCHPARTY_TEST__.state). What a view draws is in a store beside it
 * (chat.ts, callview/dock-store.ts), what only the call's view or the stickers keep in callview/state.ts and
 * stickers/state.ts.
 */
export interface State {
  groupId: string | null; // the page's one room, for its life
  // this viewer
  user: string | null;
  nick: string;
  color: string;
  pics: Record<string, string>; // account pictures: user -> id ('' for none), of everyone here and in the chat's history
  build: string; // the server's, as this tab began
  // the chat
  open: boolean; // seen or not (chatVisible)
  unread: number;
  reactionSet: string[];
  readonly replyTo: ReplyTo | null; // (chat.ts has it: for the tests)
  nowPlaying: NowPlaying | null;
  typingActive: boolean;
  lastTypingSent: number;
  typingTimer: number | null;
  // the socket
  ws: Channel | null;
  authFail: ErrorOut['reason'] | null;
  backoff: number;
  // emotes and GIFs
  emoteMap: EmoteMap; // what names draw: 7TV's and the room's GIFs in one
  emotes7: EmoteMap; // the server's 7TV map (/emotes.json)
  emoteRev: number;
  emoteMapLoaded: boolean;
  emoteFetching: boolean;
  emotePending: boolean;
  recentEmotes: string[];
  warmed: Set<string>; // 7TV picture URLs already fetched ahead, or past WARM_MAX (warmEmotes)
  gifs: Gif[]; // the room's own GIFs, in the order they were added
  myGifs: MineAttached[]; // the viewer's own (asMine)
  goneGifs: Set<string>; // attached GIFs with no picture (any more), by gifKey: their name is drawn
  // the elements, once they are made
  panel: HTMLElement | null;
  btn: HTMLElement | null;
  dock: HTMLElement | null;
  setPanel: HTMLElement | null; // the chat's and the call's parts of Settings
  callRoot: HTMLElement | null; // the cameras: in the panel, or in the column of their own
  camcol: HTMLElement | null;
  fx: HTMLElement | null; // the layer over the picture
  // the call
  callSnap: Snapshot | null; // its last snapshot: null until call.js is there
  boxes: Record<string, CamBox>; // the camera windows, by call id
  camSpot: string | null; // whom this viewer made large
  micTest: MediaStream | null;
  pureSent: boolean | null;
  // the stickers
  stickers: Record<string, BoardSticker>;
  stkDrag: StickerDrag | null;
  // what hides, and where things are
  chatHover: boolean;
  chatIdleTimer: number | null;
  dockHover: boolean;
  dockAwake: boolean;
  dockWakeWired: boolean;
  dockIdleTimer: number | null;
  dockShownAt: number; // when it came back last, 0: not yet
  dockWokeAt: number;
  dockW: number; // how wide it was when it was placed
  viewSig: string | null; // what everything floating was last placed by
}
export const state: State = {
  groupId: null,
  ws: null,
  user: null,
  nick: '',
  color: '',
  pics: dict(),
  build: '',
  open: false,
  unread: 0,
  emoteRev: 0,
  emoteMapLoaded: false,
  emoteFetching: false,
  emotePending: false,
  reactionSet: [],
  authFail: null,
  backoff: 1000,
  panel: null,
  btn: null,
  dock: null,
  setPanel: null,
  callRoot: null,
  camcol: null,
  callSnap: null,
  boxes: dict(),
  camSpot: null,
  micTest: null,
  emotes7: dict(),
  warmed: new Set(),
  gifs: [],
  myGifs: [],
  goneGifs: new Set(),
  emoteMap: dict(),
  recentEmotes: [],
  get replyTo() {
    return chat.get().reply;
  },
  typingActive: false,
  lastTypingSent: 0,
  typingTimer: null,
  nowPlaying: null,
  stickers: dict(),
  fx: null,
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

/**
 * The page's Jellyfin access token. The server asks Jellyfin whose it is, and THAT account is
 * who this socket is, whatever `user` says (review 2026-10-10: any name could be typed there).
 */
export const accessToken = (): string => host().token() || '';
