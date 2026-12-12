// Pure-helper tests for call.js. Run: node tests/web/test-call-logic.js
'use strict';
const c = require('../../web/call.js');
let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}

// ---- tiers ----
eq(
  'video tier names',
  c.VIDEO.map(t => t.name),
  ['off', 'low', 'med', 'high', 'full']
);
eq('the movie-safe ceiling is 720p', [c.MOVIE_V, c.VIDEO[c.MOVIE_V].h], [3, 720]);
eq('full = 1080p30', [c.VIDEO[4].h, c.VIDEO[4].fps], [1080, 30]);
eq('audio tiers', c.AUDIO, [24000, 32000, 64000]);
eq(
  'tierIndex video',
  ['off', 'low', 'med', 'high', 'full', 'ultra'].map(n => c.tierIndex('v', n)),
  [0, 1, 2, 3, 4, -1]
);
eq(
  'tierIndex audio',
  [24000, 32000, 64000, 128000].map(n => c.tierIndex('a', n)),
  [0, 1, 2, -1]
);

// ---- encodingFor ----
eq('enc video off', c.encodingFor('v', 0, 720), { active: false });
eq('enc video low from 720p', c.encodingFor('v', 1, 720), {
  active: true,
  maxBitrate: 150000,
  maxFramerate: 15,
  scaleResolutionDownBy: 2
});
eq('enc video med from 720p', c.encodingFor('v', 2, 720), {
  active: true,
  maxBitrate: 500000,
  maxFramerate: 24,
  scaleResolutionDownBy: 720 / 540
});
eq('enc video high from 720p', c.encodingFor('v', 3, 720), {
  active: true,
  maxBitrate: 1200000,
  maxFramerate: 30,
  scaleResolutionDownBy: 1
});
eq('enc video never upscales (360p camera at high)', c.encodingFor('v', 3, 360).scaleResolutionDownBy, 1);
eq('enc full from a 1080p camera', c.encodingFor('v', 4, 1080), {
  active: true,
  maxBitrate: c.VIDEO[4].bps,
  maxFramerate: 30,
  scaleResolutionDownBy: 1
});
eq('enc high from a 1080p camera scales to 720', c.encodingFor('v', 3, 1080).scaleResolutionDownBy, 1.5);
eq('enc full from a 720p-only camera sends 720 (never upscales)', c.encodingFor('v', 4, 720).scaleResolutionDownBy, 1);
eq('enc video unknown source height = 720', c.encodingFor('v', 1, 0).scaleResolutionDownBy, 2);
eq(
  'enc audio',
  [0, 1, 2].map(i => c.encodingFor('a', i)),
  [
    { active: true, maxBitrate: 24000 },
    { active: true, maxBitrate: 32000 },
    { active: true, maxBitrate: 64000 }
  ]
);

// ---- effectiveCap: lowest of my upload, peer download, adaptation ----
eq('effectiveCap min per kind', c.effectiveCap({ v: 3, a: 2 }, { v: 1, a: 2 }, { v: 2, a: 0 }), { v: 1, a: 0 });
eq('effectiveCap peer download off -> video off', c.effectiveCap({ v: 3, a: 2 }, { v: 0, a: 1 }, { v: 3, a: 2 }), {
  v: 0,
  a: 1
});

// ---- pressureFromHealth ----
const NOW = 1e6,
  H = o => Object.assign({ ahead: 300, ingestRate: 1.0, stalled: false, stalledAt: 0, playing: true, t: NOW - 500 }, o);
eq('p: no health -> 0', c.pressureFromHealth(null, NOW), 0);
eq('p: stale health (>5 s) -> 0', c.pressureFromHealth(H({ t: NOW - 6000, stalled: true }), NOW), 0);
eq(
  'p: network stall now -> 3',
  c.pressureFromHealth(H({ stalled: true, stalledAt: NOW - 100, stallKind: 'network-starved' }), NOW),
  3
);
eq(
  'p: dry-buffer stall (transient) -> 3',
  c.pressureFromHealth(H({ stalled: true, stalledAt: NOW - 100, stallKind: 'transient' }), NOW),
  3
);
eq(
  'p: network stall 8 s ago -> 3',
  c.pressureFromHealth(H({ stalledAt: NOW - 8000, stallKind: 'network-starved' }), NOW),
  3
);
eq(
  'p: network stall 12 s ago, healthy now -> 0',
  c.pressureFromHealth(H({ stalledAt: NOW - 12000, stallKind: 'network-starved' }), NOW),
  0
);
// a room scrub/correction seeks everyone at once: that "stall" must not kill every camera
eq(
  'p: stall right after a seek -> 0',
  c.pressureFromHealth(H({ stalled: true, stalledAt: NOW - 1000, stallKind: 'seek' }), NOW),
  0
);
eq(
  'p: startup stall (no ingest history yet) -> 0',
  c.pressureFromHealth(H({ stalled: true, stalledAt: NOW - 500, stallKind: 'unknown' }), NOW),
  0
);
eq(
  'p: stall with data in hand (decode) -> 0',
  c.pressureFromHealth(H({ stalled: true, stalledAt: NOW - 500, stallKind: 'not-network' }), NOW),
  0
);
eq(
  'p: seek stall but the buffer IS draining -> the drain rule still applies',
  c.pressureFromHealth(H({ stalled: true, stalledAt: NOW - 500, stallKind: 'seek', ahead: 30, ingestRate: 0.5 }), NOW),
  2
);
eq(
  'p: stall with no kind (older telemetry) counts as network',
  c.pressureFromHealth(H({ stalled: true, stalledAt: NOW - 100 }), NOW),
  3
);
eq('p: paused movie -> 0', c.pressureFromHealth(H({ playing: false, ahead: 5, ingestRate: 0.2 }), NOW), 0);
eq('p: unknown ingest -> 0', c.pressureFromHealth(H({ ahead: 5, ingestRate: null }), NOW), 0);
eq('p: draining, ahead 40 -> 2', c.pressureFromHealth(H({ ahead: 40, ingestRate: 0.8 }), NOW), 2);
eq('p: draining, ahead 90 -> 1', c.pressureFromHealth(H({ ahead: 90, ingestRate: 0.8 }), NOW), 1);
eq('p: draining, deep bank 400 -> 0', c.pressureFromHealth(H({ ahead: 400, ingestRate: 0.8 }), NOW), 0);
eq('p: DirectPlay full-and-steady (30 s @ 1.0x) -> 0', c.pressureFromHealth(H({ ahead: 30, ingestRate: 1.0 }), NOW), 0);
eq('p: thin and barely building (10 s @ 1.2x) -> 1', c.pressureFromHealth(H({ ahead: 10, ingestRate: 1.2 }), NOW), 1);
// DirectPlay paces its own download: thin + ~1x is normal there; only nearly dry AND draining counts
eq(
  'p: DirectPlay 4 s ahead @ 0.75x -> 0',
  c.pressureFromHealth(H({ srcKind: 'progressive', ahead: 4, ingestRate: 0.75 }), NOW),
  0
);
eq(
  'p: DirectPlay 40 s ahead @ 0.8x -> 0',
  c.pressureFromHealth(H({ srcKind: 'progressive', ahead: 40, ingestRate: 0.8 }), NOW),
  0
);
eq(
  'p: DirectPlay 10 s ahead @ 1.2x -> 0',
  c.pressureFromHealth(H({ srcKind: 'progressive', ahead: 10, ingestRate: 1.2 }), NOW),
  0
);
eq(
  'p: DirectPlay 1.5 s ahead and draining -> 2',
  c.pressureFromHealth(H({ srcKind: 'progressive', ahead: 1.5, ingestRate: 0.6 }), NOW),
  2
);
eq(
  'p: DirectPlay 1.5 s ahead but filling -> 0',
  c.pressureFromHealth(H({ srcKind: 'progressive', ahead: 1.5, ingestRate: 1.4 }), NOW),
  0
);
eq(
  'p: DirectPlay network stall still -> 3',
  c.pressureFromHealth(
    H({ srcKind: 'progressive', stalled: true, stalledAt: NOW - 100, stallKind: 'network-starved' }),
    NOW
  ),
  3
);
// the end of an episode: a copy (or any buffer holding the rest) reads ingest 0 with ahead = time left
eq('p: a copy 53 s from its end -> 0', c.pressureFromHealth(H({ srcKind: 'copy', ahead: 53, ingestRate: 0 }), NOW), 0);
eq(
  'p: a copy anywhere, even "stalled" -> 0',
  c.pressureFromHealth(
    H({
      srcKind: 'copy',
      ahead: 900,
      ingestRate: 0,
      stalled: true,
      stalledAt: NOW - 100,
      stallKind: 'network-starved'
    }),
    NOW
  ),
  0
);
eq(
  'p: HLS whose buffer reaches the end -> 0',
  c.pressureFromHealth(H({ srcKind: 'mse-hls', ahead: 50, ingestRate: 0, toEnd: true }), NOW),
  0
);
eq(
  'p: HLS short of the end still drains -> 2',
  c.pressureFromHealth(H({ srcKind: 'mse-hls', ahead: 50, ingestRate: 0, toEnd: false }), NOW),
  2
);
eq(
  'p: HLS keeps the drain rule (40 s @ 0.8x) -> 2',
  c.pressureFromHealth(H({ srcKind: 'mse-hls', ahead: 40, ingestRate: 0.8 }), NOW),
  2
);
eq(
  'p: thin but filling fast (10 s @ 8x, just started) -> 0',
  c.pressureFromHealth(H({ ahead: 10, ingestRate: 8 }), NOW),
  0
);
// a movie in pieces: hls.js parks ~60 s ahead at 1.0x whatever is on disk behind it (hereS)
const P = o => H(Object.assign({ srcKind: 'pieces', ahead: 58, ingestRate: 0.9 }, o));
eq(
  'p: pieces with 120 s here -> 0, whatever the buffer does',
  [
    c.pressureFromHealth(P({ hereS: 120 }), NOW),
    c.pressureFromHealth(P({ hereS: 120, ahead: 5, ingestRate: 0.2 }), NOW)
  ],
  [0, 0]
);
eq(
  'p: pieces with 119 s here: the drain rules',
  [
    c.pressureFromHealth(P({ hereS: 119 }), NOW),
    c.pressureFromHealth(P({ hereS: 119, ahead: 90 }), NOW),
    c.pressureFromHealth(P({ hereS: 119, ahead: 200 }), NOW)
  ],
  [2, 1, 0]
);
eq('p: pieces, no hereS -> the drain rules', c.pressureFromHealth(P({}), NOW), 2);
eq(
  'p: a network stall on pieces -> 3, however much is here',
  [
    c.pressureFromHealth(P({ hereS: 500, stalled: true, stalledAt: NOW - 100, stallKind: 'network-starved' }), NOW),
    c.pressureFromHealth(P({ hereS: 500, stalledAt: NOW - 8000, stallKind: 'transient' }), NOW)
  ],
  [3, 3]
);
eq(
  'p: pieces, a stall that says nothing of the link -> 0',
  c.pressureFromHealth(P({ hereS: 500, stalled: true, stalledAt: NOW - 100, stallKind: 'not-network' }), NOW),
  0
);
eq(
  'p: a copy is unchanged (a stall on it is still nothing)',
  c.pressureFromHealth(
    H({ srcKind: 'copy', hereS: 0, stalled: true, stalledAt: NOW - 100, stallKind: 'network-starved' }),
    NOW
  ),
  0
);
eq(
  'piecesSafe: the line, and only pieces',
  [
    c.piecesSafe({ srcKind: 'pieces', hereS: 120 }),
    c.piecesSafe({ srcKind: 'pieces', hereS: 119 }),
    c.piecesSafe({ srcKind: 'pieces' }),
    c.piecesSafe({ srcKind: 'mse-hls', hereS: 500 }),
    c.piecesSafe(null)
  ],
  [true, false, false, false, false]
);
eq("PIECES_SAFE_S is the roll's urgent line", c.PIECES_SAFE_S, require('../../web/local-copy-roll.js').ROLL_URGENT_S);
// an item starting up (stall-telemetry 'starting': new src / a load began, until it has
// played 8 s) is never pressure, whatever its stall or drain looks like (2026-10-05 22:51: the new
// episode's first stall read network-starved off the OLD episode's ingest history -> p3)
eq(
  'p: starting + network-starved stall -> 0',
  c.pressureFromHealth(H({ starting: true, stalled: true, stalledAt: NOW - 100, stallKind: 'network-starved' }), NOW),
  0
);
eq(
  'p: starting + draining thin buffer -> 0',
  c.pressureFromHealth(H({ starting: true, srcKind: 'mse-hls', ahead: 10, ingestRate: 0.5 }), NOW),
  0
);
eq(
  'p: not starting, same stall -> 3',
  c.pressureFromHealth(H({ starting: false, stalled: true, stalledAt: NOW - 100, stallKind: 'network-starved' }), NOW),
  3
);
eq(
  'p: a startup-kind stall after the window -> 0',
  c.pressureFromHealth(H({ stalled: true, stalledAt: NOW - 100, stallKind: 'startup' }), NOW),
  0
);

// ---- shedOrder: camera goes first, audio keeps a floor ----
eq(
  'shed 0..3 (no pressure = the top tier: a link is still capped by what its viewer asks)',
  [0, 1, 2, 3].map(p => c.shedOrder(p)),
  [
    { v: 4, a: 2 },
    { v: 2, a: 2 },
    { v: 1, a: 1 },
    { v: 0, a: 0 }
  ]
);

// ---- nextTier: down at once. A long squeeze climbs back (after 10 s of room audio returns in
// ONE step, then video one rung per 10 s); a short one (< 30 s) comes straight back ----
let s = c.initialAdapt();
eq('adapt starts at max', s, { v: 4, a: 2, calmSince: null, downAt: null });
// a new link knows nothing of its receiver yet: it must assume the 720p ceiling, not 1080p --
// else every join/reconnect sends 'full' and raises the camera for 30 s before the first caps
eq('a new link assumes the 720p ceiling until its receiver asks', c.initialPeerDown(), { v: 3, a: 2 });
eq('...so a fresh link sends at most 720p', c.effectiveCap({ v: 4, a: 2 }, c.initialPeerDown(), c.initialAdapt()).v, 3);
s = c.nextTier(s, 2, 0);
eq('down at once to the p2 ceiling; the squeeze starts', s, { v: 1, a: 1, calmSince: null, downAt: 0 });
s = c.nextTier(s, 3, 1000);
eq('further down on p3 (same squeeze)', s, { v: 0, a: 0, calmSince: null, downAt: 0 });
s = c.nextTier(s, 3, 40000);
eq('still squeezed 40 s later', s, { v: 0, a: 0, calmSince: null, downAt: 0 });
s = c.nextTier(s, 0, 42000);
eq('room to rise starts the calm clock, no step yet', s, { v: 0, a: 0, calmSince: 42000, downAt: 0 });
s = c.nextTier(s, 0, 51000);
eq('9 s calm: still no step', s, { v: 0, a: 0, calmSince: 42000, downAt: 0 });
s = c.nextTier(s, 0, 52000);
eq('long squeeze, 10 s calm: audio straight back to full (it is cheap), video untouched', s, {
  v: 0,
  a: 2,
  calmSince: 52000,
  downAt: 0
});
s = c.nextTier(s, 0, 62000);
eq('then video one rung', s, { v: 1, a: 2, calmSince: 62000, downAt: 0 });
s = c.nextTier(s, 1, 65000);
eq('p1 ceiling (v med) above current: clock keeps running', s, { v: 1, a: 2, calmSince: 62000, downAt: 0 });
s = c.nextTier(s, 1, 72000);
eq('rise to the p1 ceiling only', s, { v: 2, a: 2, calmSince: 72000, downAt: 0 });
s = c.nextTier(s, 1, 100000);
eq('at the ceiling: clock stops', s, { v: 2, a: 2, calmSince: null, downAt: 0 });
s = c.nextTier(s, 2, 101000);
eq('a drop resets the clock', s, { v: 1, a: 1, calmSince: null, downAt: 0 });
// a short squeeze (one startup stall: p3 held 10 s) is back at FULL 10 s after it ends
let b2 = c.nextTier(c.initialAdapt(), 3, 0);
b2 = c.nextTier(b2, 3, 10000);
b2 = c.nextTier(b2, 0, 11000);
eq('blip: calm clock starts', b2, { v: 0, a: 0, calmSince: 11000, downAt: 0 });
b2 = c.nextTier(b2, 0, 21000);
eq('blip: 10 s calm -> straight back to full, squeeze over', b2, { v: 4, a: 2, calmSince: null, downAt: null });
// short squeeze that eases to p1 (not to 0): back to the p1 ceiling in one step, squeeze still on
let b3 = c.nextTier(c.initialAdapt(), 3, 0);
b3 = c.nextTier(b3, 1, 5000);
b3 = c.nextTier(b3, 1, 15000);
eq('blip to p1: straight to the p1 ceiling', b3, { v: 2, a: 2, calmSince: null, downAt: 0 });
b3 = c.nextTier(b3, 0, 16000);
b3 = c.nextTier(b3, 0, 26000);
eq('then from p1 to 0 within 30 s of the start: full', b3, { v: 4, a: 2, calmSince: null, downAt: null });
// a squeeze that clears and a NEW one later counts from the new drop
let b4 = c.nextTier(c.initialAdapt(), 2, 0);
b4 = c.nextTier(b4, 0, 1000);
b4 = c.nextTier(b4, 0, 11000);
eq('first blip over', b4.downAt, null);
b4 = c.nextTier(b4, 2, 500000);
eq('new squeeze starts its own clock', b4.downAt, 500000);
// full recovery from the floor at pressure 0 after a LONG squeeze: audio + 3 video rungs to 720p
// = 4 x 10 s; the 1080p rung (pure call only) is one more
let r = { v: 0, a: 0, calmSince: null, downAt: -60000 },
  t = 0;
while ((r.v < 3 || r.a < 2) && t < 600000) {
  r = c.nextTier(r, 0, t);
  t += 1000;
}
eq('recovery to 720p after a long squeeze takes ~40 s, not minutes', t <= 42000, true);
while (r.v < 4 && t < 600000) {
  r = c.nextTier(r, 0, t);
  t += 1000;
}
eq('and to 1080p ~10 s later', t <= 52000, true);
// state from before downAt existed (no field) behaves as a long squeeze, never throws
eq('legacy state without downAt', c.nextTier({ v: 1, a: 2, calmSince: 0 }, 0, 10000), {
  v: 2,
  a: 2,
  calmSince: 10000,
  downAt: null
});

// ---- ids / politeness ----
const ids = Array.from({ length: 50 }, () => c.newCallId());
eq(
  'call ids match the server regex',
  ids.every(i => /^[A-Za-z0-9-]{8,64}$/.test(i)),
  true
);
eq('call ids are unique', new Set(ids).size, 50);
eq('lower id offers', [c.isOfferer('c1abc', 'c2abc'), c.isOfferer('c2abc', 'c1abc')], [true, false]);
eq('polite = lower id', [c.isPolite('c1abc', 'c2abc'), c.isPolite('c2abc', 'c1abc')], [true, false]);

// ---- sigRoute: the data channel only while the pair is CONNECTED ----
eq('route connected+open -> ctl', c.sigRoute('open', 'connected'), 'ctl');
eq(
  'route open but ICE disconnected -> ws (the channel can report open on a dead path)',
  c.sigRoute('open', 'disconnected'),
  'ws'
);
eq('route open but failed -> ws', c.sigRoute('open', 'failed'), 'ws');
eq('route connecting -> ws', c.sigRoute('connecting', 'new'), 'ws');
eq('route no channel -> ws', c.sigRoute(undefined, 'connected'), 'ws');

// ---- parseCaps / capsIdx ----
const DEF = { up: { v: 'full', a: 64000 }, down: { v: 'full', a: 64000 } };
eq(
  'parseCaps garbage -> defaults',
  ['', 'nope', '{"up":7}', null, '[]'].map(x => c.parseCaps(x)),
  [DEF, DEF, DEF, DEF, DEF]
);
eq('parseCaps valid', c.parseCaps('{"up":{"v":"low","a":24000},"down":{"v":"off","a":32000}}'), {
  up: { v: 'low', a: 24000 },
  down: { v: 'off', a: 32000 }
});
eq('parseCaps field-wise fallback', c.parseCaps('{"up":{"v":"ultra","a":24000},"down":{"v":"med"}}'), {
  up: { v: 'full', a: 24000 },
  down: { v: 'med', a: 64000 }
});
// 'high' saved before 1080p existed was "the most there is"; saved since (ver 2) it means 720p
eq(
  'parseCaps: an old saved high = the top',
  c.parseCaps('{"up":{"v":"high","a":32000},"down":{"v":"high","a":64000}}'),
  { up: { v: 'full', a: 32000 }, down: { v: 'full', a: 64000 } }
);
eq(
  'parseCaps: a new saved high stays 720p',
  c.parseCaps(c.capsJson({ up: { v: 'high', a: 32000 }, down: { v: 'low', a: 64000 } })),
  { up: { v: 'high', a: 32000 }, down: { v: 'low', a: 64000 } }
);
eq('capsJson carries the version', JSON.parse(c.capsJson(DEF)).ver, 2);
// Settings hands over a choice with no version on it: 'High 720p' must stay 720p (review 2026-10-10)
eq(
  'capsFromUi: a high picked in Settings stays 720p',
  c.capsFromUi({ up: { v: 'high', a: 64000 }, down: { v: 'high', a: 32000 } }),
  { up: { v: 'high', a: 64000 }, down: { v: 'high', a: 32000 } }
);
eq('capsFromUi: still validated', c.capsFromUi({ up: { v: 'ultra' }, down: null }), DEF);
eq('capsFromUi: nothing -> defaults', c.capsFromUi(undefined), DEF);
eq('capsIdx', c.capsIdx({ up: { v: 'low', a: 24000 }, down: { v: 'med', a: 64000 } }), {
  up: { v: 1, a: 0 },
  down: { v: 2, a: 2 }
});

// ---- preferCodec: VP9 first (profile 0, then 2), the rest after in the browser's order ----
{
  const caps = [
    { mimeType: 'video/VP8' },
    { mimeType: 'video/rtx' },
    { mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=2' },
    { mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=0' },
    { mimeType: 'video/H264', sdpFmtpLine: 'profile-level-id=42e01f' },
    { mimeType: 'video/AV1' }
  ];
  const order = l => l.map(x => x.mimeType + (x.sdpFmtpLine ? ' ' + x.sdpFmtpLine : ''));
  eq('codec: VP9 profile 0, then 2, then the rest unchanged', order(c.preferCodec(caps, 'video/VP9')), [
    'video/VP9 profile-id=0',
    'video/VP9 profile-id=2',
    'video/VP8',
    'video/rtx',
    'video/H264 profile-level-id=42e01f',
    'video/AV1'
  ]);
  eq(
    'codec: no profile line counts as profile 0',
    order(c.preferCodec([{ mimeType: 'video/VP8' }, { mimeType: 'video/vp9' }], 'video/VP9')),
    ['video/vp9', 'video/VP8']
  );
  eq(
    'codec: no VP9 here -> null (browser default)',
    [c.preferCodec([{ mimeType: 'video/VP8' }], 'video/VP9'), c.preferCodec(undefined, 'video/VP9')],
    [null, null]
  );
}

// ---- call telemetry: stats collection + deltas ----
{
  const list = [
    { id: 'T', type: 'transport', selectedCandidatePairId: 'P2' },
    {
      id: 'P1',
      type: 'candidate-pair',
      nominated: true,
      state: 'succeeded',
      bytesReceived: 10,
      currentRoundTripTime: 0.9,
      localCandidateId: 'L1',
      remoteCandidateId: 'R1'
    },
    {
      id: 'P2',
      type: 'candidate-pair',
      nominated: true,
      state: 'succeeded',
      bytesReceived: 5,
      currentRoundTripTime: 0.0234,
      localCandidateId: 'L2',
      remoteCandidateId: 'R2'
    },
    { id: 'L1', type: 'local-candidate', candidateType: 'relay', address: '1.2.3.4' },
    { id: 'L2', type: 'local-candidate', candidateType: 'host', address: '100.64.0.1' },
    { id: 'R2', type: 'remote-candidate', candidateType: 'srflx', address: '100.64.0.2' },
    {
      id: 'iv',
      type: 'inbound-rtp',
      kind: 'video',
      bytesReceived: 1000000,
      packetsReceived: 900,
      packetsLost: 5,
      frameHeight: 720,
      framesPerSecond: 30
    },
    {
      id: 'ia',
      type: 'inbound-rtp',
      kind: 'audio',
      bytesReceived: 200000,
      packetsReceived: 100,
      packetsLost: 5,
      jitter: 0.012,
      audioLevel: 0.3
    },
    {
      id: 'ov',
      type: 'outbound-rtp',
      kind: 'video',
      bytesSent: 500000,
      frameHeight: 540,
      framesPerSecond: 24,
      codecId: 'CV'
    },
    { id: 'CV', type: 'codec', mimeType: 'video/VP9', payloadType: 98 },
    { id: 'oa', type: 'outbound-rtp', kind: 'audio', bytesSent: 100000 }
  ];
  const c1 = c.collectStats(list);
  eq(
    'stats: the selected pair wins over a busier nominated one',
    [c1.rttMs, c1.cand, c1.candRemote],
    [23, 'host', 'srflx']
  );
  eq(
    'stats: counters summed',
    [c1.inV, c1.inA, c1.outV, c1.outA, c1.recv, c1.lost],
    [1000000, 200000, 500000, 100000, 1000, 10]
  );
  eq(
    'stats: picture + audio fields',
    [c1.inH, c1.inFps, c1.outH, c1.outFps, c1.jitterMs, c1.level],
    [720, 30, 540, 24, 12, 0.3]
  );
  eq('stats: the camera codec as sent', c1.codec, 'vp9');
  eq(
    'stats: no addresses anywhere',
    JSON.stringify(c1).indexOf('100.64') === -1 && JSON.stringify(c1).indexOf('1.2.3.4') === -1,
    true
  );
  // WebKit: no transport.selectedCandidatePairId -> the nominated succeeded pair with most bytes
  const c2 = c.collectStats(list.filter(s => s.type !== 'transport'));
  eq('stats: fallback pair without a transport entry', [c2.rttMs, c2.cand], [900, 'relay']);
  // 30 s later: +3.75 MB in, +1.5 MB out, 50 more packets of which 10 lost
  const cur = Object.assign({}, c1, {
    inV: 1000000 + 3000000,
    inA: 200000 + 750000,
    outV: 500000 + 1200000,
    outA: 100000 + 300000,
    recv: 1040,
    lost: 20
  });
  eq('delta: kbps + loss over 30 s', c.statsDelta(c1, cur, 30000), {
    inKbps: 1000,
    outKbps: 400,
    inAudioKbps: 200,
    outAudioKbps: 80,
    lossPct: 20
  });
  // pair rebuilt: counters restart lower -> count from zero, never negative
  const reset = Object.assign({}, c1, { inV: 300000, inA: 75000, outV: 0, outA: 0, recv: 10, lost: 0 });
  eq('delta: rebuilt pair counts from zero', c.statsDelta(c1, reset, 30000), {
    inKbps: 100,
    outKbps: 0,
    inAudioKbps: 20,
    outAudioKbps: 0,
    lossPct: 0
  });
  eq('delta: first report without a previous sample', c.statsDelta(null, c1, 30000).inKbps, 320);
  eq('lip sync: no playout estimates -> no skew', [c1.avSkewMs, c1.vFrames], [null, null]);
  // voice playing sender time ...200.4, picture ...080.1: the voice is 120 ms ahead
  const synced = list.map(s =>
    s.id === 'iv'
      ? Object.assign({}, s, { framesDecoded: 4500, estimatedPlayoutTimestamp: 4000862466080.1 })
      : s.id === 'ia'
        ? Object.assign({}, s, { estimatedPlayoutTimestamp: 4000862466200.4 })
        : s
  );
  eq(
    'lip sync: skew = audio - video playout (+ = voice ahead)',
    [c.collectStats(synced).avSkewMs, c.collectStats(synced).vFrames],
    [120, 4500]
  );
  // Chrome leaves estimatedPlayoutTimestamp out for a pair it doesn't sync (no shared stream)
  const half = synced.map(s => (s.id === 'iv' ? Object.assign({}, s, { estimatedPlayoutTimestamp: undefined }) : s));
  eq('lip sync: one side without an estimate -> no skew', c.collectStats(half).avSkewMs, null);
}

// ---- call photos: the camera is held at 1080p while they're on for everyone ----
{
  const on = [{ photos: true }, { photos: true }],
    one = [{ photos: true }, { photos: false }];
  eq('hold: photos on for everyone -> held', c.holdForPhotos(true, on, 0), true);
  eq('hold: my own setting off -> not held', c.holdForPhotos(false, on, 0), false);
  eq('hold: someone else off -> not held', c.holdForPhotos(true, one, 0), false);
  eq('hold: alone -> not held', c.holdForPhotos(true, [{ photos: true }], 0), false);
  eq(
    'hold: my movie under pressure -> not held (the photo raises the camera instead)',
    [1, 2, 3].map(p => c.holdForPhotos(true, on, p)),
    [false, false, false]
  );
  // the hold is captureTarget's "any full" input: 1080p while held, 720p CAPTURE_HOLD_MS after
  eq(
    'hold: as a capture reason',
    [
      c.captureTarget(c.holdForPhotos(true, on, 0), null, 1000).h,
      c.captureTarget(false, 1000, 1000 + 29000).h,
      c.captureTarget(false, 1000, 1000 + 31000).h
    ],
    [1080, 1080, 720]
  );
}

// ---- call photos: which frame is taken (2026-10-12: all-black photos) ----
{
  // frames every 100 ms: [sized, luma] -> the index taken
  const pickAt = frames => {
    let st = null;
    for (let i = 0; i < frames.length; i++) {
      const r = c.stillPick(st, frames[i][0], frames[i][1], i * 100);
      st = r.st;
      if (r.take) return i;
    }
    return -1;
  };
  eq(
    'still: a restarted camera: black, then dark while exposure settles -> the first settled frame',
    pickAt([
      [false, 90],
      [true, 0],
      [true, 0],
      [true, 9],
      [true, 30],
      [true, 60],
      [true, 78],
      [true, 84],
      [true, 86]
    ]),
    7
  );
  eq(
    'still: a camera already at its size and lit -> the second frame (brightness confirmed)',
    pickAt([
      [true, 100],
      [true, 101]
    ]),
    1
  );
  eq(
    'still: never steady -> taken STILL.settleMs after the size arrived',
    pickAt(Array.from({ length: 40 }, (_, i) => [i >= 2, i % 2 ? 40 : 90])),
    2 + c.STILL.settleMs / 100
  );
  eq(
    'still: black for good (lens covered) -> whatever comes at STILL.maxMs',
    pickAt(Array.from({ length: 60 }, () => [true, 0])),
    c.STILL.maxMs / 100
  );
  eq(
    'still: never reaches the wanted size -> taken at STILL.maxMs',
    pickAt(Array.from({ length: 60 }, () => [false, 100])),
    c.STILL.maxMs / 100
  );
  eq(
    'still: brightness unreadable -> the first frame of the size',
    pickAt([
      [false, null],
      [true, null]
    ]),
    1
  );
}

// ---- lip sync backstop ----
{
  const run = (samples, st, t0) => {
    let s = st || null,
      t = t0 || 0,
      heals = [];
    samples.forEach(([skew, moving]) => {
      s = c.avWatch(s, skew, moving, t);
      if (s.heal) heals.push(t);
      t += 1000;
    });
    return { s, heals };
  };
  const bad = n => Array.from({ length: n }, () => [-900, true]);
  eq('av: in sync never heals', run(Array.from({ length: 100 }, () => [60, true])).heals, []);
  eq('av: AV.n bad samples in a row heal once', run(bad(c.AV.n)).heals, [(c.AV.n - 1) * 1000]);
  eq('av: one short of AV.n does not', run(bad(c.AV.n - 1)).heals, []);
  eq('av: a good sample restarts the count', run(bad(c.AV.n - 1).concat([[100, true]], bad(c.AV.n - 1))).heals, []);
  eq(
    'av: a still picture (camera off / frozen) restarts the count',
    run(bad(10).concat([[-900, false]], bad(c.AV.n - 1))).heals,
    []
  );
  eq('av: no estimate restarts the count', run(bad(10).concat([[null, true]], bad(c.AV.n - 1))).heals, []);
  eq('av: the threshold is strict', run(Array.from({ length: c.AV.n }, () => [c.AV.badMs, true])).heals, []);
  // still off after the rebuild: the next heal waits out AV.gapMs
  const r1 = run(bad(c.AV.n * 3));
  eq('av: at most one heal per AV.gapMs', r1.heals.length, 1);
  const r2 = run(bad(c.AV.n), r1.s, r1.heals[0] + c.AV.gapMs);
  eq('av: a heal again once AV.gapMs has passed', r2.heals.length, 1);
}

// ---- receive resolution from the displayed size (by what each tier really delivers) ----
eq('display tier: nothing shown -> smallest live tier', [0, -1, NaN, undefined].map(c.tierForDisplay), [1, 1, 1, 1]);
eq('display tier: sidebar tile 181 px (1x) -> low (~180 lines)', c.tierForDisplay(181), 1);
eq('display tier: 200 device px -> low', c.tierForDisplay(200), 1);
eq('display tier: same tile on Retina (362 device px) -> med (540)', c.tierForDisplay(362), 2);
eq('display tier: big floating window 486 px (1x) -> med', c.tierForDisplay(486), 2);
eq('display tier: 600 device px -> med', c.tierForDisplay(600), 2);
eq('display tier: 601+ device px -> high (720)', [601, 972, 5000].map(c.tierForDisplay), [3, 3, 3]);
// pure call lifts the ceiling to 1080p: only a picture taller than what 720p gives asks for it
eq(
  'pure: up to 720 device px -> high',
  [601, 720].map(px => c.tierForDisplay(px, 4)),
  [3, 3]
);
eq(
  'pure: past 720 device px -> full',
  [721, 1080, 2000].map(px => c.tierForDisplay(px, 4)),
  [4, 4, 4]
);
eq(
  'pure: small pictures unchanged',
  [181, 362].map(px => c.tierForDisplay(px, 4)),
  [1, 2]
);
eq('receive ceiling: 720p unless pure call or a free link', [c.receiveCeil(false), c.receiveCeil(true)], [3, 4]);
// a free link (user 10-31): the movie plays from a party copy and nothing is downloading
eq('free link: playing a copy, nothing downloading', c.linkFree(H({ srcKind: 'copy' }), null, NOW), true);
eq('free link: a paused copy counts too', c.linkFree(H({ srcKind: 'copy', playing: false }), null, NOW), true);
eq(
  'free link: not while a copy downloads (paced, unseen by pressure)',
  c.linkFree(H({ srcKind: 'copy' }), { itemId: 'x' }, NOW),
  false
);
eq(
  'free link: not on a stream (hls / progressive / unknown)',
  ['hls', 'progressive', undefined].map(k => c.linkFree(H({ srcKind: k }), null, NOW)),
  [false, false, false]
);
eq(
  'free link: no health (nothing playing) or stale health -> no',
  [c.linkFree(null, null, NOW), c.linkFree(H({ srcKind: 'copy', t: NOW - 6000 }), null, NOW)],
  [false, false]
);
eq(
  'free link: pieces with 120 s here, playing or paused',
  [
    c.linkFree(H({ srcKind: 'pieces', hereS: 120 }), null, NOW),
    c.linkFree(H({ srcKind: 'pieces', hereS: 120, playing: false }), null, NOW)
  ],
  [true, true]
);
eq('free link: not on pieces with 119 s here', c.linkFree(H({ srcKind: 'pieces', hereS: 119 }), null, NOW), false);
eq(
  'free link: not while anything downloads (a job, or the roll bursting: copyJob)',
  [
    c.linkFree(H({ srcKind: 'pieces', hereS: 500 }), { itemId: 'x' }, NOW),
    c.linkFree(H({ srcKind: 'pieces', hereS: 500 }), { roll: true }, NOW),
    c.linkFree(H({ srcKind: 'copy' }), { roll: true }, NOW)
  ],
  [false, false, false]
);
eq(
  'free link: stale pieces health -> no',
  c.linkFree(H({ srcKind: 'pieces', hereS: 500, t: NOW - 6000 }), null, NOW),
  false
);
eq(
  'per-person tier: not on screen (0 / missing / junk) -> off',
  [0, undefined, null, -1, NaN].map(c.displayTier),
  [0, 0, 0, 0, 0]
);
eq('per-person tier: tucked away (1 px) -> low, instant to show again', c.displayTier(1), 1);
eq('per-person tier: strip tile 110 px -> low; big speaker 700 px -> high', [110, 700].map(c.displayTier), [1, 3]);
eq('per-person tier: picture-in-picture -> high', c.displayTier(Infinity), 3);
eq('per-person tier: picture-in-picture outside pure call stays 720p', c.displayTier(Infinity, 3), 3);
eq(
  'per-person tier: pure call, picture-in-picture -> full; big stage tile -> full; off stays off',
  [c.displayTier(Infinity, 4), c.displayTier(1000, 4), c.displayTier(0, 4)],
  [4, 4, 0]
);

// ---- captureTarget: the camera goes to 1080p only while a link is sent 1080p, +30 s ----
eq('capture: nobody wants full -> 720', c.captureTarget(false, null, 1000), { h: 720, fullAt: null });
eq('capture: a link at full -> 1080, remembered', c.captureTarget(true, null, 1000), { h: 1080, fullAt: 1000 });
eq('capture: 29 s after the last full link -> still 1080', c.captureTarget(false, 1000, 30000), {
  h: 1080,
  fullAt: 1000
});
eq('capture: 30 s after -> back to 720', c.captureTarget(false, 1000, 31000), { h: 720, fullAt: 1000 });

// ---- photoSize: the camera's biggest picture at the stream's aspect ratio, at most 4K ----
const MAX4K = { w: 3840, h: 2160 };
eq(
  'photo: 1080p webcam streaming 720p -> 1920x1080',
  c.photoSize({ width: 1280, height: 720 }, { width: { max: 1920 }, height: { max: 1080 } }, MAX4K),
  { w: 1920, h: 1080 }
);
eq(
  'photo: 4K webcam -> 3840x2160',
  c.photoSize({ width: 1280, height: 720 }, { width: { max: 4096 }, height: { max: 2160 } }, MAX4K),
  { w: 3840, h: 2160 }
);
eq(
  'photo: 4:3 sensor keeps the 16:9 stream shape',
  c.photoSize({ width: 1280, height: 720 }, { width: { max: 2592 }, height: { max: 1944 } }, MAX4K),
  { w: 2592, h: 1458 }
);
eq(
  'photo: already at its biggest -> null (take the frame as is)',
  c.photoSize({ width: 1920, height: 1080 }, { width: { max: 1920 }, height: { max: 1080 } }, MAX4K),
  null
);
eq(
  'photo: no capabilities (some browsers) -> null',
  [
    c.photoSize({ width: 1280, height: 720 }, {}, MAX4K),
    c.photoSize({}, { width: { max: 1920 }, height: { max: 1080 } }, MAX4K)
  ],
  [null, null]
);
eq(
  'photo: portrait phone stream keeps portrait',
  c.photoSize({ width: 720, height: 1280 }, { width: { max: 1920 }, height: { max: 1920 } }, MAX4K),
  { w: 1080, h: 1920 }
);

// ---- photosAllOn: everyone in the call, at least two ----
eq('photos: everyone on', c.photosAllOn([{ photos: true }, { photos: true }]), true);
eq(
  'photos: one off / one old client (no flag) -> no',
  [c.photosAllOn([{ photos: true }, { photos: false }]), c.photosAllOn([{ photos: true }, {}])],
  [false, false]
);
eq(
  'photos: alone or empty -> no',
  [c.photosAllOn([{ photos: true }]), c.photosAllOn([]), c.photosAllOn(null)],
  [false, false, false]
);

// ---- rejoinPlan: a reload rejoins the same room within 2 min ----
const RJ = 5e6;
eq('rejoin: same room, 10 s later, camera on', c.rejoinPlan({ room: 'g1', cam: true, t: RJ - 10000 }, 'g1', RJ), {
  cam: true
});
eq('rejoin: voice only stays voice only', c.rejoinPlan({ room: 'g1', cam: false, t: RJ - 1000 }, 'g1', RJ), {
  cam: false
});
eq('rejoin: another room -> no', c.rejoinPlan({ room: 'g1', cam: true, t: RJ - 1000 }, 'g2', RJ), null);
eq('rejoin: over 2 min -> no', c.rejoinPlan({ room: 'g1', cam: true, t: RJ - 121000 }, 'g1', RJ), null);
eq('rejoin: mark from the future (clock change) -> no', c.rejoinPlan({ room: 'g1', t: RJ + 5000 }, 'g1', RJ), null);
eq(
  'rejoin: no mark / no room -> no',
  [c.rejoinPlan(null, 'g1', RJ), c.rejoinPlan({ room: 'g1', t: RJ }, null, RJ)],
  [null, null]
);
eq('rejoin: malformed mark -> no', c.rejoinPlan({ room: 'g1', t: 'x' }, 'g1', RJ), null);

// ---- withDtx: Opus DTX asked for in the description this side sends ----
const SDP = [
  'v=0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63 0',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=rtpmap:63 red/48000/2',
  'a=fmtp:63 111/111',
  'a=rtpmap:0 PCMU/8000',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'a=rtpmap:96 VP8/90000',
  ''
].join('\r\n');
const DTX = c.withDtx(SDP);
eq(
  'dtx: added to the opus fmtp only',
  DTX.split('\r\n').filter(l => /usedtx/.test(l)),
  ['a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1']
);
eq('dtx: everything else as it was', DTX.replace(';usedtx=1', ''), SDP);
eq('dtx: twice is once', c.withDtx(DTX), DTX);
eq(
  'dtx: an opus line without fmtp gets one',
  c.withDtx('a=rtpmap:109 opus/48000/2\na=rtpmap:0 PCMU/8000'),
  'a=rtpmap:109 opus/48000/2\na=fmtp:109 usedtx=1\na=rtpmap:0 PCMU/8000'
);
eq(
  'dtx: already off stays off',
  c.withDtx('a=rtpmap:111 opus/48000/2\r\na=fmtp:111 usedtx=0'),
  'a=rtpmap:111 opus/48000/2\r\na=fmtp:111 usedtx=0'
);
eq('dtx: no sdp -> as is', [c.withDtx(undefined), c.withDtx('')], [undefined, '']);

// ---- the movie's duck: the envelope, fed a level in dB each poll ----
const D = c.DUCK,
  DUCK0 = { armMs: 0, holdMs: 0, depth: 0 };
const feed = (st, db, ms, dt = 25) => {
  for (let t = 0; t < ms; t += dt) st = c.duckStep(st, db, dt, D);
  return st;
};
const near = (x, want) => Math.abs(x - want) < 1e-9;
eq(
  'dbOf: full scale, a tenth, the floor',
  [c.dbOf(1), Math.round(c.dbOf(0.1) * 1e6) / 1e6, c.dbOf(1e-9)],
  [0, -20, -127]
);
eq(
  'dbOf: silence, nothing, garbage read as silent',
  [c.dbOf(0), c.dbOf(undefined), c.dbOf(null), c.dbOf(NaN), c.dbOf(-1)],
  [-127, -127, -127, -127, -127]
);
eq('duck: silence stays at 0', feed(DUCK0, -127, 60000), DUCK0);
eq('duck: under open stays at 0', feed(DUCK0, D.openDb - 1, 60000).depth, 0);
eq('duck: a NaN level is silence', feed(DUCK0, NaN, 1000).depth, 0);
eq('duck: a 20 ms click (one poll) does not trigger', feed(c.duckStep(DUCK0, -15, 20, D), -127, 1000).depth, 0);
eq('duck: a click across two polls (measured) does not trigger', feed(feed(DUCK0, -15, 50), -127, 1000).depth, 0);
eq('duck: arming starts over after a dip', feed(feed(feed(DUCK0, -20, 50), -127, 25), -20, 50).depth, 0);
const talk = feed(DUCK0, -20, Math.ceil((D.armMs + D.attackMs) / 25) * 25);
eq('duck: speech reaches depth 1 by arm + attack (to the next poll)', talk.depth, 1);
eq('duck: and is under way one poll after arming', feed(DUCK0, -20, 75).depth > 0, true);
eq('duck: a gap shorter than hold keeps the depth', feed(talk, -127, D.holdMs - 25).depth, 1);
const released = feed(talk, -127, D.holdMs + D.releaseMs / 2);
eq('duck: half way down half a release after hold', near(released.depth, 0.5), true);
eq('duck: full release to 0', feed(talk, -127, D.holdMs + D.releaseMs), { armMs: 0, holdMs: 0, depth: 0 });
eq('duck: a voice back during release goes down again', feed(released, -20, 25).depth > released.depth, true);
const late = c.duckStep(talk, -127, 1000, D);
eq(
  "duck: one 1000 ms step while silent spends hold and release (a throttled tab can't hold a duck)",
  [late.holdMs, near(late.depth, 1 - 400 / D.releaseMs)],
  [0, true]
);
eq('duck: the next one lets go', c.duckStep(late, -127, 1000, D).depth, 0);
eq("duck: one late loud poll counts as one poll, so it can't open alone", c.duckStep(DUCK0, -20, 1000, D).depth, 0);
eq(
  'duck: a tab at 1 Hz is delayed, not deaf',
  c.duckStep(c.duckStep(DUCK0, -20, 1000, D), -20, 1000, D).depth > 0,
  true
);
const between = (D.openDb + D.keepDb) / 2;
eq('duck: hysteresis: between keep and open does not open', feed(DUCK0, between, 5000).depth, 0);
eq('duck: hysteresis: but it keeps a duck open', feed(talk, between, 5000).depth, 1);
eq('duck: hysteresis: under keep lets go', feed(talk, D.keepDb - 1, D.holdMs + D.releaseMs).depth, 0);
eq('duck: keep sits above the measured worst room noise (-48)', D.keepDb > -48, true);
eq('duck: no time passing changes nothing', c.duckStep(talk, -127, 0, D).depth, 1);
eq('duck: a clock stepping back changes nothing', c.duckStep(talk, -127, -5000, D).holdMs, talk.holdMs);

// ---- boostVerdict: a boosted voice that stalls or goes silent while voice arrives ----
{
  const B = c.BOOST,
    z = { stallMs: 0, quietMs: 0 };
  const run = (n, s) => {
    let st = z,
      r = null;
    for (let i = 0; i < n; i++) {
      r = c.boostVerdict(st, s, B);
      st = r.st;
    }
    return r;
  };
  eq('boost: playing voice is fine', run(10, { dtMs: 1000, clockMs: 1000, db: -20, peak: 0.3 }).fail, null);
  eq(
    'boost: silence both ways is fine (nobody talking)',
    run(10, { dtMs: 1000, clockMs: 1000, db: -127, peak: 0 }).fail,
    null
  );
  eq(
    'boost: voice in, nothing out for 3 s: not yet',
    run(3, { dtMs: 1000, clockMs: 1000, db: -20, peak: 0 }).fail,
    null
  );
  eq(
    'boost: voice in, nothing out for 4 s: starved',
    run(4, { dtMs: 1000, clockMs: 1000, db: -20, peak: 0 }).fail,
    'starved'
  );
  eq(
    'boost: a quiet voice (under voiceDb) never counts',
    run(10, { dtMs: 1000, clockMs: 1000, db: -50, peak: 0 }).fail,
    null
  );
  let st = c.boostVerdict(
    c.boostVerdict(
      c.boostVerdict(z, { dtMs: 1000, clockMs: 1000, db: -20, peak: 0 }, B).st,
      { dtMs: 1000, clockMs: 1000, db: -20, peak: 0 },
      B
    ).st,
    { dtMs: 1000, clockMs: 1000, db: -20, peak: 0 },
    B
  ).st;
  eq(
    'boost: one tick that plays resets the count',
    c.boostVerdict(st, { dtMs: 1000, clockMs: 1000, db: -20, peak: 0.2 }, B).st.quietMs,
    0
  );
  eq(
    'boost: a pause between words keeps the count (neither in nor out)',
    c.boostVerdict(st, { dtMs: 1000, clockMs: 1000, db: -127, peak: 0 }, B).st.quietMs,
    3000
  );
  eq('boost: clock stopped 3 s: stalled', run(3, { dtMs: 1000, clockMs: 0, db: -127, peak: 0 }).fail, 'stalled');
  eq('boost: clock stopped 2 s: not yet', run(2, { dtMs: 1000, clockMs: 0, db: -127, peak: 0 }).fail, null);
  eq(
    'boost: a slow tick (clock moved 60%) is not a stall',
    run(10, { dtMs: 1000, clockMs: 600, db: -127, peak: 0 }).fail,
    null
  );
  eq(
    'boost: a wake from sleep (one 60 s gap, clock stopped) adds nothing',
    c.boostVerdict(z, { dtMs: 60000, clockMs: 0, db: -127, peak: 0 }, B),
    { st: z, fail: null }
  );
  eq(
    'boost: a throttled tick (4 s late, voice in, nothing out) adds nothing',
    c.boostVerdict({ stallMs: 0, quietMs: 3000 }, { dtMs: 4000, clockMs: 4000, db: -20, peak: 0 }, B),
    { st: { stallMs: 0, quietMs: 3000 }, fail: null }
  );
}

// ---- pure-call logging: what holds each direction, and when a line is due ----
eq('send limit: nothing holds it', c.sendLimit(4, 4, 4), { v: 4, why: 'none' });
eq('send limit: my upload setting', c.sendLimit(2, 4, 4), { v: 2, why: 'my-setting' });
eq('send limit: what they ask for', c.sendLimit(4, 2, 4), { v: 2, why: 'they-ask' });
eq('send limit: the link sheds below both', c.sendLimit(2, 2, 0), { v: 0, why: 'link' });
eq(
  'ask limit: my receive setting, my screen, neither',
  [c.askLimit(2, 4), c.askLimit(4, 3), c.askLimit(4, 4)],
  [
    { v: 2, why: 'my-setting' },
    { v: 3, why: 'my-screen' },
    { v: 4, why: 'none' }
  ]
);
eq(
  'the 11-20 pure call, as each side would have logged it',
  [
    c.pureLine('alice', c.sendLimit(2, 4, 4), c.askLimit(2, 4), 720),
    c.pureLine('bob', c.sendLimit(4, 2, 4), c.askLimit(4, 4), 720)
  ],
  ['with alice: send=med/my-setting ask=med/my-setting cam=720', 'with bob: send=med/they-ask ask=full/none cam=720']
);
{
  const H = c.PURE_LOG_HOLD_MS,
    z = { line: '', since: 0, sent: '' };
  let s = c.pureDue(z, 'a', 100);
  eq('pure line: a new one waits', [s.due, s.since], [false, 100]);
  eq('pure line: not before the hold', c.pureDue(s, 'a', 100 + H - 1).due, false);
  s = c.pureDue(s, 'a', 100 + H);
  eq('pure line: due once held', [s.due, s.sent], [true, 'a']);
  eq('pure line: sent once', c.pureDue(s, 'a', 100 + 5 * H).due, false);
  let t = c.pureDue(s, 'b', 200 + H);
  t = c.pureDue(t, 'a', 300 + H);
  eq('pure line: a flicker back to the one sent says nothing', c.pureDue(t, 'a', 300 + 3 * H).due, false);
}
eq(
  'caps as text',
  c.capsText(c.parseCaps('{"up":{"v":"med","a":64000},"down":{"v":"full","a":32000},"ver":2}')),
  'up=med/64k down=full/32k'
);

// ---- ICE servers for a mesh pair ----
{
  const turn = [{ urls: ['turn:t.example:3478'], username: 'u', credential: 'p' }];
  eq('ice: none from the server = no servers (tailnet)', c.rtcConfig(null), { iceServers: [] });
  eq("ice: the server's STUN/TURN", c.rtcConfig(turn), { iceServers: turn });
  eq('ice: a malformed server answer = none', c.rtcConfig({ urls: 'x' }), { iceServers: [] });
  eq('ice: relay only (Always use the relay)', c.rtcConfig(turn, true), {
    iceServers: turn,
    iceTransportPolicy: 'relay'
  });
  eq('ice: relay only with no servers = not forced', c.rtcConfig(null, true), { iceServers: [] });
}

// ---- the boosted voice's soft clipper: a copy of room.js clipCurve (the movie's volume boost) ----
{
  const room = require('../../web/room.js');
  [
    [2, 4097],
    [1.5, 101]
  ].forEach(([max, n]) =>
    eq(
      `softClipCurve copies agree, max ${max}`,
      Array.from(c.softClipCurve(max, n)),
      Array.from(room.clipCurve(max, n))
    )
  );
}

if (failures) {
  console.error(`${failures} FAILED`);
  process.exit(1);
}
console.log('all call helper tests passed');
