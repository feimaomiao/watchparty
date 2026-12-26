import type { Box, CamState, FrameCount, Roster } from '../overlay/app.ts';
import type { DeviceList } from '../shared/devices.ts';
import type { CamPlace } from './flight.ts';
import type { Look } from './watch.ts';

export const SELF = '__self';
export const SPK = '__speaker';

export interface Tile {
  key: string;
  el: HTMLElement;
  video: HTMLVideoElement;
  label: HTMLElement;
  note: HTMLElement;
  buttons: { pin: HTMLElement; spot: HTMLElement; shot: HTMLButtonElement } | null;
  pip: boolean;
  user: string | null;
  shownAt: number;
  frames: FrameCount;
  rvfc: number;
  popZ: number;
  fly: Flight | null;
  box: Box | null;
}

export interface Flight {
  el: HTMLCanvasElement;
  raf: number;
  hide: Animation | null;
  drawn: boolean;
  from: Box;
  box: Box;
  w: number;
  h: number;
}

export interface Heard {
  group: string;
  seq: number;
  seen: Roster;
  held: Set<string>;
  gone: Map<string, number>;
}

export interface CallView {
  callTiles: Record<string, Tile>;
  stage: HTMLElement | null;
  stageKey: string;
  stageRelayout: number | null;
  slotStage: HTMLElement | null;
  slotRelayout: number | null;
  pop: Window | null;
  popStage: HTMLElement | null;
  popZ: number;
  camRot: CamState | null;
  camExtra: string[];
  camPlace: CamPlace;
  tileBad: Record<string, Look>;
  tileHealAt: Record<string, number>;
  pureSeen: boolean | undefined;
  roster: Heard | null;
  soundFallback: string;
  micGone: boolean;
  shotUrls: string[];
  setPart: string | undefined;
  devices: DeviceList | null;
  meter: { ac: AudioContext; raf: number; track: MediaStreamTrack } | null;
  micTestGen: number;
}
