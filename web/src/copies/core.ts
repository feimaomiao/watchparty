// What the parts (local-copy-dialog.js, local-copy-roll.ts) use of the core: window.__wpLocalCopyApp, with what they put
// there themselves (Parts, app.ts).
import { host } from '../room/host.ts';
import { cacheVouches } from './check.ts';
import { stop } from './download.ts';
import { brings, callOn, feed, paceRate } from './feed.ts';
import { loadIndex } from './opening.ts';
import { copiesTotal, el, emit, onChange, toast } from './page.ts';
import { getItem, getPlan } from './plans.ts';
import { copyMeta, groupCopies, itemName, recState } from './record.ts';
import { copyEvent, storageReport } from './report.ts';
import { budgetChanged, removeRoll, roomStreaming, savedHere } from './room-list.ts';
import {
  SHARE,
  ahead,
  autoBps,
  budget,
  budgetSet,
  cleanOn,
  levelPick,
  link,
  linkSample,
  movieMs,
  partSize,
  playCopies,
  pref,
  quality,
  setPref,
  setStreamOnly,
  shareOn,
  storeKind,
  streamOnly,
  usedBytes,
  wantWhole
} from './settings.ts';
import { bookSlot, releaseSlot } from './slot.ts';
import { BASE, err, resolved, share, st } from './state.ts';
import { folderHandle, freeSpace, idbDo, revoke, rollDir, root, saveIndex, supports, withLockIfFree } from './store.ts';
import { GRACE_MS, WATCHED_PCT, markWatched, onScreen, remove, removeMany } from './watched.ts';
import { explain, fmtBytes, fmtRate } from './words.ts';

export const core = {
  SHARE,
  ahead,
  cleanOn,
  copiesTotal,
  copyMeta,
  el,
  emit,
  explain,
  fmtBytes,
  fmtRate,
  folderHandle,
  freeSpace,
  getItem,
  GRACE_MS,
  groupCopies,
  idbDo,
  loadIndex,
  markWatched,
  movieMs,
  onChange,
  onScreen,
  playCopies,
  pref,
  quality,
  recState,
  remove,
  removeMany,
  revoke,
  setPref,
  share,
  shareOn,
  levelPick,
  autoLevel: autoBps,
  link,
  linkSample,
  host,
  st,
  stop,
  BASE,
  bookSlot,
  budget,
  callOn,
  err,
  getPlan,
  itemName,
  paceRate,
  feed,
  linkNow: (): number => brings.now,
  partSize,
  releaseSlot,
  resolved,
  rollDir,
  removeRoll,
  root,
  saveIndex,
  toast,
  usedBytes,
  budgetSet,
  wantWhole,
  savedHere,
  roomStreaming,
  cacheVouches,
  storageReport,
  copyEvent,
  budgetChanged,
  withLockIfFree,
  setStreamOnly,
  storeKind,
  streamOnly,
  supports,
  WATCHED_PCT
};
export type Core = typeof core;
