// The room's pure helpers that its scripts in JavaScript take from R; the ones in TypeScript import them. Whoever moves
// the last script that uses one here takes it out.
import { bufferAhead } from '../shared/buffer.ts';
import { clipCurve } from '../shared/clip-curve.ts';
import { directSound } from '../shared/jellyfin.ts';
import { cleanNick, colorForUser, displayName, picPath, validColor } from '../shared/person.ts';
import { cardLine, colorSwatches, cropSquare, heroLines, whoOf } from './home.ts';
import {
  SLOT_WAIT_MS,
  callLine,
  episodePlace,
  hereLine,
  imageUrl,
  infoArt,
  infoMeta,
  slotTakes,
  titleLinger
} from './info.ts';
import {
  HOLE_STUCK_MS,
  LOAD_TIMEOUT_MS,
  atHole,
  farSeek,
  hlsRecovery,
  lateLoad,
  usualLoad,
  visibleMs
} from './loading.ts';
import { clamp } from './numbers.ts';
import { copyGate, piecesSound, playRow } from './play-row.ts';
import {
  GIF_FILTERS,
  SUB_FONTS,
  dropPauseOn,
  duckSetting,
  gifFilter,
  hexRgb,
  parseEmoteSets,
  subStyle,
  subStyleVars
} from './settings.ts';
import { copyBadge, copyFeed, downloadPlan, epWhere, healNext, movieLine } from './shows.ts';
import { timelineNote } from './status-line.ts';
import { cuesAt, parseVtt, syncView, toRoomOffset } from './subtitles.ts';
import { endsAt, targetPos } from './timeline.ts';
import {
  audioPos,
  directSoundOk,
  duckGain,
  ownSub,
  probeCan,
  roomProfile,
  roomSoundPick,
  roomSubPick,
  streamSoundOk,
  subtitleKind
} from './tracks.ts';
import { trueTimeLoader } from './true-time.ts';
import { aheadDue, aheadFits } from './up-next.ts';
import { epLabel, fmtTime, itemTitle } from './words.ts';

export const helpers = {
  GIF_FILTERS,
  HOLE_STUCK_MS, // (this, atHole, farSeek and trueTimeLoader: tests/e2e_hls/stream_restart.js too)
  LOAD_TIMEOUT_MS,
  SLOT_WAIT_MS,
  SUB_FONTS,
  aheadDue,
  aheadFits,
  atHole,
  audioPos,
  bufferAhead,
  callLine,
  cardLine,
  clamp,
  cleanNick,
  clipCurve,
  colorForUser,
  colorSwatches,
  copyBadge,
  copyFeed,
  copyGate,
  cropSquare,
  cuesAt,
  directSound,
  directSoundOk,
  displayName,
  downloadPlan,
  dropPauseOn,
  duckGain,
  duckSetting,
  endsAt,
  epLabel,
  epWhere,
  episodePlace,
  farSeek,
  fmtTime,
  gifFilter,
  healNext,
  hereLine,
  heroLines,
  hexRgb,
  hlsRecovery,
  imageUrl,
  infoArt,
  infoMeta,
  itemTitle,
  lateLoad,
  movieLine,
  ownSub,
  parseEmoteSets,
  parseVtt,
  picPath,
  piecesSound,
  playRow,
  probeCan,
  roomProfile,
  roomSoundPick,
  roomSubPick,
  slotTakes,
  streamSoundOk,
  subStyle,
  subStyleVars,
  subtitleKind,
  syncView,
  targetPos,
  timelineNote,
  titleLinger,
  toRoomOffset,
  trueTimeLoader,
  usualLoad,
  validColor,
  visibleMs,
  whoOf
};
