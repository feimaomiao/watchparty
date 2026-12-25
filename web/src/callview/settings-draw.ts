// Settings' parts of the overlay as they are drawn: their store, and what brings it up to date. What their controls do
// is settings.ts's; this imports nothing that does, so whatever changes a setting can ask for it.
import { createStore, keepRows, same } from '../ui/store.ts';
import { draw } from './draw.ts';
import { O, state } from './from-overlay.ts';
import { startMicMeter, stopMicMeter } from './mic.ts';
import { createAsked, settingsShown, type SettingsFrom, type SettingsShown } from './settings-shown.ts';
import { V } from './state.ts';

export const asked = createAsked(Date.now);
const from = (): SettingsFrom => ({
  snap: state.callSnap,
  layout: O.layoutPrefs(),
  pref: (key, otherwise) => O.prefGet(key, otherwise),
  alpha: O.chatAlpha(),
  hideMs: O.dockIdleMs(),
  devices: V.devices,
  testing: !!state.micTest,
  canSink: 'setSinkId' in HTMLMediaElement.prototype
});
export const settingsStore = createStore<SettingsShown>(settingsShown(from()));

/** Runs at each thing the call says, and at each change of a setting. Nothing is made for parts no one sees. */
export function renderSettings(): void {
  hearMic();
  if (!state.setOpen) return;
  const was = settingsStore.get(),
    now = asked.over(settingsShown(from()));
  draw(settingsStore, {
    ...now,
    people: keepRows(was.people, now.people),
    mic: same(was.mic, now.mic),
    cam: same(was.cam, now.cam),
    spk: same(was.spk, now.spk)
  });
}

// ---- the microphone is measured, and held for a test, only while its part is seen ----
/** (A page that doesn't say which part is up shows all of them.) */
export const devicesSeen = (): boolean => state.setOpen && (V.setPart === undefined || V.setPart === 'devices');
function hearMic(): void {
  const { callSnap, micTest } = state,
    heard = (callSnap?.inCall && callSnap.local?.stream) || micTest,
    live = devicesSeen() ? heard?.getAudioTracks()[0] : undefined;
  if (!live) stopMicMeter();
  else if (V.meter?.track !== live) startMicMeter(live);
}
