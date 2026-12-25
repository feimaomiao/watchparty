// What Settings' Chat, Call and Devices show, and what their controls do (web/src/callview/settings*.ts), without the
// page. Run: node tests/web/test-callview-settings.ts. How it looks: tests/harness/render-test-callui.html and -layout.html.
import assert from 'node:assert';
import { mock } from 'node:test';
import type { PeerView, Snapshot } from '../../web/src/call/view.ts';
import type { SettingsFrom } from '../../web/src/callview/settings-shown.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { person as someone, snapshot } from './call-snapshot.ts';
import { there } from './typed.ts';

const eq = (name: string, got: unknown, want: unknown) => assert.deepStrictEqual(got, want, name);

// ---- a page, as much of it as these modules see ----
type Heard = Map<string, (e?: object) => void>;
const heard: { window: Heard; devices: Heard } = { window: new Map(), devices: new Map() };
const listen = (to: Heard) => (kind: string, does: (e?: object) => void) => to.set(kind, does);
const body = new Set<string>();
const kept = new Map<string, string>(); // localStorage
const times = { dockLook: 0, listed: 0 };
interface Track {
  held: boolean;
  stop: () => void;
}
const opened: Track[] = []; // microphones, each with whether it is still held
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value)
  },
  location: { origin: 'https://wp.example' },
  HTMLMediaElement: class {},
  document: {
    activeElement: null,
    body: {
      classList: { contains: (c: string) => body.has(c), add: (c: string) => body.add(c) },
      style: { setProperty() {} }
    }
  }
});
Object.defineProperty(globalThis, 'navigator', {
  value: {
    mediaDevices: {
      addEventListener: listen(heard.devices),
      enumerateDevices() {
        times.listed++;
        return Promise.resolve([{ kind: 'audioinput', deviceId: 'm1', label: 'Desk mic' }]);
      },
      getUserMedia() {
        const track: Track = { held: true, stop: () => (track.held = false) };
        opened.push(track);
        return Promise.resolve({ getTracks: () => [track], getAudioTracks: () => [track] });
      }
    }
  }
});
Object.assign(globalThis, {
  window: { addEventListener: listen(heard.window), __wpHost: { infoUp: () => true } } // (the dock stays)
});
const { call, chat, devices, hearSettings } = await import('../../web/src/callview/settings.ts');
const { renderSettings, settingsStore: store } = await import('../../web/src/callview/settings-draw.ts');
const { createAsked, settingsShown } = await import('../../web/src/callview/settings-shown.ts');
const { V } = await import('../../web/src/callview/state.ts');
const { setDoers } = await import('../../web/src/overlay/page/asks.ts');
const { state } = await import('../../web/src/overlay/page/core.ts');
const { camPicks, layoutPrefs, prefGet } = await import('../../web/src/overlay/page/prefs.ts');
setDoers({ relayout: renderSettings, redrawNames() {} });
const dock = {
  contains: () => false,
  offsetWidth: -1, // (as wide as it was: state.dockW)
  classList: { contains: () => false, toggle: (cls: string) => void (cls === 'wp-dock--gone' && times.dockLook++) }
};
Object.assign(state, { user: 'me', dock, dockAwake: true });
const laid = layoutPrefs();
const now = () => store.get();
const settled = () => new Promise(done => setImmediate(done));
/** The page's Settings open, close, or show another part. */
const sheet = (open: boolean, part?: string) => there(heard.window.get('wp-settings'))({ detail: { open, part } });

const person = (name: string, more?: Partial<PeerView>) => someone({ name, user: name, ...more });
const inCall = (peers: Record<string, PeerView>) =>
  snapshot({
    inCall: true,
    caps: { up: { v: 'high', a: 64000 }, down: { v: 'med', a: 32000 } },
    prio: 'cams',
    peers,
    photos: { mine: true, allOn: false, off: ['Bob'] },
    local: {
      dev: { mic: 'm9', cam: '', spk: '' },
      devMiss: { mic: true, cam: false, spk: false },
      proc: { ns: true, ec: false, agc: true },
      voiceIso: { want: true, state: 'failed', err: 'no worklet' }
    }
  });
const shown = (snap: Snapshot | null, more?: Partial<SettingsFrom>) =>
  settingsShown({
    snap,
    layout: laid,
    pref: prefGet,
    alpha: 0.42,
    hideMs: 3000,
    devices: null,
    testing: false,
    canSink: true,
    ...more
  });

// ---- what they show: before there is a call it is what this browser kept ----
const alone = shown(null);
eq('nobody is listed', [alone.inCall, alone.people], [false, []]);
eq('the slider is at one of its steps', alone.idle, '40');
eq('never', shown(null, { hideMs: 0 }).hideAfter, '0');
eq('on unless it was turned off', [alone.toasts, alone.stickers, alone.ns, alone.ec, alone.agc], Array(5).fill(true));
eq('off unless it was turned on', [alone.photos, alone.isolation], [false, false]);
eq('the browser has not said what they are called', alone.named, false);

// ---- in a call it is what the call says ----
const said = shown(inCall({ a: person('Bob', { vol: 1.234, localMute: true }) }));
eq(
  'its limits',
  [said.sendVideo, said.sendSound, said.getVideo, said.getSound, said.tight],
  ['high', '64000', 'med', '32000', 'cams']
);
eq('its microphone', [said.micMissing, said.mic.options.at(-1)], [true, ['m9', '(chosen device — not connected)']]);
eq('its ticks', [said.ns, said.ec, said.agc, said.photos, said.isolation], [true, false, true, true, true]);
eq('whom photos wait for', said.photosSay, 'Waiting for: Bob.');
eq('why there is no isolation', said.isolationSays, "Couldn't start (no worklet), so your normal microphone is on.");
eq('a person', said.people, [{ key: 'Bob', name: 'Bob', volume: 123, muted: true, camera: '' }]);
// (volume and camera are kept by account; a call id stands in for a guest, and a name is only a name)
laid.pick = Object.assign(dict<string>(), { constructor: 'pin' });
eq(
  'one row for an account that is in it twice',
  shown(inCall({ a: person('Bob'), b: person('Bob'), c: person('constructor'), d: person('') })).people.map(p => [
    p.key,
    p.name,
    p.camera
  ]),
  [
    ['Bob', 'Bob', ''],
    ['constructor', 'constructor', 'pin'],
    ['d', 'd', '']
  ]
);
laid.pick = dict();

// ---- a tick that takes a moment stays as it was left ----
{
  let at = 0;
  const asked = createAsked(() => at),
    call = (ec: boolean) => asked.over({ ...said, ec }).ec;
  asked.ask('ec', true);
  eq('the call still says the old one', [call(false), call(false)], [true, true]);
  eq('it says so too: from now on it is what the call says', [call(true), call(false)], [true, false]);
  asked.ask('ec', true);
  at = 3000;
  eq('it did not come to it', call(false), false);
}

// ---- opened, and what is drawn again ----
hearSettings();
await settled();
eq('closed: nothing is asked', times.listed, 0);
state.callSnap = inCall({ a: person('Bob'), b: person('Eve') });
renderSettings();
eq('closed: nothing is made', now().people, []);
sheet(true, 'call');
await settled();
eq(
  'open: the call, and the devices as they are now',
  [now().people.length, times.listed, now().mic.options.length],
  [2, 1, 3]
);
eq('the dock stays while it is up', times.dockLook, 1);
const was = now();
let drawn = 0;
const stop = store.subscribe(() => drawn++);
state.callSnap = inCall({ a: person('Bob', { level: 0.4 }), b: person('Eve') });
renderSettings();
eq('somebody speaks: nothing in here changed', [drawn, now() === was], [0, true]);
state.callSnap = inCall({ a: person('Bob'), b: person('Eve', { vol: 2 }) });
renderSettings();
eq(
  'one row is new, the other the same',
  [drawn, now().people[0] === was.people[0], now().people[1]?.volume],
  [1, true, 200]
);
eq('the lists of devices too', now().mic === was.mic && now().cam === was.cam, true);
stop();

// ---- what the controls ask of the call ----
const asks: unknown[][] = [];
const ask =
  (name: string) =>
  (...a: unknown[]) => {
    asks.push([name, ...a]);
    return Promise.resolve();
  };
Object.assign(window, {
  __wpCall: {
    setCaps: ask('setCaps'),
    setPeerVolume: ask('setPeerVolume'),
    setDevice: ask('setDevice'),
    setMicProcessing: ask('setMicProcessing'),
    setPrio: ask('setPrio'),
    setVoiceIso: ask('setVoiceIso'),
    setPhotos: ask('setPhotos')
  }
});
const asksOf = (does: () => void) => {
  asks.length = 0;
  does();
  return asks.slice();
};
eq(
  'one limit goes with the other three',
  asksOf(() => call.limit('down', 'a', '24000')),
  [['setCaps', { up: { v: 'high', a: 64000 }, down: { v: 'med', a: 24000 } }]]
);
eq(
  'a volume in %',
  asksOf(() => call.volume('Bob', '150')),
  [['setPeerVolume', 'Bob', 1.5]]
);
eq(
  'muted, the volume as it was',
  asksOf(() => call.mute('Bob', true)),
  [['setPeerVolume', 'Bob', null, true]]
);
eq(
  'a microphone',
  asksOf(() => devices.pick('mic', 'm1')),
  [['setDevice', 'mic', 'm1']]
);
eq(
  'one of the three',
  asksOf(() => devices.processing('ec', true)),
  [['setMicProcessing', { ec: true }]]
);
eq('...shown at once, though the call opens the microphone first', now().ec, true);
call.camera('Bob', 'pin');
eq('a camera', camPicks().Bob, 'pin');

// ---- without call.js it is kept for when it comes ----
Reflect.deleteProperty(window, '__wpCall');
state.callSnap = null;
devices.processing('ec', false);
devices.pick('spk', 's1');
devices.isolation(true);
call.photos(true);
eq(
  'kept',
  ['wp_mic_ec', 'wp_dev_spk', 'wp_voiceiso', 'wp_call_photos'].map(k => kept.get(k)),
  ['0', 's1', '1', '1']
);
eq('and shown', [now().ec, now().spk.value, now().isolation, now().photos], [false, 's1', true, true]);

// ---- the chat's ----
body.add('wp-chat-float');
chat.idle('55');
eq('the background, and the chat at rest to see it', [now().idle, body.has('wp-chat-idle')], ['55', true]);
chat.hideAfter('0');
eq('never hides', now().hideAfter, '0');
chat.toasts(false);
eq('no pop-ups', [kept.get('wp_fx_toasts'), now().toasts], ['0', false]);
const other = { user: 'Bob', el: { style: { transitionDuration: '' }, classList: { add() {} }, remove() {} } },
  mine = { user: 'me', el: { remove() {} } };
Object.assign(state, { stickers: { a: other, b: mine } });
mock.timers.enable({ apis: ['setTimeout'] });
chat.stickers(false);
mock.timers.reset();
eq("others' stickers go, one's own stay", [other.el, !!mine.el], [null, true]);

// ---- the microphone is held for a test only while its part is seen ----
const held = () => opened.filter(t => t.held).length;
sheet(true, 'devices');
devices.testMic();
await settled();
eq('a test', [held(), now().testing], [1, true]);
devices.pick('mic', 'm1');
await settled();
eq('another microphone: tested, and the last one let go', [opened.length, held()], [2, 1]);
sheet(true, 'chat');
eq('another part', [held(), now().testing, state.micTest], [0, false, null]);
sheet(true, 'devices');
devices.testMic();
sheet(true, 'chat');
await settled();
eq('it was still being asked for', [held(), state.micTest], [0, null]);
sheet(true, 'devices');
devices.testMic();
await settled();
sheet(false, 'devices');
eq('closed', held(), 0);
sheet(true); // (a page that shows all parts at once doesn't say which)
devices.testMic();
await settled();
eq('all of them are up', held(), 1);
devices.testMic();
eq('stopped', [held(), now().testing], [0, false]);

// ---- plugged in while it is up ----
const n = times.listed;
there(heard.devices.get('devicechange'))();
eq('asked again', times.listed, n + 1);
await settled();
sheet(false, 'chat');
there(heard.devices.get('devicechange'))();
eq('not while it is closed', times.listed, n + 1);
assert.strictEqual(V.meter, null);
console.log('callview settings ok');
