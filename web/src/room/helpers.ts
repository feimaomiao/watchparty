// The room's pure helpers that its scripts in JavaScript take from R; the ones in TypeScript import them. Whoever moves
// the last script that uses one here takes it out.
import { cleanNick, colorForUser, displayName, picPath, validColor } from '../shared/person.ts';
import { cardLine, colorSwatches, cropSquare, heroLines, whoOf } from './home.ts';
import { imageUrl, infoArt } from './info.ts';
import { HOLE_STUCK_MS, atHole, farSeek } from './loading.ts';
import { clamp } from './numbers.ts';
import { GIF_FILTERS, dropPauseOn, duckSetting, gifFilter, hexRgb, parseEmoteSets } from './settings.ts';
import { epWhere } from './shows.ts';
import { trueTimeLoader } from './true-time.ts';
import { fmtTime } from './words.ts';

export const helpers = {
  GIF_FILTERS,
  HOLE_STUCK_MS, // (this, atHole, farSeek and trueTimeLoader: tests/e2e_hls/stream_restart.js too)
  atHole,
  cardLine,
  clamp,
  cleanNick,
  colorForUser,
  colorSwatches,
  cropSquare,
  displayName,
  dropPauseOn,
  duckSetting,
  epWhere,
  farSeek,
  fmtTime,
  gifFilter,
  heroLines,
  hexRgb,
  imageUrl,
  infoArt,
  parseEmoteSets,
  picPath,
  trueTimeLoader,
  validColor,
  whoOf
};
