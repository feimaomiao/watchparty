import type { RoomApp, RoomState } from '../app.ts';
import { dict } from '../../shared/dict.ts';
import { createShown } from '../shown.ts';

export const shown = createShown();

export const state: RoomState = {
  get BASE(): string {
    return window.__WATCHPARTY_BASE || '';
  },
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
export function setRoom(room: RoomApp): void {
  R = room;
}
