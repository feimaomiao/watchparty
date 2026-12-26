import type { DeviceList } from '../call/devices.ts';
import type { DeviceKind } from '../call/types.ts';
import { renderSettings } from './settings-draw.ts';
import { V } from './state.ts';

const KINDS: Readonly<Record<MediaDeviceKind, DeviceKind>> = {
  audioinput: 'mic',
  videoinput: 'cam',
  audiooutput: 'spk'
};
async function listHere(): Promise<DeviceList> {
  const o: DeviceList = { mic: [], cam: [], spk: [], labeled: false };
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
      renderSettings();
    },
    () => {}
  );
}
