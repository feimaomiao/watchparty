// Into the call: by its button, or again after a reload.
import { joinFailure } from '../call/errors.ts';
import type { Snapshot } from '../call/view.ts';
import { callButtonView } from '../overlay/call.ts';
import { state } from '../overlay/page/core.ts';
import { thrown } from '../shared/errors.ts';
import { stopMicTest } from './mic-test.ts';
import { callNotify } from './page.ts';
import { noJoin } from './words.ts';

/** What telemetry says of an error. */
export function errText(e: unknown): string {
  const { name, message } = thrown(e);
  return name || message || String(e);
}
// Join (or start) the call, camera on or off. A camera that is denied or busy fails getUserMedia for the
// whole join, so that case retries with voice only.
// Resolves true once in the call; failures get a pop-up.
export function joinCall(cam: boolean): Promise<boolean> {
  const c = window.__wpCall,
    snap = state.callSnap;
  if (!c || !snap || snap.inCall || callButtonView(snap).disabled) return Promise.resolve(false);
  stopMicTest(); // never hold the mic twice (some USB mics refuse)
  const method = cam ? 'video' : 'voice';
  const tell = function (ev: string, e?: unknown): void {
    c.reportEvent?.({ ev, method, err: e ? errText(e) : undefined });
  };
  const fail = function (e: unknown): boolean {
    const why = joinFailure(e);
    if (why === 'cancelled') return false; // left while the browser asked: nothing to say
    tell('join-fail', e);
    callNotify(noJoin(why, location));
    return false;
  };
  // join() runs synchronously inside the click (call.js creates its AudioContext there); a
  // synchronous throw still lands in fail() (reported + a pop-up), never a dead button
  let first: Promise<void>;
  try {
    first = c.join({ cam });
  } catch (e) {
    first = Promise.reject(e instanceof Error ? e : new Error(errText(e)));
  }
  return first.then(
    function () {
      tell('join-ok');
      return true;
    },
    function (e: unknown) {
      // a camera that is denied or busy fails the whole join: again with voice only
      if (!cam || joinFailure(e) !== 'device') return fail(e);
      return c.join({ cam: false }).then(function () {
        tell('join-fallback', e);
        callNotify('Camera unavailable — joined with voice only.');
        return true;
      }, fail);
    }
  );
}
// After a reload mid-call: call.js says (once, when the room is known) whether this tab left a
// call in this room moments ago; if so join again the same way (camera on/off).
export function maybeRejoin(snap: Snapshot): void {
  const c = window.__wpCall;
  if (!c || snap.inCall) return;
  const plan = c.takeRejoin?.();
  if (!plan) return;
  setTimeout(function () {
    c.reportEvent?.({ ev: 'rejoin', method: plan.cam ? 'video' : 'voice' });
    void joinCall(plan.cam).then(function (ok) {
      if (ok) callNotify('Rejoined the call after the page reloaded.');
    });
  }, 0);
}
