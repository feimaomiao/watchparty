// R as room.ts begins it: the state, and what says so when it is called before its part has loaded. This and what
// imports it are room.js's alone: a part has a bundle of its own, and takes R from the page (app.ts roomApp).
import { noParts } from './app.ts';
import type { RoomParts, RoomState, RoomSync } from './app.ts';
import { dict } from './dict.ts';

export const BASE = window.__WATCHPARTY_BASE || '';

const state: RoomState = {
  BASE,
  JF: '',
  jfMin: '',
  subsyncOn: false,
  appName: 'Watch Party',
  A: null,
  roomId: null,
  me: '',
  myName: '',
  present: [],
  who: [],
  joined: false,
  offline: false,
  roomMeta: {},
  gifSearch: false,
  streamOnly: undefined,
  SHOWS: [],
  HOLDERS: [],
  holdersAt: 0,
  suboffsets: dict(),
  subfiles: dict(),
  showInfo: dict(),
  TL: null,
  P: null,
  failed: false,
  bitrate: null,
  advanceTo: null,
  leftItem: null,
  noteWaiting: null,
  sentReadyRev: -1,
  sentEndedRev: -1,
  sentNextRev: -1,
  waitOn: false,
  rewaitAt: 0,
  playTimer: undefined,
  seeking: false,
  seekAt: 0,
  holeAt: null,
  focusAt: 0,
  dragging: false
};

export const R: RoomState & RoomSync & RoomParts = Object.assign(state, noParts);
