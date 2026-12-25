// Tests of the call's pure modules (web/src/call/). Run: node tests/web/test-call-logic.ts
import {
  isOfferer,
  isPolite,
  newCallId,
  preferCodec,
  rejoinPlan,
  rtcConfig,
  sigRoute,
  withDtx
} from '../../web/src/call/pairing.ts';
import type { RejoinMark } from '../../web/src/call/pairing.ts';
import { readPhotoNote } from '../../web/src/call/photo-channel.ts';
import {
  STILL,
  captureShort,
  captureTarget,
  holdForPhotos,
  photoSize,
  photosAllOn,
  stillPick
} from '../../web/src/call/picture.ts';
import type { Looking } from '../../web/src/call/picture.ts';
import {
  initialAdapt,
  initialPeerDown,
  linkFree,
  nextTier,
  piecesSafe,
  pressureFromHealth,
  shedOrder
} from '../../web/src/call/pressure.ts';
import type { Adapt } from '../../web/src/call/pressure.ts';
import { readCandidate, readCtl, readDescription, readRtc } from '../../web/src/call/signal.ts';
import { AV, avWatch, collectStats, flowStep, statsDelta } from '../../web/src/call/stats.ts';
import type { AvWatch, Flow, Sample, Stat } from '../../web/src/call/stats.ts';
import {
  AUDIO,
  PURE_LOG_HOLD_MS,
  VIDEO,
  askLimit,
  capsIdx,
  capsJson,
  capsText,
  displayTier,
  effectiveCap,
  encodingFor,
  parseCaps,
  pureDue,
  pureLine,
  receiveCeil,
  sendLimit,
  tierForDisplay,
  tierIndex
} from '../../web/src/call/tiers.ts';
import type { PureLog } from '../../web/src/call/tiers.ts';
import { BOOST, DUCK, boostVerdict, dbOf, duckStep } from '../../web/src/call/voice.ts';
import type { BoostLook, BoostVerdict, Duck } from '../../web/src/call/voice.ts';
import type { PeerView } from '../../web/src/call/view.ts';
import { dict } from '../../web/src/shared/dict.ts';
import type { CallOkOut, MemberView } from '../../web/src/shared/protocol.gen.ts';
import type { PlayHealth } from '../../web/src/telemetry/health.ts';
import { there } from './typed.ts';

let failures = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}

// ---- tiers ----
eq(
  'tierIndex video',
  ['off', 'low', 'med', 'high', 'full', 'ultra'].map(n => tierIndex('v', n)),
  [0, 1, 2, 3, 4, -1]
);
eq(
  'tierIndex audio',
  [24000, 32000, 64000, 128000].map(n => tierIndex('a', n)),
  [0, 1, 2, -1]
);

// ---- encodingFor: each tier's own bitrate and frame rate, scaled down from the camera, never up ----
eq('enc video off', encodingFor('v', 0, 720), { active: false });
const sent: [name: string, tier: number, srcHeight: number, scale: number][] = [
  ['low from 720p', 1, 720, 2],
  ['med from 720p', 2, 720, 720 / 540],
  ['high from 720p', 3, 720, 1],
  ['never upscales (360p camera at high)', 3, 360, 1],
  ['full from a 1080p camera', 4, 1080, 1],
  ['high from a 1080p camera scales to 720', 3, 1080, 1.5],
  ['full from a 720p-only camera sends 720 (never upscales)', 4, 720, 1],
  ['unknown source height = 720', 1, 0, 2]
];
for (const [name, i, h, scale] of sent)
  eq(`enc video ${name}`, encodingFor('v', i, h), {
    active: true,
    maxBitrate: there(VIDEO[i]).bps,
    maxFramerate: there(VIDEO[i]).fps,
    scaleResolutionDownBy: scale
  });
eq(
  'enc audio',
  [0, 1, 2].map(i => encodingFor('a', i)),
  AUDIO.map(b => ({ active: true, maxBitrate: b }))
);

// ---- effectiveCap: lowest of my upload, peer download, adaptation ----
eq('effectiveCap min per kind', effectiveCap({ v: 3, a: 2 }, { v: 1, a: 2 }, { v: 2, a: 0 }), { v: 1, a: 0 });
eq('effectiveCap peer download off -> video off', effectiveCap({ v: 3, a: 2 }, { v: 0, a: 1 }, { v: 3, a: 2 }), {
  v: 0,
  a: 1
});

// ---- pressureFromHealth: [name, the movie's health over a healthy one (null: none), pressure] ----
const NOW = 1e6,
  H = (o: Partial<PlayHealth>): PlayHealth => ({
    ...{ ahead: 300, toEnd: false, ingestRate: 1.0, stalled: false, stalledAt: 0, stallKind: '', starting: false },
    ...{ playing: true, srcKind: 'none', t: NOW - 500 },
    ...o
  });
const NET: Partial<PlayHealth> = { stalled: true, stalledAt: NOW - 100, stallKind: 'network-starved' };
const PIECES: Partial<PlayHealth> = { srcKind: 'pieces', ahead: 58, ingestRate: 0.9 }; // hls.js parks ~60 s ahead at 1.0x, whatever is on disk
const DP: Partial<PlayHealth> = { srcKind: 'progressive' }; // DirectPlay paces its own download: thin + ~1x is normal there
const healths: [name: string, health: Partial<PlayHealth> | null, want: number][] = [
  ['no health', null, 0],
  ['stale health (>5 s)', { t: NOW - 6000, stalled: true }, 0],
  ['network stall now', NET, 3],
  ['dry-buffer stall (transient)', { ...NET, stallKind: 'transient' }, 3],
  ['network stall 8 s ago', { stalledAt: NOW - 8000, stallKind: 'network-starved' }, 3],
  ['network stall 12 s ago, healthy now', { stalledAt: NOW - 12000, stallKind: 'network-starved' }, 0],
  // a room scrub/correction seeks everyone at once: that "stall" must not kill every camera
  ['stall right after a seek', { ...NET, stalledAt: NOW - 1000, stallKind: 'seek' }, 0],
  ['startup stall (no ingest history yet)', { ...NET, stallKind: 'unknown' }, 0],
  ['stall with data in hand (decode)', { ...NET, stallKind: 'not-network' }, 0],
  [
    'seek stall but the buffer IS draining: the drain rule',
    { ...NET, stallKind: 'seek', ahead: 30, ingestRate: 0.5 },
    2
  ],
  ['stall with no kind counts as network', { stalled: true, stalledAt: NOW - 100 }, 3],
  ['a startup-kind stall after the window', { ...NET, stallKind: 'startup' }, 0],
  ['paused movie', { playing: false, ahead: 5, ingestRate: 0.2 }, 0],
  ['unknown ingest', { ahead: 5, ingestRate: null }, 0],
  ['draining, ahead 40', { ahead: 40, ingestRate: 0.8 }, 2],
  ['draining, ahead 90', { ahead: 90, ingestRate: 0.8 }, 1],
  ['draining, deep bank 400', { ahead: 400, ingestRate: 0.8 }, 0],
  ['full-and-steady (30 s @ 1.0x)', { ahead: 30, ingestRate: 1.0 }, 0],
  ['thin and barely building (10 s @ 1.2x)', { ahead: 10, ingestRate: 1.2 }, 1],
  ['thin but filling fast (10 s @ 8x, just started)', { ahead: 10, ingestRate: 8 }, 0],
  ['DirectPlay 4 s ahead @ 0.75x', { ...DP, ahead: 4, ingestRate: 0.75 }, 0],
  ['DirectPlay 40 s ahead @ 0.8x', { ...DP, ahead: 40, ingestRate: 0.8 }, 0],
  ['DirectPlay 10 s ahead @ 1.2x', { ...DP, ahead: 10, ingestRate: 1.2 }, 0],
  ['DirectPlay 1.5 s ahead and draining', { ...DP, ahead: 1.5, ingestRate: 0.6 }, 2],
  ['DirectPlay 1.5 s ahead but filling', { ...DP, ahead: 1.5, ingestRate: 1.4 }, 0],
  ['DirectPlay network stall still', { ...DP, ...NET }, 3],
  // the end of an episode: a copy (or any buffer holding the rest) reads ingest 0 with ahead = time left
  ['a copy 53 s from its end', { srcKind: 'copy', ahead: 53, ingestRate: 0 }, 0],
  ['a copy anywhere, even "stalled"', { srcKind: 'copy', ahead: 900, ingestRate: 0, ...NET }, 0],
  ['a copy with hereS 0, stalled', { srcKind: 'copy', hereS: 0, ...NET }, 0],
  ['HLS whose buffer reaches the end', { srcKind: 'mse-hls', ahead: 50, ingestRate: 0, toEnd: true }, 0],
  ['HLS short of the end still drains', { srcKind: 'mse-hls', ahead: 50, ingestRate: 0, toEnd: false }, 2],
  ['HLS keeps the drain rule (40 s @ 0.8x)', { srcKind: 'mse-hls', ahead: 40, ingestRate: 0.8 }, 2],
  ['pieces with 120 s here', { ...PIECES, hereS: 120 }, 0],
  ['pieces with 120 s here, whatever the buffer does', { ...PIECES, hereS: 120, ahead: 5, ingestRate: 0.2 }, 0],
  ['pieces with 119 s here: the drain rules', { ...PIECES, hereS: 119 }, 2],
  ['pieces with 119 s here, 90 ahead', { ...PIECES, hereS: 119, ahead: 90 }, 1],
  ['pieces with 119 s here, 200 ahead', { ...PIECES, hereS: 119, ahead: 200 }, 0],
  ['pieces, no hereS: the drain rules', PIECES, 2],
  ['a network stall on pieces, however much is here', { ...PIECES, hereS: 500, ...NET }, 3],
  ['a transient stall on pieces 8 s ago', { ...PIECES, hereS: 500, stalledAt: NOW - 8000, stallKind: 'transient' }, 3],
  ['pieces, a stall that says nothing of the link', { ...PIECES, hereS: 500, ...NET, stallKind: 'not-network' }, 0],
  // an item starting up (a new src or a load began, until it has played 8 s) is never pressure
  // (2026-10-05: the new episode's first stall read network-starved off the OLD episode's ingest)
  ['starting + network-starved stall', { starting: true, ...NET }, 0],
  ['starting + draining thin buffer', { starting: true, srcKind: 'mse-hls', ahead: 10, ingestRate: 0.5 }, 0],
  ['not starting, same stall', { starting: false, ...NET }, 3]
];
for (const [name, o, want] of healths) eq(`p: ${name} -> ${want}`, pressureFromHealth(o && H(o), NOW), want);
eq(
  'piecesSafe: the line, and only pieces',
  [
    piecesSafe(H({ srcKind: 'pieces', hereS: 120 })),
    piecesSafe(H({ srcKind: 'pieces', hereS: 119 })),
    piecesSafe(H({ srcKind: 'pieces' })),
    piecesSafe(H({ srcKind: 'mse-hls', hereS: 500 })),
    piecesSafe(null)
  ],
  [true, false, false, false, false]
);
// ---- shedOrder: camera goes first, audio keeps a floor ----
eq(
  'shed 0..3 (no pressure = the top tier: a link is still capped by what its viewer asks)',
  [0, 1, 2, 3].map(p => shedOrder(p)),
  [
    { v: 4, a: 2 },
    { v: 2, a: 2 },
    { v: 1, a: 1 },
    { v: 0, a: 0 }
  ]
);

// ---- nextTier: down at once. A long squeeze climbs back (after 10 s of room audio returns in
// ONE step, then video one rung per 10 s); a short one (< 30 s) comes straight back ----
let s = initialAdapt();
eq('adapt starts at max', s, { v: 4, a: 2, calmSince: null, downAt: null });
// a new link knows nothing of its receiver yet: it must assume the 720p ceiling, not 1080p --
// else every join/reconnect sends 'full' and raises the camera for 30 s before the first caps
eq('a new link assumes the 720p ceiling until its receiver asks', initialPeerDown(), { v: 3, a: 2 });
eq('...so a fresh link sends at most 720p', effectiveCap({ v: 4, a: 2 }, initialPeerDown(), initialAdapt()).v, 3);
s = nextTier(s, 2, 0);
eq('down at once to the p2 ceiling; the squeeze starts', s, { v: 1, a: 1, calmSince: null, downAt: 0 });
s = nextTier(s, 3, 1000);
eq('further down on p3 (same squeeze)', s, { v: 0, a: 0, calmSince: null, downAt: 0 });
s = nextTier(s, 3, 40000);
eq('still squeezed 40 s later', s, { v: 0, a: 0, calmSince: null, downAt: 0 });
s = nextTier(s, 0, 42000);
eq('room to rise starts the calm clock, no step yet', s, { v: 0, a: 0, calmSince: 42000, downAt: 0 });
s = nextTier(s, 0, 51000);
eq('9 s calm: still no step', s, { v: 0, a: 0, calmSince: 42000, downAt: 0 });
s = nextTier(s, 0, 52000);
eq('long squeeze, 10 s calm: audio straight back to full (it is cheap), video untouched', s, {
  v: 0,
  a: 2,
  calmSince: 52000,
  downAt: 0
});
s = nextTier(s, 0, 62000);
eq('then video one rung', s, { v: 1, a: 2, calmSince: 62000, downAt: 0 });
s = nextTier(s, 1, 65000);
eq('p1 ceiling (v med) above current: clock keeps running', s, { v: 1, a: 2, calmSince: 62000, downAt: 0 });
s = nextTier(s, 1, 72000);
eq('rise to the p1 ceiling only', s, { v: 2, a: 2, calmSince: 72000, downAt: 0 });
s = nextTier(s, 1, 100000);
eq('at the ceiling: clock stops', s, { v: 2, a: 2, calmSince: null, downAt: 0 });
s = nextTier(s, 2, 101000);
eq('a drop resets the clock', s, { v: 1, a: 1, calmSince: null, downAt: 0 });
// a short squeeze (one startup stall: p3 held 10 s) is back at FULL 10 s after it ends
let b2 = nextTier(initialAdapt(), 3, 0);
b2 = nextTier(b2, 3, 10000);
b2 = nextTier(b2, 0, 11000);
eq('blip: calm clock starts', b2, { v: 0, a: 0, calmSince: 11000, downAt: 0 });
b2 = nextTier(b2, 0, 21000);
eq('blip: 10 s calm -> straight back to full, squeeze over', b2, { v: 4, a: 2, calmSince: null, downAt: null });
// short squeeze that eases to p1 (not to 0): back to the p1 ceiling in one step, squeeze still on
let b3 = nextTier(initialAdapt(), 3, 0);
b3 = nextTier(b3, 1, 5000);
b3 = nextTier(b3, 1, 15000);
eq('blip to p1: straight to the p1 ceiling', b3, { v: 2, a: 2, calmSince: null, downAt: 0 });
b3 = nextTier(b3, 0, 16000);
b3 = nextTier(b3, 0, 26000);
eq('then from p1 to 0 within 30 s of the start: full', b3, { v: 4, a: 2, calmSince: null, downAt: null });
// a squeeze that clears and a NEW one later counts from the new drop
let b4 = nextTier(initialAdapt(), 2, 0);
b4 = nextTier(b4, 0, 1000);
b4 = nextTier(b4, 0, 11000);
eq('first blip over', b4.downAt, null);
b4 = nextTier(b4, 2, 500000);
eq('new squeeze starts its own clock', b4.downAt, 500000);
// full recovery from the floor at pressure 0 after a LONG squeeze: audio + 3 video rungs to 720p
// = 4 x 10 s; the 1080p rung (pure call only) is one more
let r: Adapt = { v: 0, a: 0, calmSince: null, downAt: -60000 },
  t = 0;
while ((r.v < 3 || r.a < 2) && t < 600000) {
  r = nextTier(r, 0, t);
  t += 1000;
}
eq('recovery to 720p after a long squeeze takes ~40 s, not minutes', t <= 42000, true);
while (r.v < 4 && t < 600000) {
  r = nextTier(r, 0, t);
  t += 1000;
}
eq('and to 1080p ~10 s later', t <= 52000, true);
// ---- ids / politeness ----
const ids = Array.from({ length: 50 }, () => newCallId());
eq(
  'call ids match the server regex',
  ids.every(i => /^[A-Za-z0-9-]{8,64}$/.test(i)),
  true
);
eq('call ids are unique', new Set(ids).size, 50);
eq('lower id offers', [isOfferer('c1abc', 'c2abc'), isOfferer('c2abc', 'c1abc')], [true, false]);
eq('polite = lower id', [isPolite('c1abc', 'c2abc'), isPolite('c2abc', 'c1abc')], [true, false]);

// ---- sigRoute: the data channel only while the pair is CONNECTED ----
const routes: [dc: RTCDataChannelState, ice: RTCPeerConnectionState, want: string][] = [
  ['open', 'connected', 'ctl'],
  ['open', 'disconnected', 'ws'], // the channel can report open on a dead path
  ['open', 'failed', 'ws'],
  ['connecting', 'new', 'ws']
];
for (const [dc, ice, want] of routes) eq(`route: channel ${dc}, ICE ${ice} -> ${want}`, sigRoute(dc, ice), want);
eq('route: channel undefined, ICE connected -> ws', Reflect.apply(sigRoute, undefined, [undefined, 'connected']), 'ws');

// ---- parseCaps / capsIdx ----
const DEF = { up: { v: 'full', a: 64000 }, down: { v: 'full', a: 64000 } };
eq(
  'parseCaps garbage -> defaults',
  ['', 'nope', '{"up":7}', null, '[]'].map(x => parseCaps(x)),
  [DEF, DEF, DEF, DEF, DEF]
);
eq('parseCaps valid', parseCaps('{"up":{"v":"low","a":24000},"down":{"v":"off","a":32000}}'), {
  up: { v: 'low', a: 24000 },
  down: { v: 'off', a: 32000 }
});
eq('parseCaps field-wise fallback', parseCaps('{"up":{"v":"ultra","a":24000},"down":{"v":"med"}}'), {
  up: { v: 'full', a: 24000 },
  down: { v: 'med', a: 64000 }
});
// 'High 720p' saved stays 720p (review 2026-10-10)
eq(
  'parseCaps: a saved high stays 720p',
  parseCaps(capsJson({ up: { v: 'high', a: 32000 }, down: { v: 'low', a: 64000 } })),
  { up: { v: 'high', a: 32000 }, down: { v: 'low', a: 64000 } }
);
const odd: object = { up: { v: 'ultra' }, down: null };
eq('parseCaps: a choice from Settings is validated too', parseCaps(capsJson(odd)), DEF);
eq('capsIdx', capsIdx({ up: { v: 'low', a: 24000 }, down: { v: 'med', a: 64000 } }), {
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
  const order = (l: { mimeType: string; sdpFmtpLine?: string }[] | null) =>
    there(l).map(x => x.mimeType + (x.sdpFmtpLine ? ' ' + x.sdpFmtpLine : ''));
  eq('codec: VP9 profile 0, then 2, then the rest unchanged', order(preferCodec(caps, 'video/VP9')), [
    'video/VP9 profile-id=0',
    'video/VP9 profile-id=2',
    'video/VP8',
    'video/rtx',
    'video/H264 profile-level-id=42e01f',
    'video/AV1'
  ]);
  eq(
    'codec: no profile line counts as profile 0',
    order(preferCodec([{ mimeType: 'video/VP8' }, { mimeType: 'video/vp9' }], 'video/VP9')),
    ['video/vp9', 'video/VP8']
  );
  eq(
    'codec: no VP9 here -> null (browser default)',
    [preferCodec([{ mimeType: 'video/VP8' }], 'video/VP9'), preferCodec(undefined, 'video/VP9')],
    [null, null]
  );
}

// ---- call telemetry: stats collection + deltas ----
{
  const list: Stat[] = [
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
    { id: 'L1', type: 'local-candidate', candidateType: 'relay', ...{ address: '1.2.3.4' } },
    { id: 'L2', type: 'local-candidate', candidateType: 'host', ...{ address: '100.64.0.1' } },
    { id: 'R2', type: 'remote-candidate', candidateType: 'srflx', ...{ address: '100.64.0.2' } },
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
    { id: 'CV', type: 'codec', mimeType: 'video/VP9', ...{ payloadType: 98 } },
    { id: 'oa', type: 'outbound-rtp', kind: 'audio', bytesSent: 100000 }
  ];
  const c1 = collectStats(list);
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
  const c2 = collectStats(list.filter(s => s.type !== 'transport'));
  eq('stats: fallback pair without a transport entry', [c2.rttMs, c2.cand], [900, 'relay']);
  // 30 s later: +3.75 MB in, +1.5 MB out, 50 more packets of which 10 lost
  const cur: Sample = {
    ...c1,
    inV: 1000000 + 3000000,
    inA: 200000 + 750000,
    outV: 500000 + 1200000,
    outA: 100000 + 300000,
    recv: 1040,
    lost: 20
  };
  eq('delta: kbps + loss over 30 s', statsDelta(c1, cur, 30000), {
    inKbps: 1000,
    outKbps: 400,
    inAudioKbps: 200,
    outAudioKbps: 80,
    lossPct: 20
  });
  // pair rebuilt: counters restart lower -> count from zero, never negative
  const reset: Sample = { ...c1, inV: 300000, inA: 75000, outV: 0, outA: 0, recv: 10, lost: 0 };
  eq('delta: rebuilt pair counts from zero', statsDelta(c1, reset, 30000), {
    inKbps: 100,
    outKbps: 0,
    inAudioKbps: 20,
    outAudioKbps: 0,
    lossPct: 0
  });
  eq('delta: first report without a previous sample', statsDelta(null, c1, 30000).inKbps, 320);
  eq('lip sync: no playout estimates -> no skew', [c1.avSkewMs, c1.vFrames], [null, null]);
  // voice playing sender time ...200.4, picture ...080.1: the voice is 120 ms ahead
  const synced = list.map(s =>
    s.id === 'iv'
      ? { ...s, framesDecoded: 4500, estimatedPlayoutTimestamp: 4000862466080.1 }
      : s.id === 'ia'
        ? { ...s, estimatedPlayoutTimestamp: 4000862466200.4 }
        : s
  );
  eq(
    'lip sync: skew = audio - video playout (+ = voice ahead)',
    [collectStats(synced).avSkewMs, collectStats(synced).vFrames],
    [120, 4500]
  );
  // Chrome leaves estimatedPlayoutTimestamp out for a pair it doesn't sync (no shared stream)
  const half = synced.map(s => (s.id === 'iv' ? { ...s, estimatedPlayoutTimestamp: undefined } : s));
  eq('lip sync: one side without an estimate -> no skew', collectStats(half).avSkewMs, null);
}

// ---- call photos: the camera is held at 1080p while they're on for everyone ----
{
  const on = [{ photos: true }, { photos: true }],
    one = [{ photos: true }, { photos: false }];
  eq('hold: photos on for everyone -> held', holdForPhotos(true, on, 0), true);
  eq('hold: my own setting off -> not held', holdForPhotos(false, on, 0), false);
  eq('hold: someone else off -> not held', holdForPhotos(true, one, 0), false);
  eq('hold: alone -> not held', holdForPhotos(true, [{ photos: true }], 0), false);
  eq(
    'hold: my movie under pressure -> not held (the photo raises the camera instead)',
    [1, 2, 3].map(p => holdForPhotos(true, on, p)),
    [false, false, false]
  );
  // the hold is captureTarget's "any full" input: 1080p while held, 720p CAPTURE_HOLD_MS after
  eq(
    'hold: as a capture reason',
    [
      captureTarget(holdForPhotos(true, on, 0), null, 1000).h,
      captureTarget(false, 1000, 1000 + 29000).h,
      captureTarget(false, 1000, 1000 + 31000).h
    ],
    [1080, 1080, 720]
  );
}

// ---- call photos: which frame is taken (2026-10-12: all-black photos) ----
{
  // frames every 100 ms: [sized, luma] -> the index taken
  const pickAt = (frames: [sized: boolean, luma: number | null][]) => {
    let st: Looking | null = null;
    for (const [i, [sized, luma]] of frames.entries()) {
      const r = stillPick(st, sized, luma, i * 100);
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
    2 + STILL.settleMs / 100
  );
  eq(
    'still: black for good (lens covered) -> whatever comes at STILL.maxMs',
    pickAt(Array.from({ length: 60 }, () => [true, 0])),
    STILL.maxMs / 100
  );
  eq(
    'still: never reaches the wanted size -> taken at STILL.maxMs',
    pickAt(Array.from({ length: 60 }, () => [false, 100])),
    STILL.maxMs / 100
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
  // flowStep: how long a picture has stood still, from a sample a second
  const run = (list: [t: number, cam: boolean, frames: number, pkts: number][]) =>
    there(list.reduce<Flow | null>((f, [t, cam, frames, pkts]) => flowStep(f, { cam, frames, pkts }, t), null));
  let f = run([
    [1000, true, 10, 50],
    [2000, true, 40, 100],
    [3000, true, 40, 103],
    [4000, true, 40, 103]
  ]);
  eq('flow: still since 2 s, heard at 3 s', [f.moveAt, f.heardAt, f.slowAt, f.seen], [2000, 3000, null, true]);
  f = run([
    [1000, true, 10, 50],
    [2000, true, 13, 100],
    [3000, true, 16, 150]
  ]);
  eq('flow: three frames a second is a crawl', [f.moveAt, f.slowAt], [3000, 2000]);
  eq('flow: ...until it is not', flowStep(f, { cam: true, frames: 46, pkts: 200 }, 4000).slowAt, null);
  f = run([
    [1000, true, 10, 50],
    [2000, true, 40, 100],
    [9000, true, 40, 100]
  ]);
  eq('flow: a sleeping tab saw nothing: no still picture to speak of', f.moveAt, 9000);
  f = run([
    [1000, true, 10, 50],
    [2000, true, 40, 100],
    [3000, false, 40, 150],
    [4000, false, 40, 200]
  ]);
  eq('flow: a camera off, or held back, is not still', [f.moveAt, f.seen], [4000, false]);
}
{
  type Look = [skew: number | null, moving: boolean];
  const run = (samples: Look[], st: AvWatch | null = null, t0 = 0) => {
    let s = st,
      t = t0;
    const heals: number[] = [];
    samples.forEach(([skew, moving]) => {
      s = avWatch(s, skew, moving, t);
      if (s.heal) heals.push(t);
      t += 1000;
    });
    return { s, heals };
  };
  const bad = (n: number) => Array.from({ length: n }, (): Look => [-900, true]);
  eq('av: in sync never heals', run(Array.from({ length: 100 }, () => [60, true])).heals, []);
  eq('av: AV.n bad samples in a row heal once', run(bad(AV.n)).heals, [(AV.n - 1) * 1000]);
  eq('av: one short of AV.n does not', run(bad(AV.n - 1)).heals, []);
  eq('av: a good sample restarts the count', run([...bad(AV.n - 1), [100, true], ...bad(AV.n - 1)]).heals, []);
  eq(
    'av: a still picture (camera off / frozen) restarts the count',
    run([...bad(10), [-900, false], ...bad(AV.n - 1)]).heals,
    []
  );
  eq('av: no estimate restarts the count', run([...bad(10), [null, true], ...bad(AV.n - 1)]).heals, []);
  eq('av: the threshold is strict', run(Array.from({ length: AV.n }, () => [AV.badMs, true])).heals, []);
  // still off after the rebuild: the next heal waits out AV.gapMs
  const r1 = run(bad(AV.n * 3));
  eq('av: at most one heal per AV.gapMs', r1.heals.length, 1);
  const r2 = run(bad(AV.n), r1.s, there(r1.heals[0]) + AV.gapMs);
  eq('av: a heal again once AV.gapMs has passed', r2.heals.length, 1);
}

// ---- receive resolution from the displayed size (by what each tier really delivers) ----
// [device px shown, the ceiling (none: 720p; 4: pure call's 1080p), the tier asked for]
const shown: [px: number, ceil: number | undefined, want: number][] = [
  [0, undefined, 1], // nothing shown: the smallest live tier
  [-1, undefined, 1],
  [NaN, undefined, 1],
  [181, undefined, 1], // a sidebar tile at 1x: ~180 lines
  [200, undefined, 1],
  [362, undefined, 2], // the same tile on Retina: 540
  [486, undefined, 2], // a big floating window at 1x
  [600, undefined, 2],
  [601, undefined, 3], // 720
  [972, undefined, 3],
  [5000, undefined, 3],
  // pure call lifts the ceiling to 1080p: only a picture taller than what 720p gives asks for it
  [601, 4, 3],
  [720, 4, 3],
  [721, 4, 4],
  [1080, 4, 4],
  [2000, 4, 4],
  [181, 4, 1],
  [362, 4, 2]
];
for (const [px, ceil, want] of shown)
  eq(`display tier: ${px} px, ceiling ${ceil} -> ${want}`, tierForDisplay(px, ceil), want);
eq('display tier: undefined px, ceiling undefined -> 1', Reflect.apply(tierForDisplay, undefined, [undefined]), 1);
eq('receive ceiling: 720p unless pure call or a free link', [receiveCeil(false), receiveCeil(true)], [3, 4]);
// a free link (10-31): the movie plays from a party copy (or enough pieces) and nothing is downloading
const links: [name: string, health: Partial<PlayHealth> | null, coming: boolean, want: boolean][] = [
  ['playing a copy, nothing downloading', { srcKind: 'copy' }, false, true],
  ['a paused copy counts too', { srcKind: 'copy', playing: false }, false, true],
  ['not while a copy downloads (paced, unseen by pressure)', { srcKind: 'copy' }, true, false],
  ['not on hls', { srcKind: 'mse-hls' }, false, false],
  ['not on progressive', { srcKind: 'progressive' }, false, false],
  ['not on an unknown source', {}, false, false],
  ['no health (nothing playing)', null, false, false],
  ['stale health', { srcKind: 'copy', t: NOW - 6000 }, false, false],
  ['pieces with 120 s here', { srcKind: 'pieces', hereS: 120 }, false, true],
  ['pieces with 120 s here, paused', { srcKind: 'pieces', hereS: 120, playing: false }, false, true],
  ['not on pieces with 119 s here', { srcKind: 'pieces', hereS: 119 }, false, false],
  ['not while a job downloads', { srcKind: 'pieces', hereS: 500 }, true, false],
  ['not while the roll bursts (pieces)', { srcKind: 'pieces', hereS: 500 }, true, false],
  ['not while the roll bursts (copy)', { srcKind: 'copy' }, true, false],
  ['stale pieces health', { srcKind: 'pieces', hereS: 500, t: NOW - 6000 }, false, false]
];
for (const [name, h, coming, want] of links) eq(`free link: ${name}`, linkFree(h && H(h), coming, NOW), want);
// per person: [the picture's height on screen, the ceiling, the tier]
const people: [px: number | undefined, ceil: number | undefined, want: number][] = [
  [0, undefined, 0], // not on screen (0 / missing / junk): off
  [undefined, undefined, 0],
  [-1, undefined, 0],
  [NaN, undefined, 0],
  [1, undefined, 1], // tucked away: low, instant to show again
  [110, undefined, 1], // a strip tile
  [700, undefined, 3], // a big speaker
  [Infinity, undefined, 3], // picture-in-picture
  [Infinity, 3, 3], // ...outside pure call stays 720p
  [Infinity, 4, 4], // pure call: picture-in-picture
  [1000, 4, 4], // ...a big stage tile
  [0, 4, 0] // ...off stays off
];
for (const [px, ceil, want] of people)
  eq(`per-person tier: ${px}, ceiling ${ceil} -> ${want}`, displayTier(px, ceil), want);
eq('per-person tier: null, ceiling undefined -> 0', Reflect.apply(displayTier, undefined, [null]), 0);
// ---- captureTarget: the camera goes to 1080p only while a link is sent 1080p, +30 s ----
eq('capture: nobody wants full -> 720', captureTarget(false, null, 1000), { h: 720, fullAt: null });
eq('capture: a link at full -> 1080, remembered', captureTarget(true, null, 1000), { h: 1080, fullAt: 1000 });
eq('capture: 29 s after the last full link -> still 1080', captureTarget(false, 1000, 30000), {
  h: 1080,
  fullAt: 1000
});
eq('capture: 30 s after -> back to 720', captureTarget(false, 1000, 31000), { h: 720, fullAt: 1000 });
type Has = Pick<MediaTrackSettings, 'width' | 'height'>;
type Can = Pick<MediaTrackCapabilities, 'width' | 'height'>;
const cam = (w: number, h: number): Has => ({ width: w, height: h }),
  can = (w: number, h: number): Can => ({ width: { max: w }, height: { max: h } });
// ---- captureShort: the camera said yes to 1080p and isn't there, though it could be ----
{
  const shorts: [name: string, want: number, cur: Has, caps: Can, out: boolean][] = [
    ['asked 1080p, still at 720p', 1080, cam(1280, 720), can(1920, 1080), true],
    ['a 4K camera still at 720p', 1080, cam(1280, 720), can(3840, 2160), true],
    ['at 1080p', 1080, cam(1920, 1080), can(3840, 2160), false],
    ['4:3 at 1080 lines', 1080, cam(1440, 1080), can(3840, 2160), false],
    ['a camera that has no more than 720p', 1080, cam(1280, 720), can(1280, 720), false],
    ['a phone held upright, at 1080p', 1080, cam(1080, 1920), can(3840, 2160), false],
    ['a browser that does not say what the camera can', 1080, cam(1280, 720), {}, false],
    ['720p wanted, a 480p picture', 720, cam(640, 480), can(1920, 1080), false]
  ];
  for (const [name, want, cur, caps, out] of shorts) eq('capture short: ' + name, captureShort(want, cur, caps), out);
}

// ---- photoSize: the camera's biggest picture at the stream's aspect ratio, at most 4K ----
// [name, the stream's settings, the camera's capabilities (w x h max), the photo's size]
const MAX4K = { w: 3840, h: 2160 };
const photos: [name: string, set: Has, caps: Can, want: object | null][] = [
  ['1080p webcam streaming 720p', cam(1280, 720), can(1920, 1080), { w: 1920, h: 1080 }],
  ['4K webcam', cam(1280, 720), can(4096, 2160), { w: 3840, h: 2160 }],
  ['4:3 sensor keeps the 16:9 stream shape', cam(1280, 720), can(2592, 1944), { w: 2592, h: 1458 }],
  ['already at its biggest: take the frame as is', cam(1920, 1080), can(1920, 1080), null],
  ['no capabilities (some browsers)', cam(1280, 720), {}, null],
  ['no stream settings', {}, can(1920, 1080), null],
  ['portrait phone stream keeps portrait', cam(720, 1280), can(1920, 1920), { w: 1080, h: 1920 }]
];
for (const [name, set, caps, want] of photos) eq(`photo: ${name}`, photoSize(set, caps, MAX4K), want);
// ---- photosAllOn: everyone in the call, at least two ----
eq('photos: everyone on', photosAllOn([{ photos: true }, { photos: true }]), true);
eq(
  'photos: one off / one old client (no flag) -> no',
  [photosAllOn([{ photos: true }, { photos: false }]), photosAllOn([{ photos: true }, {}])],
  [false, false]
);
eq(
  'photos: alone or empty -> no',
  [photosAllOn([{ photos: true }]), photosAllOn([]), photosAllOn(null)],
  [false, false, false]
);

// ---- rejoinPlan: a reload rejoins the same room within 2 min ----
const RJ = 5e6;
const marks: [name: string, mark: RejoinMark | null, room: string, want: object | null][] = [
  ['same room, 10 s later, camera on', { room: 'g1', cam: true, t: RJ - 10000 }, 'g1', { cam: true }],
  ['voice only stays voice only', { room: 'g1', cam: false, t: RJ - 1000 }, 'g1', { cam: false }],
  ['another room', { room: 'g1', cam: true, t: RJ - 1000 }, 'g2', null],
  ['over 2 min', { room: 'g1', cam: true, t: RJ - 121000 }, 'g1', null],
  ['mark from the future (clock change)', { room: 'g1', t: RJ + 5000 }, 'g1', null],
  ['no mark', null, 'g1', null]
];
for (const [name, mark, room, want] of marks) eq(`rejoin: ${name}`, rejoinPlan(mark, room, RJ), want);
eq('rejoin: no room', Reflect.apply(rejoinPlan, undefined, [{ room: 'g1', t: RJ }, null, RJ]), null);
eq('rejoin: malformed mark', Reflect.apply(rejoinPlan, undefined, [{ room: 'g1', t: 'x' }, 'g1', RJ]), null);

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
const DTX = withDtx(SDP);
eq(
  'dtx: added to the opus fmtp only',
  DTX.split('\r\n').filter(l => /usedtx/.test(l)),
  ['a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1']
);
eq('dtx: everything else as it was', DTX.replace(';usedtx=1', ''), SDP);
eq('dtx: twice is once', withDtx(DTX), DTX);
eq(
  'dtx: an opus line without fmtp gets one',
  withDtx('a=rtpmap:109 opus/48000/2\na=rtpmap:0 PCMU/8000'),
  'a=rtpmap:109 opus/48000/2\na=fmtp:109 usedtx=1\na=rtpmap:0 PCMU/8000'
);
eq(
  'dtx: already off stays off',
  withDtx('a=rtpmap:111 opus/48000/2\r\na=fmtp:111 usedtx=0'),
  'a=rtpmap:111 opus/48000/2\r\na=fmtp:111 usedtx=0'
);
eq('dtx: no sdp -> as is', [Reflect.apply(withDtx, undefined, [undefined]), withDtx('')], [undefined, '']);

// ---- the movie's duck: the envelope, fed a level in dB each poll ----
const D = DUCK,
  DUCK0 = { armMs: 0, holdMs: 0, depth: 0 };
const feed = (st: Duck, db: number, ms: number, dt = 25) => {
  for (let t = 0; t < ms; t += dt) st = duckStep(st, db, dt, D);
  return st;
};
const near = (x: number, want: number) => Math.abs(x - want) < 1e-9;
eq('dbOf: full scale, a tenth, the floor', [dbOf(1), Math.round(dbOf(0.1) * 1e6) / 1e6, dbOf(1e-9)], [0, -20, -127]);
eq(
  'dbOf: silence, nothing, garbage read as silent',
  [0, undefined, null, NaN, -1].map((level): unknown => Reflect.apply(dbOf, undefined, [level])),
  [-127, -127, -127, -127, -127]
);
eq('duck: silence stays at 0', feed(DUCK0, -127, 60000), DUCK0);
eq('duck: under open stays at 0', feed(DUCK0, D.openDb - 1, 60000).depth, 0);
eq('duck: a NaN level is silence', feed(DUCK0, NaN, 1000).depth, 0);
eq('duck: a 20 ms click (one poll) does not trigger', feed(duckStep(DUCK0, -15, 20, D), -127, 1000).depth, 0);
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
const late = duckStep(talk, -127, 1000, D);
eq(
  "duck: one 1000 ms step while silent spends hold and release (a throttled tab can't hold a duck)",
  [late.holdMs, near(late.depth, 1 - 400 / D.releaseMs)],
  [0, true]
);
eq('duck: the next one lets go', duckStep(late, -127, 1000, D).depth, 0);
eq("duck: one late loud poll counts as one poll, so it can't open alone", duckStep(DUCK0, -20, 1000, D).depth, 0);
eq('duck: a tab at 1 Hz is delayed, not deaf', duckStep(duckStep(DUCK0, -20, 1000, D), -20, 1000, D).depth > 0, true);
const between = (D.openDb + D.keepDb) / 2;
eq('duck: hysteresis: between keep and open does not open', feed(DUCK0, between, 5000).depth, 0);
eq('duck: hysteresis: but it keeps a duck open', feed(talk, between, 5000).depth, 1);
eq('duck: hysteresis: under keep lets go', feed(talk, D.keepDb - 1, D.holdMs + D.releaseMs).depth, 0);
eq('duck: no time passing changes nothing', duckStep(talk, -127, 0, D).depth, 1);
eq('duck: a clock stepping back changes nothing', duckStep(talk, -127, -5000, D).holdMs, talk.holdMs);

// ---- boostVerdict: a boosted voice that stalls or goes silent while voice arrives ----
{
  const B = BOOST,
    z = { stallMs: 0, quietMs: 0, db: -127 };
  // (n checks after the first, which only notes the level)
  const run = (n: number, s: BoostLook) => {
    let st = { ...z, db: s.db },
      r: BoostVerdict | null = null;
    for (let i = 0; i < n; i++) {
      r = boostVerdict(st, s, B);
      st = r.st;
    }
    return there(r);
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
  const st = boostVerdict(
    boostVerdict(
      boostVerdict({ ...z, db: -20 }, { dtMs: 1000, clockMs: 1000, db: -20, peak: 0 }, B).st,
      { dtMs: 1000, clockMs: 1000, db: -20, peak: 0 },
      B
    ).st,
    { dtMs: 1000, clockMs: 1000, db: -20, peak: 0 },
    B
  ).st;
  eq(
    'boost: one tick that plays resets the count',
    boostVerdict(st, { dtMs: 1000, clockMs: 1000, db: -20, peak: 0.2 }, B).st.quietMs,
    0
  );
  eq(
    'boost: a pause between words keeps the count (neither in nor out)',
    boostVerdict({ ...st, db: -127 }, { dtMs: 1000, clockMs: 1000, db: -127, peak: 0 }, B).st.quietMs,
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
    boostVerdict(z, { dtMs: 60000, clockMs: 0, db: -127, peak: 0 }, B),
    { st: z, fail: null }
  );
  eq(
    'boost: a throttled tick (4 s late, voice in, nothing out) adds nothing',
    boostVerdict({ stallMs: 0, quietMs: 3000, db: -20 }, { dtMs: 4000, clockMs: 4000, db: -20, peak: 0 }, B),
    { st: { stallMs: 0, quietMs: 3000, db: -20 }, fail: null }
  );
  // A voice that comes and goes on a beat (Chrome's fake microphone beeps), looked at at every moment
  // of the beat. What comes out is 30 ms behind the level. The number of checks until it fails, 0: never.
  const beat = (every: number, phase: number, dt: number, plays: boolean) => {
    const loud = (t: number) => ((t % every) + every) % every < 120,
      level = (t: number) => (loud(t) ? -20 : -127);
    let st = { ...z, db: level(phase) };
    for (let i = 1; i <= 60; i++) {
      const t = phase + i * dt;
      let peak = 0;
      for (let u = t - B.lookMs; plays && u <= t && !peak; u++) if (loud(u - 30)) peak = 0.3;
      const r = boostVerdict(st, { dtMs: dt, clockMs: dt, db: level(t), peak }, B);
      if (r.fail) return i;
      st = r.st;
    }
    return 0;
  };
  const failing: number[][] = [];
  for (const every of [400, 500, 1000, 1500, 2000, 5000])
    for (const dt of [1000, 1010, 1250])
      for (let ph = 0; ph < every; ph += 10) if (beat(every, ph, dt, true)) failing.push([every, dt, ph]);
  eq('boost: a voice that plays never fails, whatever moment of it the checks meet', failing, []);
  eq('boost: the same voice with nothing coming out is starved after 4 checks', beat(500, 10, 1000, false), 4);
}

// ---- pure-call logging: what holds each direction, and when a line is due ----
eq('send limit: nothing holds it', sendLimit(4, 4, 4), { v: 4, why: 'none' });
eq('send limit: my upload setting', sendLimit(2, 4, 4), { v: 2, why: 'my-setting' });
eq('send limit: what they ask for', sendLimit(4, 2, 4), { v: 2, why: 'they-ask' });
eq('send limit: the link sheds below both', sendLimit(2, 2, 0), { v: 0, why: 'link' });
eq(
  'ask limit: my receive setting, my screen, neither',
  [askLimit(2, 4), askLimit(4, 3), askLimit(4, 4)],
  [
    { v: 2, why: 'my-setting' },
    { v: 3, why: 'my-screen' },
    { v: 4, why: 'none' }
  ]
);
eq(
  'the 11-20 pure call, as each side would have logged it',
  [
    pureLine('alice', sendLimit(2, 4, 4), askLimit(2, 4), 720),
    pureLine('bob', sendLimit(4, 2, 4), askLimit(4, 4), 720)
  ],
  ['with alice: send=med/my-setting ask=med/my-setting cam=720', 'with bob: send=med/they-ask ask=full/none cam=720']
);
{
  const H = PURE_LOG_HOLD_MS,
    z = { line: '', since: 0, sent: '' };
  let s: PureLog = pureDue(z, 'a', 100);
  eq('pure line: a new one waits', [s.due, s.since], [false, 100]);
  eq('pure line: not before the hold', pureDue(s, 'a', 100 + H - 1).due, false);
  s = pureDue(s, 'a', 100 + H);
  eq('pure line: due once held', [s.due, s.sent], [true, 'a']);
  eq('pure line: sent once', pureDue(s, 'a', 100 + 5 * H).due, false);
  let t = pureDue(s, 'b', 200 + H);
  t = pureDue(t, 'a', 300 + H);
  eq('pure line: a flicker back to the one sent says nothing', pureDue(t, 'a', 300 + 3 * H).due, false);
}
eq(
  'caps as text',
  capsText(parseCaps('{"up":{"v":"med","a":64000},"down":{"v":"full","a":32000}}')),
  'up=med/64k down=full/32k'
);

// ---- ICE servers for a mesh pair ----
{
  const turn = [{ urls: ['turn:t.example:3478'], username: 'u', credential: 'p' }];
  eq('ice: none from the server = no servers (tailnet)', rtcConfig(null, false), { iceServers: [] });
  eq("ice: the server's STUN/TURN", rtcConfig(turn, false), { iceServers: turn });
  eq('ice: a malformed server answer = none', Reflect.apply(rtcConfig, undefined, [{ urls: 'x' }]), { iceServers: [] });
  eq('ice: relay only (Always use the relay)', rtcConfig(turn, true), {
    iceServers: turn,
    iceTransportPolicy: 'relay'
  });
  eq('ice: relay only with no servers = not forced', rtcConfig(null, true), { iceServers: [] });
}

// ---- what another page sends, checked where it comes in (an older or a newer page may be the one sending) ----
{
  const cand = { candidate: 'candidate:1 1 udp 1 192.0.2.1 5 typ host', sdpMid: '0', sdpMLineIndex: 0 };
  eq("candidate: a browser's own passes as it is", readCandidate({ ...cand, usernameFragment: 'x' }), {
    ...cand,
    usernameFragment: 'x'
  });
  eq('candidate: null fields stay null', readCandidate({ candidate: '', sdpMid: null, sdpMLineIndex: 0 }), {
    candidate: '',
    sdpMid: null,
    sdpMLineIndex: 0
  });
  eq('candidate: a field of the wrong kind is left out', readCandidate({ ...cand, sdpMLineIndex: '0' }), {
    candidate: cand.candidate,
    sdpMid: '0'
  });
  eq(
    'candidate: without its text it is none',
    [null, 'junk', 5, [cand], dict(), { ...cand, candidate: 5 }].map(x => readCandidate(x) === undefined),
    [true, true, true, true, true, true]
  );
  eq('description: passes as it is', readDescription({ type: 'offer', sdp: 'v=0' }), { type: 'offer', sdp: 'v=0' });
  eq(
    'description: no type, or none a browser knows, is none',
    [{ sdp: 'v=0' }, { type: 'later', sdp: 'v=0' }, null, 'v=0'].map(x => readDescription(x) === undefined),
    [true, true, true, true]
  );
  eq('rtc: the two fields', readRtc({ g: 'g1', d: { type: 'offer' } }).d, { type: 'offer' });
  eq(
    'rtc: anything else has neither',
    [null, 'x', 5].map(x => [readRtc(x).g, readRtc(x).d]),
    [
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined]
    ]
  );
  const ctl = (m: unknown) => readCtl(typeof m === 'string' ? m : JSON.stringify(m));
  eq('ctl: a signal keeps what it carries', ctl({ t: 'sig', kind: 'ice', g: 'g1', data: cand }), {
    t: 'sig',
    kind: 'ice',
    g: 'g1',
    data: cand
  });
  eq('ctl: caps', ctl({ t: 'caps', down: { v: 4, a: 2 } }), { t: 'caps', down: { v: 4, a: 2 } });
  eq(
    'ctl: caps of a tier there is not are passed over',
    [
      { t: 'caps' },
      { t: 'caps', down: null },
      { t: 'caps', down: { v: 5, a: 0 } },
      { t: 'caps', down: { v: 1, a: -1 } },
      { t: 'caps', down: { v: 1.5, a: 0 } },
      { t: 'caps', down: { v: '2', a: 0 } }
    ].map(m => ctl(m)),
    [null, null, null, null, null, null]
  );
  eq(
    'ctl: pressure is held to 0..3, and is 0 for no number',
    [0, 2, 7, -2, 1.7, undefined, 'x'].map(p => {
      const m = there(ctl({ t: 'pressure', p }));
      return m.t === 'pressure' ? m.p : m;
    }),
    [0, 2, 3, 0, 1, 0, 0]
  );
  eq('ctl: bye', ctl({ t: 'bye' }), { t: 'bye' });
  eq(
    'ctl: what this page does not know is passed over',
    ['{bad', '5', 'null', '{"t":"later"}', '[]'].map(m => ctl(m)),
    [null, null, null, null, null]
  );
  const note = (m: object) => readPhotoNote(JSON.stringify(m));
  eq('photo: what comes', note({ t: 'photo', rid: 'r1', w: 9, h: 8.5, size: 20 }), {
    t: 'photo',
    rid: 'r1',
    w: 9,
    h: 8,
    size: 20
  });
  const sizeless = there(note({ t: 'photo', rid: 'r1', w: 9, h: 8, size: '20' }));
  eq('photo: a size that is no number is no size', sizeless.t === 'photo' && sizeless.size, 0);
  eq('photo: the end', note({ t: 'end', rid: 'r1' }), { t: 'end', rid: 'r1' });
  eq(
    'photo: anything else is none',
    [note({ t: 'end' }), note({ t: 'x', rid: 'r1' }), readPhotoNote('{')],
    [null, null, null]
  );
}

// ---- the roster and the snapshot, on a page as bare as they need ----
{
  Object.assign(globalThis, { document: { currentScript: null }, window: dict() });
  const { S } = await import('../../web/src/call/state.ts'),
    { leave, onFrame } = await import('../../web/src/call/session.ts'),
    { snapshot } = await import('../../web/src/call/view.ts');
  const heard: PeerView[] = [];
  const peer = (id: string) => ({
    id,
    pc: { connectionState: 'connected' },
    remote: { getVideoTracks: () => [] },
    applied: { v: 1, a: 1 },
    badSince: null,
    level: 0
  });
  const member = (more?: Partial<MemberView>): MemberView => ({
    ...{ id: 'b', user: 'bob', nick: 'Bobby', cam: true, mic: false, grace: false, photos: false },
    ...more
  });
  S.inCall = S.admitted = true;
  S.id = 'me';
  Object.assign(S.peers, { b: peer('b') });
  S.listeners.push(snap => heard.push(there(snap.peers.b)));
  const say = (members: MemberView[]) =>
    onFrame({ type: 'call-state', members, pure: false, pureBy: '', purePaused: false });
  const seen = (p: PeerView | undefined) => {
    const { name, user, remoteCam, remoteMic, photos } = there(p);
    return [name, user, remoteCam, remoteMic, photos];
  };
  say([member({ photos: true })]);
  eq('roster: who they are, as it comes', seen(heard.at(-1)), ['Bobby', 'bob', true, false, true]);
  say([member({ nick: '', cam: false, mic: true })]);
  eq('roster: ...and what changes', seen(heard.at(-1)), ['bob', 'bob', false, true, false]);
  say([]);
  eq('roster: gone from it (a server just back), as they last were', seen(heard.at(-1)).slice(0, 2), ['bob', 'bob']);
  Object.assign(globalThis, {
    MediaStream: class {
      getVideoTracks = () => [];
    },
    RTCPeerConnection: class {
      connectionState = 'new';
      createDataChannel = () => ({ readyState: 'connecting' });
      addTransceiver = () => dict();
    }
  });
  say([member({ id: 'c', user: 'carol', nick: 'Carol' })]);
  eq('roster: somebody new has their name at once', seen(snapshot().peers.c), ['Carol', 'carol', true, false, false]);
  // what is on the roster and not yet on the peers is no business of a snapshot
  S.members = [member({ nick: 'Rob' })];
  const was = JSON.stringify(S.peers.b);
  snapshot();
  eq('snapshot: it only reads', JSON.stringify(S.peers.b) === was, true);
  // left between the ask and the answer
  const ok: CallOkOut = { type: 'call-ok', id: 'me', peers: ['d'] },
    said: string[] = [];
  S.peers = dict();
  S.members = [];
  S.joining = { resolve: () => void said.push('joined'), reject: e => void said.push(e.message) };
  S.admitted = false;
  leave('group');
  onFrame(ok);
  eq(
    'an answer to a join that was left: no call, and the join says so',
    [said, S.admitted, Object.keys(S.peers), S.joining],
    [['join cancelled'], false, [], null]
  );
  Object.assign(S, { inCall: true, id: 'again', joining: { resolve: () => said.push('joined again') } });
  onFrame(ok);
  eq('nor to the next one', [S.admitted, Object.keys(S.peers), said.length], [false, [], 1]);
  onFrame({ ...ok, id: 'again' });
  eq('which has an answer of its own', [S.admitted, Object.keys(S.peers), said[1]], [true, ['d'], 'joined again']);
}

if (failures) {
  console.error(`${failures} FAILED`);
  process.exit(1);
}
console.log('all call helper tests passed');
