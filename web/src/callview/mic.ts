// The microphone's level in Settings.
import { state } from '../overlay/page/core.ts';
import { named } from './page.ts';
import { V } from './state.ts';

const meterBar = () => state.setPanel?.querySelector<HTMLElement>(named('callmeter'));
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
      bar = meterBar(),
      meter = (V.meter = { ac, raf: 0, track: t });
    const step = function (): void {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const x of buf) sum += x * x;
      // a scale, not a width: the compositor moves it, no layout every frame
      if (bar) bar.style.transform = 'scaleX(' + Math.min(1, Math.round(Math.sqrt(sum / buf.length) * 400) / 100) + ')';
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
  const bar = meterBar();
  if (bar) bar.style.transform = 'scaleX(0)';
}
