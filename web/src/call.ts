import { offerCall } from './call/api.ts';
import { relayStart, relayTake } from './call/relay-probe.ts';
import { leave, rejoinMark } from './call/session.ts';
import { S } from './call/state.ts';
import { AV, collectStats } from './call/stats.ts';
import { BOOST, DUCK, dbOf } from './call/voice.ts';

const forTests = { AV, BOOST, DUCK, collectStats, dbOf, relayStart, relayTake };
window.__WP_CALL_TEST__ = forTests;

function start(): void {
  window.__wpCallStarted = true;
  window.addEventListener('pagehide', function () {
    if (S.inCall && S.room) rejoinMark({ room: S.room, cam: S.cam, t: Date.now() });
    if (S.inCall) leave('pagehide');
  });
  offerCall();
}
if (!window.__wpCallStarted) start();

declare global {
  interface Window {
    __WP_CALL_TEST__?: typeof forTests;
  }
}
