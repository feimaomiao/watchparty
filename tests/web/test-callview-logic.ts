// What the call's view on the page (web/src/callview/) decides and says, without the page. Run: node
// tests/web/test-callview-logic.ts. How it looks and what it does on a page: tests/harness/render-test-call*.html.
import assert from 'node:assert';
import { PhotoError, joinCancelled, joinFailure, noMedia, photoFailure } from '../../web/src/call/errors.ts';
import { moreChips } from '../../web/src/callview/chips.ts';
import { FLY_MS, onScreen, setOff, step } from '../../web/src/callview/flight.ts';
import { readSpot, spotKey, spotText, spotWidth } from '../../web/src/callview/spots.ts';
import { isLive, judged, sayAgain, videoArriving, type Look } from '../../web/src/callview/watch.ts';
import * as words from '../../web/src/callview/words.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { person } from './call-snapshot.ts';

// ---- who somebody is: shown by the nickname, kept by the account ----
const bob = person({ name: 'Bobby', user: 'bob' });
assert.strictEqual(words.nameOf(bob), 'Bobby');
assert.strictEqual(words.nameOf({ name: '', user: 'bob' }), 'bob');
assert.strictEqual(words.nameOf({ name: '', user: '' }), 'guest');
assert.strictEqual(words.whoOf('c1', bob), 'bob');
assert.strictEqual(words.whoOf('c1', { name: 'Bobby', user: '' }), 'Bobby');
assert.strictEqual(words.whoOf('c1', { name: '', user: '' }), 'c1');

// ---- the Call button ----
assert.strictEqual(words.callTitle({ state: 'idle', title: 'x' }), 'Start a call — voice or video');
assert.strictEqual(words.callTitle({ state: 'live', title: 'Join Bob' }), 'Join Bob — voice or video');
assert.strictEqual(words.callTitle({ state: 'in', title: 'In the call (2)' }), 'In the call (2)');

// ---- a photo that wasn't taken, and a call that wasn't joined ----
const photo = (reason: string) => words.noPhoto('Bob', reason);
assert.strictEqual(photo('busy'), "Couldn't take a photo of Bob — their camera is busy.");
assert.strictEqual(photo('new-reason'), "Couldn't take a photo of Bob — new-reason.");
assert.strictEqual(photo(''), "Couldn't take a photo of Bob — it failed.");
// the reason is another browser's word: never something of JavaScript's own
assert.strictEqual(photo('constructor'), "Couldn't take a photo of Bob — constructor.");
const page = { protocol: 'http:', host: 'example.test:8770' },
  noJoin = (name: string) => words.noJoin(joinFailure({ name }), page);
assert.match(noJoin('InsecureContextError'), /browsers block the microphone on http:\/\/example\.test:8770\)/);
assert.match(noJoin('NotSupportedError'), /no microphone access/);
assert.match(noJoin('NotAllowedError'), /microphone permission is needed/);
assert.strictEqual(joinFailure({ name: 'NotReadableError' }), 'device');
assert.deepStrictEqual([joinCancelled(), { name: 'constructor' }, null].map(joinFailure), [
  'cancelled',
  'other',
  'other'
]);
assert.deepStrictEqual([noMedia(true), noMedia(false)].map(joinFailure), ['unsupported', 'insecure']);
assert.deepStrictEqual([new PhotoError('busy'), { reason: 'off' }, new Error('x'), null].map(photoFailure), [
  'busy',
  'off',
  '',
  ''
]);

// ---- pure call: who switched it, said once and only as it happens ----
const pure = { on: true, by: 'Bob', paused: true, live: true };
assert.strictEqual(words.pureNote(undefined, pure), null, 'found on arrival');
assert.strictEqual(words.pureNote(true, pure), null, 'no switch');
assert.strictEqual(words.pureNote(false, { ...pure, live: false }), null, 'heard again after a reconnect');
assert.strictEqual(words.pureNote(false, { ...pure, by: '' }), null);
assert.strictEqual(words.pureNote(false, pure), 'Bob switched the call to pure call and paused the movie');
assert.strictEqual(words.pureNote(false, { ...pure, paused: false }), 'Bob switched the call to pure call');
assert.strictEqual(words.pureNote(true, { ...pure, on: false }), 'Bob ended pure call');

// ---- voices back at 100%: said for a new name, not for one that went ----
const voices = [
  person({ name: 'Zoe', user: 'zoe', soundFallback: 'ctx' }),
  person({ name: '', user: 'ann', soundFallback: 'late' }),
  person({ name: 'Bob', user: 'bob', soundFallback: null })
];
assert.deepStrictEqual(words.fallbackNames('', voices), { key: 'Zoe,ann', names: 'Zoe, ann', fresh: true });
assert.strictEqual(words.fallbackNames('Zoe,ann', voices).fresh, false);
assert.strictEqual(words.fallbackNames('Zoe,ann', voices.slice(0, 1)).fresh, false);
assert.strictEqual(words.fallbackNames('Zo', voices.slice(0, 1)).fresh, true, 'part of a name is another name');
assert.deepStrictEqual(words.fallbackNames('Zoe', []), { key: '', names: '', fresh: false });

// ---- the device menus ----
const mics = [
  { id: 'default', label: 'Default - Mic' },
  { id: 'a', label: 'Desk mic' },
  { id: 'b', label: '' }
];
assert.deepStrictEqual(words.deviceOptions('mic', mics, 'b'), [
  ['', 'System default'],
  ['a', 'Desk mic'],
  ['b', 'Microphone 2']
]);
assert.deepStrictEqual(words.deviceOptions('mic', mics, 'gone').at(-1), ['gone', '(chosen device — not connected)']);

// ---- "+N", and the cameras it lists ----
const peers = { c1: { ...bob, level: 0.2 }, c2: person({ name: '', user: 'constructor' }) };
const none = dict<string>();
assert.deepStrictEqual(moreChips([], true, peers, none), []);
assert.deepStrictEqual(
  moreChips(['c1'], false, peers, none).map(c => [c.key, c.text, c.title]),
  [['+', '+1', '1 more camera — pick who you see']]
);
const open = moreChips(['c1', 'gone', 'c2'], true, peers, { bob: 'hide' });
assert.deepStrictEqual(
  open.map(c => [c.key, c.who, c.text, c.icon, c.speaking]),
  [
    ['+', undefined, '+3', 'videocam', false],
    ['u:bob', 'bob', 'Bobby', 'visibility', true],
    ['u:constructor', 'constructor', 'constructor', 'push_pin', false]
  ]
);
// (somebody can be in the call twice, and a pick is for both)
const twice = { a: peers.c1, b: peers.c1 };
assert.deepStrictEqual(
  moreChips(['a', 'b'], true, twice, none).map(c => [c.key, c.text]),
  [
    ['+', '+2'],
    ['u:bob', 'Bobby']
  ]
);

// ---- a camera's glide: it takes its time, waits for the picture, and never stays ----
const fly = (every: number, readyAt: number) => {
  let way = setOff(1000);
  for (let now = 1000 + every; ; now += every) {
    const s = step(way, now, now - 1000 >= readyAt);
    way = s.way;
    if (s.fade >= 1) return { over: now - 1000, landed: way.landed };
  }
};
assert.deepStrictEqual(fly(20, 0), { over: 460, landed: 340 });
assert.strictEqual(fly(20, 800).landed, 800, 'the tile has no picture yet: the stand-in stays');
assert.ok(fly(20, Infinity).landed <= FLY_MS + 1200 + 20, '... but not for good');
// a busy moment (a frame after 500 ms) takes it on by one step only
assert.strictEqual(step(setOff(0), 500, true).way.at, 34);
assert.ok(onScreen({ left: -50, top: 0, width: 60, height: 40 }, 800, 600));
assert.ok(!onScreen({ left: -60, top: 0, width: 60, height: 40 }, 800, 600));
assert.ok(!onScreen({ left: 10, top: 10, width: 0, height: 0 }, 800, 600));

// ---- where a picture stands in the video tab ----
assert.strictEqual(spotKey({ key: '__self', user: null }), 'wp_pop_self');
assert.strictEqual(spotKey({ key: 'c1', user: 'bob' }), 'wp_pop_peer:bob');
assert.strictEqual(spotKey({ key: 'c1', user: null }), 'wp_pop_peer:c1');
const spot = { fx: 0.25, fy: 1, fw: 0.3333 };
assert.strictEqual(spotText(spot), '0.2500,1.0000,0.3333');
assert.deepStrictEqual(readSpot(spotText(spot)), spot);
for (const bad of ['', '0.5', '0.5,0.5', '0.5,0.5,0', '0.5,0.5,0.2,1', 'x,0,0.2', '0,0,-1', '0,0,Infinitely'])
  assert.strictEqual(readSpot(bad), null, bad);
assert.strictEqual(spotWidth(10, 900, 12), 160);
assert.strictEqual(spotWidth(2000, 900, 12), 876);
assert.strictEqual(spotWidth(NaN, 900, 12), 320);
assert.strictEqual(spotWidth(300, 100, 12), 160, 'a tiny window');

// ---- the watchdog: two bad looks in a row, then it counts anew ----
let look: Look = { frames: null, n: 0 };
const heals = [['stuck'], [], ['stuck'], ['stuck'], ['stuck'], ['stuck']].map((flags, i) => {
  const j = judged(look, i, flags);
  look = j.look;
  return j.heal;
});
assert.deepStrictEqual(heals, [false, false, false, true, false, true]);
assert.deepStrictEqual(look, { frames: 5, n: 0 });
const live = person({ hasVideo: true, state: 'connected', flowing: true, inTier: { height: 720, fps: 24 } });
assert.ok(isLive(live) && videoArriving(live));
for (const off of [{ inTier: null }, { inTier: { height: 720, fps: 0 } }, { inTier: { height: 720, fps: null } }])
  assert.ok(!isLive({ ...live, ...off }) && !videoArriving({ ...live, ...off }));
assert.ok(!isLive({ ...live, state: 'disconnected' }) && !isLive({ ...live, hasVideo: false }));
assert.ok(!videoArriving({ ...live, flowing: false }));
assert.ok(sayAgain(undefined, 5) && sayAgain(1000, 61000) && !sayAgain(1000, 60999));
console.log('callview logic ok');
