export type DeviceKind = 'mic' | 'cam' | 'spk';
/** What there is to choose from. A browser that hasn't been asked for a camera or a mic yet gives no labels. */
export type DeviceList = Record<DeviceKind, { id: string; label: string }[]> & { labeled: boolean };
const KINDS: Readonly<Record<MediaDeviceKind, DeviceKind>> = {
  audioinput: 'mic',
  videoinput: 'cam',
  audiooutput: 'spk'
};
export async function listDevices(): Promise<DeviceList> {
  const out: DeviceList = { mic: [], cam: [], spk: [], labeled: false };
  if (!navigator.mediaDevices?.enumerateDevices) return out;
  for (const d of await navigator.mediaDevices.enumerateDevices()) {
    const kind = KINDS[d.kind];
    if (!kind || !d.deviceId) continue;
    if (d.label) out.labeled = true;
    out[kind].push({ id: d.deviceId, label: d.label || '' });
  }
  return out;
}
