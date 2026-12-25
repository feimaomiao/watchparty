// The microphone in Settings: its level, and the test before a join.
import { state } from './from-overlay.ts';
import { refreshDevices } from './devices.ts';
import { callEl, callNotify, callPart } from './page.ts';
import { renderSettings } from './settings.ts';
import { V } from './state.ts';

// Level meter on one mic track (the call's raw mic, or the pre-join test); restarted when
// that track changes (a device or processing switch swaps it).
export function startMicMeter(t: MediaStreamTrack): void {
  stopMicMeter();
  if (!window.AudioContext) return;
  try {
    const ac = new AudioContext(),
      an = ac.createAnalyser();
    an.fftSize = 512;
    ac.createMediaStreamSource(new MediaStream([t])).connect(an);
    const buf = new Float32Array(an.fftSize),
      bar = callPart('callmeter'),
      meter = (V.meter = { ac, raf: 0, track: t });
    const step = function (): void {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const x of buf) sum += x * x;
      // a scale, not a width: the compositor moves it, no layout every frame
      bar.style.transform = 'scaleX(' + Math.min(1, Math.round(Math.sqrt(sum / buf.length) * 400) / 100) + ')';
      meter.raf = requestAnimationFrame(step);
    };
    step();
    ac.resume().then(null, () => {});
  } catch {
    V.meter = null;
  }
}
export function stopMicMeter(): void {
  if (!V.meter) return;
  cancelAnimationFrame(V.meter.raf);
  V.meter.ac.close().then(null, () => {});
  V.meter = null;
  const bar = callEl('callmeter');
  if (bar) bar.style.transform = 'scaleX(0)';
}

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
