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
import { offerCall } from './call/api.ts';
import type { CallCore } from './call/app.ts';
import { sizeConstraints } from './call/devices.ts';
import { reapplyVideo } from './call/links.ts';
import { newCallId } from './call/pairing.ts';
import { C } from './call/parts.ts';
import { STILL, photoSize, photosAllOn, stillPick } from './call/picture.ts';
import { leave, rejoinMark } from './call/session.ts';
import { S, log, memberOf, reportError, track, wsSend } from './call/state.ts';
import { AV, collectStats } from './call/stats.ts';
import { emit } from './call/view.ts';
import { BOOST, DUCK, dbOf } from './call/voice.ts';

// What the browser tests read of the call, and the numbers they change (the Node tests import the modules).
window.__WP_CALL_TEST__ = { AV, BOOST, DUCK, collectStats, dbOf };

// What the parts use of the core.
const core: CallCore = {
  S,
  emit,
  log,
  memberOf,
  reapplyVideo,
  reportError,
  sizeConstraints,
  track,
  wsSend
};
// What only the parts from before the TypeScript ones read here (`own`: both of them): a browser may still have one of
// those when this file is new. It goes at the deploy after the one that brings this.
const forOldParts = {
  PHOTO_MAX: { w: 3840, h: 2160 },
  PHOTO_PART: 192 * 1024,
  PHOTO_WAIT_MS: 20000,
  STILL,
  newCallId,
  own: (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key),
  photoSize,
  photosAllOn,
  stillPick
};

function start(): void {
  window.__wpCallStarted = true;
  window.addEventListener('pagehide', function () {
    if (S.inCall && S.room) rejoinMark({ room: S.room, cam: S.cam, t: Date.now() }); // a reload rejoins
    if (S.inCall) leave('pagehide');
  });
  window.__wpCallApp = Object.assign(C, forOldParts, core);
  offerCall();
}
if (!window.__wpCallStarted) start();
