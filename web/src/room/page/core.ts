// R, the room's own table of state and functions, for every module of room.js. room.ts puts it together, once all of them
// have loaded: until then there is none, and a module that reads it as it loads throws.
import type { RoomApp, RoomState } from '../app.ts';
import { dict } from '../../shared/dict.ts';
import { createShown } from '../shown.ts';

export const BASE = window.__WATCHPARTY_BASE || '';

/** What the player and the page show (R.shown), for the views that read it: there from the start. */
export const shown = createShown();

/** What R begins with, for room.ts alone. */
export const state: RoomState = {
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
  fresh: false,
  shut: null,
  roomMeta: {},
  gifSearch: false,
  streamOnly: undefined,
  SHOWS: [],
  HOLDERS: [],
  holdersAt: 0,
  suboffsets: dict(),
  subfiles: dict(),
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
  playTimer: undefined,
  seeking: false,
  shown
};

export let R: RoomApp;
/** room.ts's, once; a Node test's of a few modules (tests/web/), with what they ask of it. */
export function setRoom(room: RoomApp): void {
  R = room;
}
