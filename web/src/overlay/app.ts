import type { PeerView, Snapshot } from '../call/view.ts';
import type { Attached, Gif } from '../shared/protocol.gen.ts';

export interface Emote {
  url: string;
  srcset?: string;
  zw?: boolean;
  gif?: boolean;
  w?: number;
  h?: number;
}
export type EmoteMap = Record<string, Emote>;
export type NamedEmote = Emote & { name: string };

export type PickGif = Gif | Attached;

export interface Emoticon {
  name: string;
  char: string;
  label: string;
}

export type Token = { type: 'text'; value: string } | ({ type: 'emoji' } & Emoticon) | EmoteToken;
export type EmoteToken = { type: 'emote'; zw: boolean } & NamedEmote;

export interface View {
  x0: number;
  w: number;
  h: number;
}
export interface At {
  left: number;
  top: number;
}
export interface Box extends At {
  width: number;
  height: number;
}
export type SavedPos = [fx: string, fy: string, ...more: string[]];

export type Mode = 'sidebar' | 'float';
export const ALL_CAMS = 0;
export type CamMax = typeof ALL_CAMS | 1 | 2 | 3 | 4 | 6;
export interface LayoutPrefs {
  chatMode: string;
  videoMode: string;
  chat: boolean;
  self: boolean;
  view: 'speaker' | 'everyone';
  camMax: CamMax;
  pick: Record<string, string>;
  pure: boolean;
}
export interface Layout {
  chat: boolean;
  chatMode: Mode;
  videoMode: Mode;
  chatFloat: boolean;
  pure: boolean;
}
export interface DragOptions {
  resize?: boolean;
  left?: boolean;
  width?(w: number, room: number): number;
  height?(h: number, room: number): number;
  view?(): View;
}

export interface CamBox {
  key: string;
  el: HTMLElement;
  grip: HTMLElement;
  place(): void;
  inner?: HTMLElement;
  fresh?: boolean;
}

export interface CallButton {
  state: 'hidden' | 'in' | 'live' | 'idle';
  text: string;
  title: string;
  disabled: boolean;
}
export type CallMembers = Pick<Snapshot, 'inCall' | 'members'>;
export type Roster = Record<string, string>;
export type RosterNews = { readonly live: Roster } | { readonly replayed: Roster };
export interface RosterStep {
  seen: Roster;
  joined: string[];
  left: string[];
}
export type TileTrouble = 'detached' | 'hidden' | 'zero-size' | 'offscreen' | 'no-stream' | 'paused' | 'stuck';
export type FrameCount = number | 'uncounted';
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
  frames: FrameCount;
  lastFrames: FrameCount;
}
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
  max?: CamMax;
  pick?: Record<string, string>;
  spot?: string | null;
  speaker?: boolean;
}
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
export interface StickerDrag {
  scale: number;
  cancel(): void;
}
export interface OverlayActions {
  view(): OverlayView;
  chat(): void;
  call(cam: boolean): Promise<boolean>;
  stickers(): void;
}
export interface OverlayView {
  chat: boolean;
  unread: number;
  inCall: boolean;
  members: string[];
  canCall: boolean;
}

interface TestHook {
  notices?: { key: string; text: string; icon: string }[];
}

declare global {
  interface Window {
    __wpOverlay?: OverlayActions;
    __WATCHPARTY_TEST__?: TestHook;
    __wpEmotesPrefetch?: { url: string; p: Promise<Response> } | null;
  }
}
