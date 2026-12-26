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

export const BASE = serverUrl();

export interface State {
  groupId: string | null;
  user: string | null;
  nick: string;
  color: string;
  pics: Record<string, string>;
  build: string;
  open: boolean;
  unread: number;
  reactionSet: string[];
  readonly replyTo: ReplyTo | null;
  nowPlaying: NowPlaying | null;
  typingActive: boolean;
  lastTypingSent: number;
  typingTimer: number | null;
  ws: Channel | null;
  authFail: ErrorOut['reason'] | null;
  backoff: number;
  emoteMap: EmoteMap;
  emotes7: EmoteMap;
  emoteRev: number;
  emoteMapLoaded: boolean;
  emoteFetching: boolean;
  emotePending: boolean;
  recentEmotes: string[];
  warmed: Set<string>;
  gifs: Gif[];
  myGifs: MineAttached[];
  goneGifs: Set<string>;
  panel: HTMLElement | null;
  btn: HTMLElement | null;
  dock: HTMLElement | null;
  setPanel: HTMLElement | null;
  callRoot: HTMLElement | null;
  camcol: HTMLElement | null;
  fx: HTMLElement | null;
  callSnap: Snapshot | null;
  boxes: Record<string, CamBox>;
  camSpot: string | null;
  micTest: MediaStream | null;
  pureSent: boolean | null;
  stickers: Record<string, BoardSticker>;
  stkDrag: StickerDrag | null;
  chatHover: boolean;
  chatIdleTimer: number | null;
  dockHover: boolean;
  dockAwake: boolean;
  dockIdleTimer: number | null;
  dockShownAt: number;
  dockWokeAt: number;
  dockW: number;
  viewSig: string | null;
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
  dockIdleTimer: null,
  dockShownAt: 0,
  dockWokeAt: 0,
  dockW: -1,
  viewSig: null,
  pureSent: null
};

export const accessToken = (): string => host().token() || '';
