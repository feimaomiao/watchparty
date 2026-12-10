// Pure-helper tests for abr-lite.js. Run: node tests/web/test-abr-logic.js
'use strict';
const a = require('../../web/abr-lite.js');
const tel = require('../../web/stall-telemetry.js'); // carries its own bufferAhead copy
const lc = require('../../web/local-copy.js'); // and so does local-copy.js (downloads alongside a stream)
// Each module is loaded standalone into the page, so bufferAhead is duplicated on purpose;
// the copies must agree (same contract as the itemLabel / isDashboardRoute checks).
[
  [
    [
      [0, 10],
      [12, 40]
    ],
    20
  ],
  [[[0, 10]], 10.1],
  [[[5, 9]], 4.8],
  [[], 3]
].forEach(([r, t]) =>
  eq(
    `bufferAhead copies agree @${t}`,
    [tel.bufferAhead(ranges(r), t), lc.bufferAhead(ranges(r), t)],
    [a.bufferAhead(ranges(r), t), a.bufferAhead(ranges(r), t)]
  )
);
let failures = 0;
// movieVideo copies (overlay / telemetry / abr-lite) must agree and skip our panel's videos
{
  const ov = require('../../web/chat-overlay.js');
  // `where` is the overlay container the video sits in ('.wp-panel', '.wp-float') or null for the movie;
  // the mock matches it against the selector list the way Element.closest would.
  const V = (where, id) => ({ id, closest: sel => (where && sel.split(/\s*,\s*/).indexOf(where) !== -1 ? {} : null) });
  const P = '.wp-panel',
    F = '.wp-float';
  const doc = vs => ({ getElementsByTagName: () => vs });
  const cases = [
    [[V(P, 'self'), V(null, 'movie')], 'movie'],
    [[V(null, 'movie'), V(P, 'tile')], 'movie'],
    [[V(P, 'self'), V(P, 'tile')], null],
    [[], null],
    [[V(F, 'floattile'), V(null, 'movie')], 'movie'],
    [[V(F, 'floattile'), V(P, 'self')], null]
  ];
  cases.forEach(([vs, want], i) => {
    const got = [ov.movieVideo, tel.movieVideo, a.movieVideo].map(f => {
      const r = f(doc(vs));
      return r ? r.id : null;
    });
    const ok = got.every(g => g === want);
    if (!ok) {
      console.error(`FAIL movieVideo case ${i}: ${JSON.stringify(got)} want ${want}`);
      process.exitCode = 1;
    } else console.log(`ok  movieVideo copies agree, case ${i}`);
  });
}
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
const L = a.LADDER,
  P = a.P;
function ranges(pairs) {
  return { length: pairs.length, start: i => pairs[i][0], end: i => pairs[i][1] };
}

// step-down target: highest rung <= 0.8x pipe, below the current ceiling, never under the floor
eq('down: 2 Mbps pipe from 120M -> 1.5M', a.stepDownTarget(L, 2e6, 0.8, 120e6, 420e3), 1.5e6);
eq('down: 1 Mbps pipe -> 720k', a.stepDownTarget(L, 1e6, 0.8, 120e6, 420e3), 720e3);
eq('down: pipe below floor -> floor', a.stepDownTarget(L, 300e3, 0.8, 1.5e6, 420e3), 420e3);
eq('down: already at floor -> null', a.stepDownTarget(L, 300e3, 0.8, 420e3, 420e3), null);
eq(
  'down: pipe above current ceiling -> null (would be an upgrade)',
  a.stepDownTarget(L, 50e6, 0.8, 1.5e6, 420e3),
  null
);

// step-up target: one jump to the highest rung <= min(cap, p25/2) above the current ceiling
eq('up: LAN pipe from 1.5M, cap 120M -> straight back to 120M', a.stepUpTarget(L, 400e6, 2, 1.5e6, 120e6), 120e6);
eq(
  'up: p25 40 Mbps, source 4 Mbps -> the cap (any rung >= source is the same copy)',
  a.stepUpTarget(L, 40e6, 2, 1.5e6, 120e6, 4e6),
  120e6
);
eq('up: p25 12 Mbps (lim 6M) >= source 4M -> cap', a.stepUpTarget(L, 12e6, 2, 1.5e6, 120e6, 4e6), 120e6);
eq('up: p25 6 Mbps (lim 3M) < source 4M -> 3M transcode rung', a.stepUpTarget(L, 6e6, 2, 1.5e6, 120e6, 4e6), 3e6);
eq('up: 6 Mbps p25, cap 120M -> 3M', a.stepUpTarget(L, 6e6, 2, 1.5e6, 120e6), 3e6);
eq('up: cap 3M with huge pipe -> cap', a.stepUpTarget(L, 400e6, 2, 1.5e6, 3e6), 3e6);
eq('up: p25 too small -> null', a.stepUpTarget(L, 3.5e6, 2, 1.5e6, 120e6), null);
eq('up: at cap -> null', a.stepUpTarget(L, 400e6, 2, 120e6, 120e6), null);

// decide(): the measured rule set
const base = {
  ahead: 300,
  tp: 50e6,
  cr: 2e6,
  drain: 0,
  sinceSwitch: 1e9,
  sinceStart: 500,
  waitedRecently: false,
  currentBps: 120e6,
  capBps: 120e6,
  paused: false,
  downCount: 0,
  upSamples: []
};
eq('deep bank, fast pipe -> nothing', a.decide(base), null);
eq(
  'thin bank, headroom 1.09 after settle -> down (thin)',
  a.decide({ ...base, ahead: 9, tp: 1.98e6, cr: 1.81e6 }).reason,
  'thin'
);
eq(
  'thin bank but not settled -> nothing',
  a.decide({ ...base, ahead: 9, tp: 1.98e6, cr: 1.81e6, sinceStart: 20 }),
  null
);
eq('thin bank, headroom 1.5 -> nothing (bank will build)', a.decide({ ...base, ahead: 9, tp: 3e6, cr: 2e6 }), null);
eq(
  'doomed: 57 s left draining 0.66/s, pipe 0.5x -> down (tte) to 720k',
  (() => {
    const d = a.decide({ ...base, ahead: 57, tp: 1e6, cr: 2e6, drain: 0.66 });
    return [d.reason, d.targetBps];
  })(),
  ['tte', 720e3]
);
eq(
  'draining but bank still 300 s (tte 450) -> nothing',
  a.decide({ ...base, ahead: 300, tp: 1e6, cr: 2e6, drain: 0.66 }),
  null
);
eq(
  'starving: 3 s ahead + waited + pipe < rate -> down (starving)',
  a.decide({ ...base, ahead: 3, tp: 1.5e6, cr: 2e6, waitedRecently: true, sinceStart: 5 }).reason,
  'starving'
);
eq('down cooldown blocks', a.decide({ ...base, ahead: 9, tp: 1.98e6, cr: 1.81e6, sinceSwitch: 30 }), null);
eq('per-session down budget blocks', a.decide({ ...base, ahead: 9, tp: 1.98e6, cr: 1.81e6, downCount: 4 }), null);
eq(
  'paused never steps down',
  a.decide({ ...base, ahead: 3, tp: 1e6, cr: 2e6, paused: true, waitedRecently: true }),
  null
);
eq(
  'no pipe measurement yet -> nothing',
  a.decide({ ...base, ahead: 3, tp: null, cr: 2e6, waitedRecently: true }),
  null
);
// recommend (never 'up' directly — applying is the browser half's job)
const upBase = {
  ...base,
  currentBps: 1.5e6,
  capBps: 120e6,
  ahead: 300,
  upSamples: [40e6, 45e6, 50e6, 60e6],
  sourceBps: 4e6
};
eq(
  'deep bank + fast pipe below cap -> recommend cap',
  (() => {
    const d = a.decide(upBase);
    return [d.action, d.targetBps];
  })(),
  ['recommend', 120e6]
);
eq('recommend respects up cooldown', a.decide({ ...upBase, sinceSwitch: 100 }), null);
eq('recommend needs a deep bank', a.decide({ ...upBase, ahead: 100 }), null);
eq('recommend needs >= 3 samples', a.decide({ ...upBase, upSamples: [50e6, 60e6] }), null);
eq('recommend one jump: p25 6 Mbps -> 3M', a.decide({ ...upBase, upSamples: [6e6, 6.5e6, 7e6, 9e6] }).targetBps, 3e6);
eq(
  'recommend without a known source bitrate: p25 40M -> 20M rung',
  a.decide({ ...upBase, sourceBps: 0 }).targetBps,
  20e6
);
eq('at cap -> nothing', a.decide({ ...upBase, currentBps: 120e6 }), null);

// buffered helpers
eq('inBuffered: inside', a.inBuffered(ranges([[0, 30]]), 10), true);
eq('inBuffered: outside', a.inBuffered(ranges([[0, 30]]), 31), false);
eq('bufferAhead: 20 s', a.bufferAhead(ranges([[0, 30]]), 10), 20);
// cleanBps: fragments loaded while a party copy shared the connection say nothing about the pipe
{
  const smp = [
    { t: 5, bps: 9e6 },
    { t: 10, bps: 1e6, shared: true },
    { t: 20, bps: 4e6 },
    { t: 30, bps: 0.5e6, shared: true }
  ];
  eq('cleanBps: the clean samples since t0, shared ones left out', a.cleanBps(smp, 8), [4e6]);
  eq('cleanBps: all of them clean from 0', a.cleanBps(smp, 0), [9e6, 4e6]);
  eq(
    'cleanBps: none clean: empty (median -> null: no pipe, no tp-based decision)',
    a.median(a.cleanBps(smp, 25)),
    null
  );
}

// a switch restarts the stream: never while paused in a SyncPlay group (group wedges in Waiting)
eq('mayRestart: solo paused', a.mayRestart(false, true), true);
eq('mayRestart: solo playing', a.mayRestart(false, false), true);
eq('mayRestart: group playing', a.mayRestart(true, false), true);
eq('mayRestart: group paused', a.mayRestart(true, true), false);

// ---- after a quality restart: re-pause only a viewer who was paused, never in SyncPlay ----
eq('pauseAfterRestart: solo, was paused', a.pauseAfterRestart(true, false), true);
eq('pauseAfterRestart: solo, was playing', a.pauseAfterRestart(false, false), false);
eq(
  'pauseAfterRestart: group, never',
  [a.pauseAfterRestart(true, true), a.pauseAfterRestart(false, true)],
  [false, false]
);
// The real browser half in a vm, a fake playbackManager: an up-at-start (a pending upgrade from
// the last item) must not call pm.pause() on a PLAYING movie -- in a group that is the group's
// pause request and stopped the whole party a few seconds into the episode (review 2026-10-10).
function upAtStart(syncplay, paused) {
  const vm = require('vm'),
    src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'web', 'abr-lite.js'), 'utf8');
  const calls = [],
    intervals = [];
  const video = {
    paused,
    currentTime: 5,
    dataset: {},
    addEventListener() {},
    buffered: { length: 1, start: () => 0, end: () => 300 }
  };
  let hls = { on() {} };
  const player = {
    get _hlsPlayer() {
      return hls;
    }
  };
  const pm = {
    getCurrentPlayer: () => player,
    currentItem: () => ({ Id: 'ep2', Name: 'Ep 2' }),
    getMaxStreamingBitrate: () => 6e6,
    currentMediaSource: () => ({ Bitrate: 20e6 }),
    enableAutomaticBitrateDetection: () => false,
    setMaxStreamingBitrate: o => calls.push('set ' + (o.maxBitrate || 'auto')),
    pause: () => calls.push('pause'),
    unpause: () => calls.push('unpause')
  };
  const store = { wp_abr: JSON.stringify({ origBps: 20e6, origAuto: false, loweredAt: 1, recommended: 20e6 }) };
  const win = { __jfPM: pm, __wpHost: { kind: 'jellyfin', group: () => (syncplay ? 'g1' : null) } };
  vm.runInNewContext(src, {
    window: win,
    navigator: {},
    Date,
    JSON,
    Math,
    console,
    document: { getElementsByTagName: () => [video], querySelectorAll: () => [], currentScript: null },
    localStorage: {
      getItem: k => store[k] || null,
      setItem: (k, v) => {
        store[k] = v;
      },
      removeItem: k => {
        delete store[k];
      }
    },
    setInterval: fn => intervals.push(fn),
    clearInterval: id => {
      intervals[id - 1] = null;
    },
    setTimeout: () => 0
  });
  intervals[0](); // tick: a new item, a pending upgrade -> up-at-start
  hls = { on() {} }; // the restarted stream's new hls instance appears
  for (let i = 1; i < intervals.length; i++) if (intervals[i]) intervals[i]();
  return calls;
}
eq('up-at-start, group, playing: upgraded, never paused', upAtStart(true, false), ['set 20000000']);
eq('up-at-start, solo, playing: upgraded, never paused', upAtStart(false, false), ['set 20000000']);
eq('up-at-start, solo, paused: stays paused', upAtStart(false, true), ['set 20000000', 'pause']);

// keepRecommendation / nextRecommendation: a standing recommendation holds until the pipe stops carrying it
{
  const P = a.P,
    M = 1e6;
  eq('keep: no samples (bank holds the rest of the item)', a.keepRecommendation(1.5 * M, [], P), true);
  eq('keep: too few samples', a.keepRecommendation(1.5 * M, [0.5 * M, 0.6 * M], P), true);
  eq(
    'keep: p25 2.9 Mbps carries 1.5 at 1.5x',
    a.keepRecommendation(1.5 * M, [2.9 * M, 3 * M, 3.1 * M, 3.2 * M], P),
    true
  );
  eq(
    'keep: p25 2 Mbps does not carry 1.5 at 1.5x',
    a.keepRecommendation(1.5 * M, [2 * M, 2.1 * M, 2.2 * M, 3 * M], P),
    false
  );
  eq('keep: none standing', a.keepRecommendation(null, [], P), false);
  const pipe = [2.8 * M, 2.9 * M, 3 * M, 3.1 * M];
  eq('next: first proposal taken', a.nextRecommendation(null, 1 * M, pipe, P), 1 * M);
  eq('next: a higher proposal replaces', a.nextRecommendation(1 * M, 1.5 * M, pipe, P), 1.5 * M);
  eq(
    'next: a lower proposal does not flap it down (10-30 1500 <-> 1000)',
    a.nextRecommendation(1.5 * M, 1 * M, pipe, P),
    1.5 * M
  );
  eq('next: no proposal at the item end keeps it', a.nextRecommendation(1.5 * M, null, [], P), 1.5 * M);
  eq(
    'next: pipe fell, lower proposal replaces',
    a.nextRecommendation(1.5 * M, 1 * M, [2 * M, 2.1 * M, 2.2 * M], P),
    1 * M
  );
  eq(
    'next: pipe fell, nothing proposed -> withdrawn',
    a.nextRecommendation(1.5 * M, null, [1 * M, 1.1 * M, 1.2 * M], P),
    null
  );
  // 10-30 replay: p25 alternating around 2x1000/2x1500, then the end of the item (no samples)
  let r = null;
  [
    [1 * M, pipe],
    [1.5 * M, pipe],
    [1 * M, pipe],
    [null, pipe],
    [1.5 * M, pipe],
    [null, []],
    [null, []]
  ].forEach(([prop, smp]) => {
    r = a.nextRecommendation(r, prop, smp, P);
  });
  eq('next: 10-30 replay ends with 1500 standing for the next item', r, 1.5 * M);
}

// manualChange: the viewer moved the ceiling away from what abr-lite last set (review #12)
eq('manual: unchanged', a.manualChange({ origBps: 1.5e6, setBps: 720e3 }, 720e3), false);
eq('manual: viewer raised it', a.manualChange({ origBps: 1.5e6, setBps: 720e3 }, 4e6), true);
eq('manual: viewer lowered it', a.manualChange({ origBps: 1.5e6, setBps: 720e3 }, 420e3), true);
eq('manual: old lineage without setBps', a.manualChange({ origBps: 1.5e6 }, 4e6), false);
eq('manual: no lineage', a.manualChange(null, 4e6), false);
eq('manual: ceiling unreadable (0)', a.manualChange({ setBps: 720e3 }, 0), false);

// The 10-30 night replayed through the real tick, in a group: E1 at 720 kbps on a ~3 Mbps pipe with
// 600 s banked -> 1500 recommended; the bank runs down at the end (no fragments come in); E2 starts
// playing -> upgraded at its start. Before the fix the end of E1 dropped the recommendation.
function groupNight(src, gapMs) {
  const vm = require('vm');
  src = src || require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'web', 'abr-lite.js'), 'utf8');
  const calls = [],
    intervals = [],
    posts = [];
  let clock = 1e6; // ms
  class FakeDate extends Date {
    constructor(...x) {
      super(...(x.length ? x : [clock]));
    }
    static now() {
      return clock;
    }
  }
  let ahead = 600;
  const video = {
    paused: false,
    currentTime: 100,
    dataset: {},
    addEventListener() {},
    buffered: { length: 1, start: () => 0, end: () => video.currentTime + ahead }
  };
  const mkHls = () => {
    const hs = {};
    return {
      hs,
      on(ev, fn) {
        (hs[ev] = hs[ev] || []).push(fn);
      }
    };
  };
  let hls = mkHls(),
    item = 'ep1',
    bps = 720e3;
  const player = {
    get _hlsPlayer() {
      return hls;
    }
  };
  const pm = {
    getCurrentPlayer: () => player,
    currentItem: () => ({ Id: item, Name: item }),
    getMaxStreamingBitrate: () => bps,
    currentMediaSource: () => ({ Bitrate: 8e6 }),
    enableAutomaticBitrateDetection: () => false,
    setMaxStreamingBitrate: o => {
      calls.push('set ' + (o.maxBitrate || 'auto'));
      if (o.maxBitrate) bps = o.maxBitrate;
    },
    pause: () => calls.push('pause'),
    unpause: () => calls.push('unpause')
  };
  const store = { wp_abr: JSON.stringify({ origBps: 1.5e6, origAuto: false, loweredAt: 1, setBps: 720e3 }) };
  const win = { __jfPM: pm, __wpHost: { kind: 'jellyfin', group: () => 'g1' }, __WATCHPARTY_BASE: 'http://wp' };
  vm.runInNewContext(src, {
    window: win,
    navigator: {
      sendBeacon: (u, b) => {
        posts.push(JSON.parse(b));
        return true;
      }
    },
    Date: FakeDate,
    JSON,
    Math,
    console,
    document: { getElementsByTagName: () => [video], querySelectorAll: () => [], currentScript: null },
    localStorage: {
      getItem: k => store[k] || null,
      setItem: (k, v) => {
        store[k] = v;
      },
      removeItem: k => {
        delete store[k];
      }
    },
    setInterval: fn => intervals.push(fn),
    clearInterval: id => {
      intervals[id - 1] = null;
    },
    setTimeout: () => 0
  });
  const tick = () => intervals[0]();
  const frag = pipeBps => {
    const dt = 2,
      bytes = (pipeBps * dt) / 8;
    (hls.hs.hlsFragLoaded || []).forEach(f =>
      f(null, { frag: { stats: { loading: { start: clock - dt * 1000, end: clock }, loaded: bytes, total: bytes } } })
    );
  };
  tick(); // E1's hls bound
  for (let i = 0; i < 40; i++) {
    clock += 2000;
    video.currentTime += 2;
    frag(i % 2 ? 3.1e6 : 3.3e6);
    tick();
  }
  for (let i = 0; i < 100; i++) {
    clock += 2000;
    video.currentTime += 2;
    ahead = Math.max(5, ahead - 6);
    tick();
  } // E1's end: nothing fetched
  clock += gapMs || 0; // e.g. the next night
  hls = mkHls();
  item = 'ep2';
  video.currentTime = 0;
  ahead = 20; // E2 starts playing
  tick();
  clock += 2000;
  tick();
  return { calls, posts: posts.filter(r => r.type === 'abr').map(r => r.action + ' ' + r.toKbps) };
}
{
  const night = groupNight();
  eq('group night: E2 starts at the recommended 1500', night.calls, ['set 1500000']);
  eq('group night: one recommend, then the upgrade (no flapping, no withdraw)', night.posts, [
    'recommend 1500',
    'up 1500'
  ]);
  eq('group night: a recommendation 30 min stale is not applied blind', groupNight(null, 30 * 60000).calls, []);
}

if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('all abr-lite logic tests passed');
