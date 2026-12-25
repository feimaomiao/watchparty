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
 * One script: its modules are in call/. session.ts (in and out, the server's messages), pairs.ts (one connection each),
 * links.ts (what a link carries, once a second), devices.ts, sound.ts, photos.ts, relay-probe.ts, and what each of them
 * needs. A module does nothing as it loads but make what is its own (state.ts reads what this browser kept). The rest
 * waits for somebody to join, for a first photo, or for the server to offer the probe. */
import { offerCall } from './call/api.ts';
import { relayStart, relayTake } from './call/relay-probe.ts';
import { leave, rejoinMark } from './call/session.ts';
import { S } from './call/state.ts';
import { AV, collectStats } from './call/stats.ts';
import { BOOST, DUCK, dbOf } from './call/voice.ts';

// 1. for the tests: what they read of the call, and the numbers they change (the Node tests import the modules)
const forTests = { AV, BOOST, DUCK, collectStats, dbOf, relayStart, relayTake };
window.__WP_CALL_TEST__ = forTests;

function start(): void {
  window.__wpCallStarted = true;
  window.addEventListener('pagehide', function () {
    if (S.inCall && S.room) rejoinMark({ room: S.room, cam: S.cam, t: Date.now() }); // a reload rejoins
    if (S.inCall) leave('pagehide');
  });
  offerCall();
}
// 2. window.__wpCall, which the overlay subscribes to and hands the frames it kept: last, once the call can answer
if (!window.__wpCallStarted) start();

declare global {
  interface Window {
    __WP_CALL_TEST__?: typeof forTests;
  }
}
