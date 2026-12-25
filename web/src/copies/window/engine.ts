// The copies' engine, as the window and the download settings know it (list.ts, settings.ts): what they show is in stores
// of their own, and this is all they ask and all they do. The tests of the two give them one that is made up.
import { host } from '../../room/host.ts';
import { stop } from '../download.ts';
import { loadIndex } from '../opening.ts';
import { emit, onChange, toast } from '../page.ts';
import { budgetChanged, removeRoll } from '../room-list.ts';
import {
  ahead,
  autoBps,
  budget,
  budgetSet,
  cleanOn,
  levelPick,
  link,
  movieMs,
  playCopies,
  pref,
  setPref,
  setStreamOnly,
  shareOn,
  storeKind,
  streamOnly,
  usedBytes
} from '../settings.ts';
import { share, st } from '../state.ts';
import { folderHandle, freeSpace, idbDo, revoke, supports } from '../store.ts';
import { GRACE_MS, markWatched, onScreen, remove, removeMany } from '../watched.ts';
import { explain } from '../words.ts';

export const engine = {
  st,
  share,
  emit,
  onChange,
  host,
  toast,
  explain,
  // the copies
  loadIndex,
  onScreen,
  remove,
  removeMany,
  removeRoll,
  markWatched,
  revoke,
  stop,
  // what is set, and what follows from it
  pref,
  setPref,
  streamOnly,
  setStreamOnly,
  levelPick,
  autoLevel: autoBps,
  link,
  playCopies,
  ahead,
  shareOn,
  cleanOn,
  GRACE_MS,
  movieMs,
  // where they are, and how much room that has
  storeKind,
  supports,
  folderHandle,
  idbDo,
  freeSpace,
  usedBytes,
  budget,
  budgetSet,
  budgetChanged
};
export type Engine = typeof engine;
