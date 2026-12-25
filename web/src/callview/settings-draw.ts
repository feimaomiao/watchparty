// Settings' parts of the overlay as they are drawn: their store, and what brings it up to date. What their controls do
// is settings.ts's; this imports nothing that does, so whatever changes a setting can ask for it.
import { state } from '../overlay/page/core.ts';
import { chatAlpha, dockIdleMs, layoutPrefs, prefGet } from '../overlay/page/prefs.ts';
import { draw } from '../ui/draw.ts';
import { createStore, keepRows, same } from '../ui/store.ts';
import { dockStore } from './dock-store.ts';
import { startMicMeter, stopMicMeter } from './mic.ts';
import { createAsked, settingsShown, type SettingsFrom, type SettingsShown } from './settings-shown.ts';
import { V } from './state.ts';

export const asked = createAsked(Date.now);
const from = (): SettingsFrom => ({
  snap: state.callSnap,
  layout: layoutPrefs(),
  pref: (key, otherwise) => prefGet(key, otherwise),
  alpha: chatAlpha(),
  hideMs: dockIdleMs(),
  devices: V.devices,
  testing: !!state.micTest,
  canSink: 'setSinkId' in HTMLMediaElement.prototype
});
export const settingsStore = createStore<SettingsShown>(settingsShown(from()));

/** Runs at each thing the call says, and at each change of a setting. Nothing is made for parts no one sees. */
export function renderSettings(): void {
  hearMic();
  if (!dockStore.get().settings) return;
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
export const devicesSeen = (): boolean =>
  dockStore.get().settings && (V.setPart === undefined || V.setPart === 'devices');
function hearMic(): void {
  const { callSnap, micTest } = state,
    heard = (callSnap?.inCall && callSnap.local?.stream) || micTest,
    live = devicesSeen() ? heard?.getAudioTracks()[0] : undefined;
  if (!live) stopMicMeter();
  else if (V.meter?.track !== live) startMicMeter(live);
}
