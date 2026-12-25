// The microphone's test in Settings, before a join.
import { state } from '../overlay/page/core.ts';
import { refreshDevices } from './devices.ts';
import { stopMicMeter } from './mic.ts';
import { callNotify } from './page.ts';
import { renderSettings } from './settings-draw.ts';
import { V } from './state.ts';

function release(st: MediaStream): void {
  for (const t of st.getTracks()) t.stop();
}
export function startMicTest(): void {
  if (!navigator.mediaDevices?.getUserMedia) return;
  const audio = window.__wpCall?.micConstraints?.() ?? true;
  const gen = ++V.micTestGen;
  navigator.mediaDevices
    .getUserMedia({ audio })
    .then(null, () => navigator.mediaDevices.getUserMedia({ audio: true })) // chosen mic gone: default
    .then(
      function (st) {
        // stopped (settings closed, Join, a newer test) while the browser asked: never hold the mic twice
        if (gen !== V.micTestGen) {
          release(st);
          return;
        }
        stopMicTest();
        state.micTest = st;
        refreshDevices(); // names appear now
        renderSettings();
      },
      () => callNotify("Couldn't open the microphone for a test (permission?).")
    );
}
// Released on stop, when settings close, on join (never hold the mic twice) and on group leave.
export function stopMicTest(): void {
  V.micTestGen++; // a test still being asked won't land
  if (!state.micTest) return;
  release(state.micTest);
  state.micTest = null;
  if (V.meter && !state.callSnap?.inCall) stopMicMeter();
}
