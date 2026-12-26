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
  loadIndex,
  onScreen,
  remove,
  removeMany,
  removeRoll,
  markWatched,
  revoke,
  stop,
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
