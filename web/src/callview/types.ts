// What the call's view keeps (V, state.ts), and of each camera in it (Tile).
import type { DeviceList } from '../call/devices.ts';
import type { Box, CamState, Roster } from '../overlay/app.ts';
import type { CamPlace } from './flight.ts';
import type { Look } from './watch.ts';

/** This viewer's own tile, among those by call id; and the window of the speaker view, among the tiles' own. */
export const SELF = '__self';
export const SPK = '__speaker';

/** One camera: people's, by their call id, and this viewer's (SELF). */
export interface Tile {
  key: string;
  el: HTMLElement;
  video: HTMLVideoElement;
  label: HTMLElement;
  note: HTMLElement;
  buttons: { pin: HTMLElement; spot: HTMLElement; shot: HTMLButtonElement } | null; // none on your own
  pip: boolean; // in the browser's picture-in-picture window
  user: string | null;
  shownAt: number; // since when, if it came by the rotation: its camera takes a moment to start again
  frames: number | null; // painted (armFrames); null: this browser doesn't say
  rvfc: number;
  popZ: number; // in the video tab: over the others, once dragged
  fly: Flight | null; // on its way to a new place (glide.ts)
  box: Box | null; // where it was last seen
}

/** A camera's stand-in, on its way. */
export interface Flight {
  el: HTMLCanvasElement;
  raf: number;
  hide: Animation | null; // of the tile under it
  drawn: boolean;
  from: Box;
  box: Box; // where it is now
  w: number; // the canvas's own size, which `box` scales
  h: number;
}

/** Who is in the call, as last said. */
export interface Heard {
  group: string;
  seq: number;
  seen: Roster;
  held: Set<string>; // whom the server held as dropped
  gone: Map<string, number>; // who left the roster: the timer that says so
}

export interface CallView {
  callTiles: Record<string, Tile>;
  // the stage of a pure call, and the one in the room's own place for the call
  stage: HTMLElement | null;
  stageKey: string; // where it is, and how big
  stageRelayout: number | null;
  slotStage: HTMLElement | null;
  slotRelayout: number | null;
  // the video tab
  pop: Window | null;
  popStage: HTMLElement | null;
  popZ: number;
  // the rotation: which cameras this viewer sees
  camRot: CamState | null;
  camExtra: string[]; // on, and not shown
  camMoreOpen: boolean; // "+N" lists them
  camPlace: CamPlace; // where the cameras are, '': no call
  // the watchdog's
  tileBad: Record<string, Look>;
  tileHealAt: Record<string, number>;
  // what was said last
  pureSeen: boolean | undefined; // undefined: nothing heard yet
  roster: Heard | null;
  soundFallback: string;
  micGone: boolean;
  // photos
  shotUrls: string[];
  shotBox: HTMLElement | null;
  // Settings
  setPart: string | undefined; // the part that is up; undefined: a page that doesn't say
  devices: DeviceList | null;
  meter: { ac: AudioContext; raf: number; track: MediaStreamTrack } | null; // of the microphone's level, while it is seen
  micTestGen: number;
  menuOutside: boolean; // a click beside the Call menu closes it: listened for once a page
}
