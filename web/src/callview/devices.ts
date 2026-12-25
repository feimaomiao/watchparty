// ---- devices ---- (Settings: the microphone, the camera, the speaker)
import type { DeviceList } from '../call/devices.ts';
import type { DeviceKind } from '../call/types.ts';
import type { Snapshot } from '../call/view.ts';
import { O, state } from './from-overlay.ts';
import { at, inputAt, selectAt } from './page.ts';
import { V } from './state.ts';
import { deviceOptions } from './words.ts';

const none = (): DeviceList => ({ mic: [], cam: [], spk: [], labeled: false });

type Local = Snapshot['local'];
interface DevState {
  dev: Local['dev'];
  miss: Partial<Local['devMiss']>; // chosen, and not there
  proc: Local['proc'];
  canSink: boolean;
}
/** What is chosen: the call says it, and before call.js is there what this browser kept. */
function devState(): DevState {
  const l = state.callSnap?.local;
  if (l?.dev) return { dev: l.dev, miss: l.devMiss, proc: l.proc, canSink: l.canSink };
  const on = (key: string): boolean => O.prefGet(key, '1') !== '0';
  return {
    dev: { mic: O.prefGet('wp_dev_mic', ''), cam: O.prefGet('wp_dev_cam', ''), spk: O.prefGet('wp_dev_spk', '') },
    miss: {},
    canSink: 'setSinkId' in HTMLMediaElement.prototype,
    proc: { ns: on('wp_mic_ns'), agc: on('wp_mic_agc'), ec: on('wp_mic_ec') }
  };
}
const KINDS: Readonly<Record<MediaDeviceKind, DeviceKind>> = {
  audioinput: 'mic',
  videoinput: 'cam',
  audiooutput: 'spk'
};
// (as call/devices.ts listDevices, for while call.js isn't there)
async function listHere(): Promise<DeviceList> {
  const o = none();
  if (!navigator.mediaDevices?.enumerateDevices) return o;
  for (const d of await navigator.mediaDevices.enumerateDevices()) {
    if (!d.deviceId) continue;
    o[KINDS[d.kind]]?.push({ id: d.deviceId, label: d.label });
    if (d.label) o.labeled = true;
  }
  return o;
}
export function refreshDevices(): void {
  (window.__wpCall?.listDevices?.() ?? listHere()).then(
    function (d) {
      V.devices = d;
      O.renderSettings();
    },
    () => {}
  );
}
// Options rebuilt only when the list changed, and never while the <select> has focus: replacing
// the options closes an open dropdown under the user (the first click after opening Settings,
// while enumerateDevices was still answering). The blur/change handlers re-render.
// "System default" first; a chosen device that's gone stays listed as missing.
function fillDevices(sel: HTMLSelectElement, kind: DeviceKind, list: DeviceList['mic'], cur: string): void {
  const { sig, options } = deviceOptions(kind, list, cur),
    inUse = document.activeElement === sel;
  if (sel.getAttribute('data-sig') !== sig && (!inUse || !sel.options.length)) {
    sel.setAttribute('data-sig', sig);
    sel.textContent = '';
    for (const [value, text] of options) {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = text;
      sel.appendChild(o);
    }
  }
  if (!inUse) sel.value = cur || '';
}
export function renderDevices(s: HTMLElement, inCall: boolean): void {
  const d = V.devices ?? none(),
    { dev, miss, proc, canSink } = devState();
  for (const kind of ['mic', 'cam', 'spk'] as const) fillDevices(selectAt(s, 'dev' + kind), kind, d[kind], dev[kind]);
  at(s, 'spksec').style.display = canSink ? '' : 'none';
  const note = function (name: string, text: string): void {
    const el = at(s, name);
    el.textContent = text;
    el.style.display = text ? '' : 'none';
  };
  note('micnote', miss?.mic ? 'Chosen microphone not found — using the system default.' : '');
  note('camnote', miss?.cam ? 'Chosen camera not found — using the system default.' : '');
  note('spknote', miss?.spk ? 'Chosen speaker not available — using the system default.' : '');
  note('devnote', d.labeled ? '' : 'Device names appear once the microphone is allowed (Test mic, or join the call).');
  for (const k of ['ns', 'ec', 'agc'] as const) inputAt(s, 'proc' + k).checked = !!proc[k];
  const mt = at(s, 'mictest');
  mt.style.display = inCall ? 'none' : '';
  mt.textContent = state.micTest ? 'Stop test' : 'Test mic';
  mt.classList.toggle('wp-cb--on', !!state.micTest);
}
