// What the dock shows and what its buttons do (web/src/callview/dock*.ts), and the photos' cards (shots.ts), without the
// page. Run: node tests/web/test-callview-dock.js. How it looks: tests/harness/render-test-callui.html; under a real mouse
// and keyboard: tests/harness/run-dock-hover.js.
'use strict';
const assert = require('assert');
const { mock } = require('node:test');
const eq = (name, got, want) => assert.deepStrictEqual(got, want, name);

// ---- a page, as much of it as these modules see: a dock whose controls are there or not ----
const gone = new Set();
let keys = true; // the keyboard is in use, not the mouse
class El {
  constructor(name) {
    this.name = name;
  }
  get isConnected() {
    return !gone.has(this.name);
  }
  getClientRects() {
    return this.isConnected ? [{}] : [];
  }
  matches(sel) {
    if (sel === ':focus-visible') return keys;
    return sel.includes('"' + this.name + '"');
  }
  focus() {
    document.activeElement = this;
  }
}
const controls = new Map(['callbtn', 'callmic', 'camsmore', 'campick'].map(name => [name, new El(name)]));
let top = 100;
const dock = {
  contains: el => controls.has(el?.name),
  querySelector: sel => [...controls.values()].find(el => el.matches(sel)),
  getBoundingClientRect: () => ({ top })
};
let looks = 0; // how often it is seen to where it is, and whether it hides
Object.assign(dock, {
  offsetWidth: -1, // (as wide as it was: state.dockW)
  classList: { contains: () => false, toggle: cls => void (cls === 'wp-dock--gone' && looks++) }
});
const kept = new Map();
global.localStorage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) };
global.location = { origin: 'https://wp.example' };
global.HTMLMediaElement = class {};
global.document = { activeElement: null, body: {} };
const called = [];
global.window = {
  __wpHost: { infoUp: () => true }, // (no movie to keep out of: it stays)
  innerHeight: 800,
  addEventListener() {},
  __wpCall: {
    setMic: on => called.push('mic ' + on),
    setCam: on => (called.push('cam ' + on), Promise.resolve()),
    join: ({ cam }) => (called.push('join ' + cam), Promise.resolve())
  }
};
const D = require('../../web/src/callview/dock.ts');
const { dockStore } = require('../../web/src/callview/dock-store.ts');
const { V } = require('../../web/src/callview/state.ts');
const { state } = require('../../web/src/overlay/page/core.ts');
const { camPicks } = require('../../web/src/overlay/page/prefs.ts');
const { addShot, dropShot, shotsStore } = require('../../web/src/callview/shots.ts');
Object.assign(state, { dock, dockAwake: true });
const now = () => dockStore.get();
let drawn = 0;
dockStore.subscribe(() => drawn++);

const person = more => ({ name: 'Bob', user: 'bob', state: 'connected', level: 0, remoteMic: true, ...more });
const inCall = (peers, more) => ({ inCall: true, pressure: 0, peers, local: { mic: true, cam: false }, ...more });
const say = snap => {
  state.callSnap = snap;
  D.renderDock(snap);
};

// ---- no call ----
eq('nothing of a call before its script is there', now().call, 'hidden');
say({ inCall: false, pressure: 0, peers: {}, local: { mic: false, cam: true } });
eq('a call can be started', [now().call, now().callText, now().inCall], ['idle', 'Call', false]);
eq('the microphone of a call that is over is no one’s', [now().mic, now().cam], [true, false]);

// ---- its menu ----
D.toggleCallMenu();
eq('open', [now().menu, now().menuUp], [true, false]);
D.toggleCallMenu(false);
top = 700;
D.toggleCallMenu();
eq('upwards from the lower half', [now().menu, now().menuUp], [true, true]);
D.join(true);
eq('it closes, and the join is asked for in the same click', [now().menu, called], [false, ['join true']]);
D.toggleCallMenu(true);
const was = state.callSnap;
say(null);
eq('nothing to choose once there is no call to join', [now().menu, now().callOff], [false, true]);
D.toggleCallMenu();
eq('nor to open', now().menu, false);
say(was);

// ---- in it ----
controls.get('callbtn').focus();
gone.add('callbtn');
const talk = { a: person({ level: 0.4 }), b: person({ remoteMic: false }), c: person({ remoteCam: true }) };
say(inCall({ ...talk, constructor: person({ user: '', name: '', state: 'connecting' }) }));
eq('whoever has no camera on, by their call id: an account can be in it twice', now().voices, [
  { key: 'a', name: 'Bob', speaking: true, waiting: false, muted: false },
  { key: 'b', name: 'Bob', speaking: false, waiting: false, muted: true },
  { key: 'constructor', name: 'guest', speaking: false, waiting: true, muted: false }
]);
eq('Call went, and the focus goes on to what came', document.activeElement.name, 'callmic');
gone.add('callmic').delete('callbtn');
keys = false;
say({ inCall: false, pressure: 0, peers: {}, local: {} });
eq('not after a click: the next key is the player’s', document.activeElement.name, 'callmic');
keys = true;
gone.add('callbtn').delete('callmic');
say(state.callSnap);
say(inCall({ ...talk, constructor: person({ user: '', name: '', state: 'connecting' }) }));
const said = now().voices;
drawn = 0;
say(inCall({ ...talk, constructor: person({ user: '', name: '', state: 'connecting' }) }));
eq('the same again: nothing is drawn', [drawn, now().voices === said], [0, true]);
say(inCall({ ...talk, b: person({ level: 0.4, remoteMic: false }) }));
eq(
  'somebody speaks: only their chip is new',
  [drawn, now().voices[0] === said[0], now().voices[1] === said[1]],
  [1, true, false]
);
D.toggleMic();
D.toggleCam();
eq('its buttons', called.splice(1), ['mic false', 'cam true']);

// ---- the cameras that aren't seen ----
looks = 0;
V.camExtra = ['c'];
const snap = inCall({ c: person({ remoteCam: true }) });
D.renderMoreChips(snap);
eq('counted, and the dock is placed again: it is wider', [now().more.map(c => c.text), looks], [['+1'], 1]);
D.renderMoreChips(snap);
eq('not at every word', looks, 1);
D.pickChip(now().more[0]);
D.renderMoreChips(snap);
eq('"+1" lists them', [now().moreOpen, now().more.map(c => c.text)], [true, ['+1', 'Bob']]);
controls.get('campick').focus();
D.pickChip(now().more[1]);
gone.add('campick');
D.renderMoreChips(snap);
eq(
  'a pick closes the list, and the focus goes to what opened it',
  [now().moreOpen, now().more.length, Object.entries(camPicks()), document.activeElement.name],
  [false, 1, [['bob', 'pin']], 'camsmore']
);
gone.add('camsmore').add('callmic').delete('callbtn');
say({ inCall: false, pressure: 0, peers: {}, local: { mic: true, cam: false } });
D.renderMoreChips(state.callSnap);
eq(
  'out of it again: nobody is listed, and Call has the focus',
  [now().voices, now().more, document.activeElement.name],
  [[], [], 'callbtn']
);

// ---- the photos' cards ----
mock.timers.enable({ apis: ['setTimeout'] });
const cards = () => shotsStore.get().shots.map(s => s.url);
for (const url of ['1', '2', '3', '4']) addShot(url, 'Photo', '1 × 1');
eq('the last three', cards(), ['2', '3', '4']);
dropShot(shotsStore.get().shots[1].key);
eq('one is dismissed', cards(), ['2', '4']);
mock.timers.tick(5000);
addShot('5', 'Photo', '1 × 1');
mock.timers.tick(3000);
eq('each goes by itself', cards(), ['5']);
console.log('callview dock ok');
