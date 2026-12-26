import assert from 'node:assert';
import type { PageMessage } from '../../web/src/shared/protocol.gen.ts';
import { there } from './typed.ts';

const beats: (() => void)[] = [];
let clock = 1_000_000;
Date.now = () => clock;
Object.assign(globalThis, {
  window: globalThis,
  setInterval: (beat: () => void) => beats.push(beat),
  clearInterval: () => {}
});

const configured: unknown[] = [];
const channel = () => ({ readyState: 'connecting', send() {}, close() {} });
class Line {
  sender = null;
  receiver = null;
}
class Connection {
  connectionState = 'new';
  #stats = 0;
  constructor(config: unknown) {
    configured.push(config);
  }
  createDataChannel = channel;
  addTransceiver = () => new Line();
  setConfiguration() {}
  close() {}
  getStats() {
    this.#stats++;
    return Promise.resolve(new Map());
  }
}
class Stream {
  getTracks = () => [];
  getAudioTracks = () => [];
  getVideoTracks = () => [];
}
Object.assign(globalThis, { RTCPeerConnection: Connection, MediaStream: Stream });

const { S } = await import('../../web/src/call/state.ts');
const { onFrame } = await import('../../web/src/call/session.ts');
const { sampleStats } = await import('../../web/src/call/report.ts');
const { snapshot } = await import('../../web/src/call/view.ts');
const { applyVol } = await import('../../web/src/call/sound.ts');
const { duckWake } = await import('../../web/src/call/duck.ts');

const sent: PageMessage[] = [];
S.send = m => sent.push(m);
S.inCall = true;
S.id = 'me-0001';

const member = (id: string, user: string) => ({
  id,
  user,
  nick: user,
  cam: false,
  mic: true,
  grace: false,
  photos: false
});
const SECRET = 'turn-credential-never-shown';
onFrame({
  type: 'call-ok',
  id: 'me-0001',
  peers: ['bob-0001'],
  ice: [{ urls: ['turn:relay.invalid'], username: 'u', credential: SECRET }]
});
onFrame({
  type: 'call-state',
  members: [member('me-0001', 'ann'), member('bob-0001', 'bob')],
  pure: false,
  pureBy: '',
  purePaused: false
});
const bob = there(S.peers['bob-0001']);
assert.ok(JSON.stringify(configured).includes(SECRET), 'the pair was made with the TURN credential');

const settle = () => new Promise<void>(done => setImmediate(done));
sampleStats(bob);
await settle();
clock += 60_000;
sampleStats(bob);
await settle();
const stats = sent.filter(m => m.type === 'call-stats');
assert.strictEqual(stats.length, 1, 'a stats report went out');
for (const [where, what] of Object.entries({ state: S, snapshot: snapshot(), report: stats }))
  assert.ok(!JSON.stringify(what).includes(SECRET), `no TURN credential in the call's ${where}`);

onFrame({ type: 'call-state', members: [], pure: false, pureBy: '', purePaused: false });
assert.strictEqual(S.peers['bob-0001'], bob, 'somebody missing from a roster keeps their pair');

const element = { muted: true, paused: false, volume: 1 };
Object.assign(bob, { audioEl: element });
S.vol['bob'] = { v: 1 };
applyVol(bob);
assert.strictEqual(element.muted, true, 'a mute that is not ours stays');
element.muted = false;
S.vol['bob'] = { v: 1, m: true };
Object.assign(bob, { mutedByUs: true });
element.muted = true;
applyVol(bob);
assert.deepStrictEqual([element.muted, element.volume], [false, 0], 'our own mute is undone');

const ducked: number[] = [];
let packet = 0;
Object.assign(globalThis, { __wpHost: { duckOn: () => true, duck: (depth: number) => ducked.push(depth) } });
Object.assign(bob, {
  tx: { audio: { receiver: { getSynchronizationSources: () => [{ rtpTimestamp: ++packet, audioLevel: 0.5 }] } } }
});
S.vol['bob'] = { v: 1.5 };
element.muted = true;
duckWake();
assert.strictEqual(beats.length, 1, 'a voice whose element is muted, as a boosted one is, is listened for');
for (let i = 0; i < 10; i++) {
  clock += 25;
  there(beats.at(-1))();
}
assert.ok(there(ducked.at(-1)) > 0, 'a voice whose element is muted, as a boosted one is, lowers the movie');

console.log('all call pair tests passed');
