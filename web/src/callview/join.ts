import { joinFailure } from '../call/errors.ts';
import type { Snapshot } from '../call/view.ts';
import { callButtonView } from '../overlay/call.ts';
import { state } from '../overlay/page/core.ts';
import { thrown } from '../shared/errors.ts';
import { stopMicTest } from './mic-test.ts';
import { callNotify } from './page.ts';
import { noJoin } from './words.ts';

export function errText(e: unknown): string {
  const { name, message } = thrown(e);
  return name || message || String(e);
}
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
    if (why === 'cancelled') return false;
    tell('join-fail', e);
    callNotify(noJoin(why, location));
    return false;
  };
  // join() must run synchronously inside the click: call.js creates its AudioContext there.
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
      if (!cam || joinFailure(e) !== 'device') return fail(e);
      return c.join({ cam: false }).then(function () {
        tell('join-fallback', e);
        callNotify('Camera unavailable — joined with voice only.');
        return true;
      }, fail);
    }
  );
}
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
