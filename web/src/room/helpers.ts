// The room's pure helpers that its scripts in JavaScript take from R; the ones in TypeScript import them. Whoever moves
// the last script that uses one here takes it out.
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
import { HOLE_STUCK_MS, atHole, farSeek } from './loading.ts';
import { clamp } from './numbers.ts';
import { GIF_FILTERS, dropPauseOn, duckSetting, gifFilter, hexRgb, parseEmoteSets } from './settings.ts';
import { copyBadge, copyFeed, downloadPlan, epWhere, healNext, movieLine } from './shows.ts';
import { targetPos } from './timeline.ts';
import { trueTimeLoader } from './true-time.ts';
import { epLabel, fmtTime } from './words.ts';

export const helpers = {
  GIF_FILTERS,
  HOLE_STUCK_MS, // (this, atHole, farSeek and trueTimeLoader: tests/e2e_hls/stream_restart.js too)
  SLOT_WAIT_MS,
  atHole,
  callLine,
  cardLine,
  clamp,
  cleanNick,
  colorForUser,
  colorSwatches,
  copyBadge,
  copyFeed,
  cropSquare,
  displayName,
  downloadPlan,
  dropPauseOn,
  duckSetting,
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
  imageUrl,
  infoArt,
  infoMeta,
  movieLine,
  parseEmoteSets,
  picPath,
  slotTakes,
  targetPos,
  titleLinger,
  trueTimeLoader,
  validColor,
  whoOf
};
