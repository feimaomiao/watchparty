// Party room: the player: loading an item, its tracks and subtitles, its volume. A part of the room's page (room.ts says
// what that does): room.html loads it after room.js, and it puts its functions on R (room/app.ts).
import type { RoomPlayer } from './room/app.ts';
import { aheadTick, dropAhead } from './room/player/ahead.ts';
import { renderBar, toggleFullscreen } from './room/player/bar.ts';
import { copyCheck } from './room/player/copies.ts';
import { dropFrame } from './room/player/frame.ts';
import { R } from './room/player/from-room.ts';
import { usualLoadMs } from './room/player/load-time.ts';
import { loadAgain, loadItem, reloadAt, stopItem } from './room/player/load.ts';
import { pickSound, pickSub, toggleCc } from './room/player/menus.ts';
import { report } from './room/player/session.ts';
import { dropSubStyle, renderSubStyle, resetSubStyle, setSubStyle, trySubStyle } from './room/player/sub-style.ts';
import { applyOffset, applySync, hideSyncChip, shiftSubs } from './room/player/sub-timing.ts';
import { setSub } from './room/player/subs.ts';
import { applyVolume, duckLease, duckTo, setVolume, toggleMute } from './room/player/volume.ts';

const player: RoomPlayer = {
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
Object.assign(R, player);
R.ready('player');
