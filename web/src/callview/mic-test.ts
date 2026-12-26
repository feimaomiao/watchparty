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
    .then(null, () => navigator.mediaDevices.getUserMedia({ audio: true }))
    .then(
      function (st) {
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
export function stopMicTest(): void {
  V.micTestGen++;
  if (!state.micTest) return;
  release(state.micTest);
  state.micTest = null;
  if (V.meter && !state.callSnap?.inCall) stopMicMeter();
}
