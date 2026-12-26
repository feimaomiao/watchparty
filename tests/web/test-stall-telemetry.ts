import assert from 'node:assert';
import { mock, test } from 'node:test';
import { there } from './typed.ts';

// What the call sheds its video by: window.__wpPlayHealth, as stall-telemetry.js publishes it of a playing movie.
class Video extends EventTarget {
  currentTime = 0;
  ahead = 30;
  paused = false;
  duration = 3600;
  currentSrc = 'https://wp.example/movie.mp4';
  readyState = 4;
  networkState = 1;
  playbackRate = 1;
  dataset = { wpTelHooked: '', wpTrHooked: '' };
  buffered = { length: 1, start: () => 0, end: () => this.currentTime + this.ahead };
  closest = () => null;
}
const video = new Video(),
  page = new EventTarget();

mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1e12 });
Object.assign(globalThis, {
  window: globalThis,
  location: { origin: 'https://wp.example', href: 'https://wp.example/room/r1' },
  document: { hidden: false, getElementsByTagName: () => [video], addEventListener() {} },
  addEventListener: page.addEventListener.bind(page),
  fetch: () => new Promise(() => {}),
  __wpHost: {
    jellyfinUrl: () => '',
    nowItem: () => null,
    source: () => null,
    user: () => 'alice',
    deviceId: () => 'dev'
  }
});
await import('../../web/src/stall-telemetry.ts');

const health = () => there(window.__wpPlayHealth);
function play(seconds: number): (number | null)[] {
  return Array.from({ length: seconds }, () => {
    video.currentTime += 1;
    mock.timers.tick(1000);
    return health().ingestRate;
  });
}

test('a rewind is not content coming in backwards', () => {
  video.currentTime = 600;
  play(10);
  assert.strictEqual(health().ingestRate, 1);
  video.currentTime = 60;
  video.dispatchEvent(new Event('seeking'));
  assert.deepStrictEqual(play(4), [null, null, 1, 1]);
});

test('a new item’s first stall is its start, not the network', () => {
  play(60);
  video.currentTime = 0;
  video.ahead = 0;
  video.dispatchEvent(new Event('loadstart'));
  assert.strictEqual(health().ingestRate, null);
  video.dispatchEvent(new Event('waiting'));
  assert.deepStrictEqual([health().stalled, health().stallKind, health().starting], [true, 'startup', true]);
});
