/* Watch-party voice/video call — an opt-in mesh of browser-to-browser WebRTC connections among
 * the members of a party room. The watchparty server only INTRODUCES peers (call-join /
 * call-state / rtc relay over the chat socket); media, caps, pressure and every renegotiation
 * after the first go peer-to-peer over each pair's `ctl` data channel, so a chat-socket blip or
 * a server restart doesn't touch a call that's already up.
 *
 * Quality: each link's sender runs at min(my upload cap, the peer's download cap, adaptation).
 * Adaptation reads the MOVIE's health (window.__wpPlayHealth from stall-telemetry.js) and gives
 * way before the movie has to: camera first, audio keeps a 24 kbps floor. It never pauses, seeks
 * or touches the movie's quality.
 *
 * The parts are in call/: session.ts (in and out, the server's messages), pairs.ts (one connection each), links.ts
 * (what a link carries, once a second), devices.ts, sound.ts, and what each of them needs. */
import { api } from './call/api.ts';
import type { CallCore } from './call/app.ts';
import { sizeConstraints } from './call/devices.ts';
import { reapplyVideo } from './call/links.ts';
import {
  isOfferer,
  isPolite,
  newCallId,
  preferCodec,
  rejoinPlan,
  rtcConfig,
  sigRoute,
  withDtx
} from './call/pairing.ts';
import { C } from './call/parts.ts';
import {
  STILL,
  captureShort,
  captureTarget,
  holdForPhotos,
  photoSize,
  photosAllOn,
  stillPick
} from './call/picture.ts';
import {
  initialAdapt,
  initialPeerDown,
  linkFree,
  nextTier,
  piecesSafe,
  pressureFromHealth,
  shedOrder
} from './call/pressure.ts';
import { leave, rejoinMark } from './call/session.ts';
import { S, log, memberOf, reportError, track, wsSend } from './call/state.ts';
import { AV, avWatch, collectStats, flowStep, statsDelta } from './call/stats.ts';
import {
  AUDIO,
  MOVIE_V,
  PURE_LOG_HOLD_MS,
  VIDEO,
  askLimit,
  capsIdx,
  capsJson,
  capsText,
  displayTier,
  effectiveCap,
  encodingFor,
  parseCaps,
  pureDue,
  pureLine,
  receiveCeil,
  sendLimit,
  tierForDisplay,
  tierIndex
} from './call/tiers.ts';
import { emit } from './call/view.ts';
import { BOOST, DB_SILENT, DUCK, boostVerdict, dbOf, duckStep } from './call/voice.ts';
import { PIECES_SAFE_S } from './shared/buffer.ts';
import { clipCurve } from './shared/clip-curve.ts';
import { own } from './shared/dict.ts';

const helpers = {
  VIDEO,
  AUDIO,
  MOVIE_V,
  tierIndex,
  encodingFor,
  collectStats,
  statsDelta,
  AV,
  avWatch,
  flowStep,
  tierForDisplay,
  displayTier,
  receiveCeil,
  sendLimit,
  askLimit,
  pureLine,
  pureDue,
  PURE_LOG_HOLD_MS,
  capsText,
  linkFree,
  PIECES_SAFE_S,
  piecesSafe,
  effectiveCap,
  pressureFromHealth,
  shedOrder,
  initialAdapt,
  initialPeerDown,
  nextTier,
  newCallId,
  isOfferer,
  isPolite,
  sigRoute,
  parseCaps,
  capsJson,
  capsIdx,
  rejoinPlan,
  captureTarget,
  captureShort,
  holdForPhotos,
  photoSize,
  STILL,
  stillPick,
  photosAllOn,
  withDtx,
  preferCodec,
  DUCK,
  DB_SILENT,
  dbOf,
  duckStep,
  BOOST,
  boostVerdict,
  rtcConfig,
  softClipCurve: clipCurve
};
window.__WP_CALL_TEST__ = helpers;

// What the parts use of the core.
const core: CallCore = {
  // call photos (spec 2026-10-10): relayed by the server in base64 parts, never stored there
  PHOTO_MAX: { w: 3840, h: 2160 },
  PHOTO_PART: 192 * 1024, // base64 chars per call-photo-part frame (server cap 256 KB)
  PHOTO_WAIT_MS: 20000, // a photo that hasn't arrived by then has failed
  S,
  STILL,
  emit,
  log,
  memberOf,
  newCallId,
  own,
  photoSize,
  photosAllOn,
  reapplyVideo,
  reportError,
  sizeConstraints,
  stillPick,
  track,
  wsSend
};

function start(): void {
  window.__wpCallStarted = true;
  window.addEventListener('pagehide', function () {
    if (S.inCall && S.room) rejoinMark({ room: S.room, cam: S.cam, t: Date.now() }); // a reload rejoins
    if (S.inCall) leave('pagehide');
  });
  window.__wpCallApp = Object.assign(C, core);
  window.__wpCall = api;
  try {
    window.dispatchEvent(new Event('wp-call-ready'));
  } catch {} // overlay flushes queued frames
}
if (!window.__wpCallStarted) start();
