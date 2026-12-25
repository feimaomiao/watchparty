// The player: loading an item, its tracks and subtitles, its volume.
import type { RoomPlayer } from '../app.ts';
import { aheadTick, dropAhead } from '../player/ahead.ts';
import { renderBar, toggleFullscreen } from '../player/bar.ts';
import { copyCheck } from '../player/copies.ts';
import { dropFrame } from '../player/frame.ts';
import { usualLoadMs } from '../player/load-time.ts';
import { loadAgain, loadItem, reloadAt, stopItem } from '../player/load.ts';
import { pickSound, pickSub, toggleCc } from '../player/menus.ts';
import { report } from '../player/session.ts';
import { dropSubStyle, renderSubStyle, resetSubStyle, setSubStyle, trySubStyle } from '../player/sub-style.ts';
import { applyOffset, applySync, hideSyncChip, shiftSubs } from '../player/sub-timing.ts';
import { setSub } from '../player/subs.ts';
import { applyVolume, duckLease, duckTo, setVolume, toggleMute } from '../player/volume.ts';

export const player: RoomPlayer = {
  loadItem,
  loadAgain,
  reloadAt,
  stopItem,
  dropFrame,
  copyCheck,
  aheadTick,
  dropAhead,
  usualLoadMs,
  report,
  renderBar,
  setSub,
  pickSound,
  pickSub,
  shiftSubs,
  applyOffset,
  applySync,
  hideSyncChip,
  renderSubStyle,
  trySubStyle,
  setSubStyle,
  dropSubStyle,
  resetSubStyle,
  toggleCc,
  setVolume,
  applyVolume,
  toggleMute,
  duckTo,
  duckLease,
  toggleFullscreen
};
