import { listDevices } from '../shared/devices.ts';
import { renderSettings } from './settings-draw.ts';
import { V } from './state.ts';

export function refreshDevices(): void {
  (window.__wpCall?.listDevices?.() ?? listDevices()).then(
    function (d) {
      V.devices = d;
      renderSettings();
    },
    () => {}
  );
}
