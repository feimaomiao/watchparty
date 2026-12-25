// The types more than one part of the overlay has: the chat (overlay/), the call (callview/), stickers and the picker.
// What it keeps is overlay/page/core.ts's.
import type { PeerView, Snapshot } from '../call/view.ts';
import type { Attached, Gif } from '../shared/protocol.gen.ts';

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
// ---- stickers ----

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

declare global {
  interface Window {
    __wpOverlay?: OverlayActions;
    __WATCHPARTY_TEST__?: TestHook;
    /** /emotes.json, asked for as the page loads (room.html); null once it is taken. */
    __wpEmotesPrefetch?: { url: string; p: Promise<Response> } | null;
  }
}
