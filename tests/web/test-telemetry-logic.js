// Pure-helper tests for stall-telemetry.js. Run: node tests/web/test-telemetry-logic.js
'use strict';
const t = require('../../web/stall-telemetry.js');
let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
function ranges(pairs) {
  return { length: pairs.length, start: i => pairs[i][0], end: i => pairs[i][1] };
}

// bufferAhead
eq('ahead: inside range', t.bufferAhead(ranges([[0, 30]]), 10), 20);
eq('ahead: at range end', t.bufferAhead(ranges([[0, 30]]), 30), 0);
eq('ahead: no ranges', t.bufferAhead(ranges([]), 10), 0);
eq(
  'ahead: in a gap between ranges',
  t.bufferAhead(
    ranges([
      [0, 10],
      [20, 40]
    ]),
    15
  ),
  0
);
eq(
  'ahead: second range wins',
  t.bufferAhead(
    ranges([
      [0, 10],
      [20, 40]
    ]),
    25
  ),
  15
);
eq('ahead: start-slack tolerance', t.bufferAhead(ranges([[10.2, 40]]), 10), 30);
eq(
  'ahead: throwing buffered -> 0',
  t.bufferAhead(
    {
      length: 1,
      start: () => {
        throw new Error('x');
      },
      end: () => 0
    },
    5
  ),
  0
);

// ingestRate — pos+ahead is the buffered frontier, so playback advancing alone is rate 1.0
eq(
  'rate: keeping up exactly',
  t.ingestRate([
    { t: 0, pos: 0, ahead: 20 },
    { t: 10000, pos: 10, ahead: 20 }
  ]),
  1
);
eq(
  'rate: draining (half speed)',
  t.ingestRate([
    { t: 0, pos: 0, ahead: 20 },
    { t: 10000, pos: 10, ahead: 15 }
  ]),
  0.5
);
eq(
  'rate: banking ahead',
  t.ingestRate([
    { t: 0, pos: 0, ahead: 5 },
    { t: 10000, pos: 10, ahead: 25 }
  ]),
  3
);
eq('rate: one sample -> null', t.ingestRate([{ t: 0, pos: 0, ahead: 5 }]), null);
eq('rate: empty -> null', t.ingestRate([]), null);
eq(
  'rate: zero wall time -> null',
  t.ingestRate([
    { t: 5, pos: 0, ahead: 5 },
    { t: 5, pos: 0, ahead: 5 }
  ]),
  null
);

// classifyStall
eq('classify: dry buffer + starved link', t.classifyStall(0.1, 0.4), 'network-starved');
eq('classify: data in hand -> not the network', t.classifyStall(5, 0.4), 'not-network');
eq('classify: dry but link was keeping up', t.classifyStall(0.1, 1.1), 'transient');
eq('classify: no rate context', t.classifyStall(0.1, null), 'unknown');
eq('classify: boundary ahead=2 is not-network', t.classifyStall(2, 0.1), 'not-network');

// stripQuery — stream URLs carry api_key; the query must never leave the page
eq('strip: removes query', t.stripQuery('http://x/v/stream.mp4?api_key=SECRET'), 'http://x/v/stream.mp4');
eq('strip: no query unchanged', t.stripQuery('blob:http://x/abc'), 'blob:http://x/abc');
eq('strip: null -> empty', t.stripQuery(null), '');
eq('strip: caps length', t.stripQuery('a'.repeat(300)).length, 200);

// deltaRate — frontier gain between two emitted samples; measures through pauses/stalls
eq('drate: keeping up exactly', t.deltaRate(0, 20, 20000, 40), 1);
eq('drate: banking hard', t.deltaRate(0, 0, 10000, 300), 30);
eq('drate: frontier regressed (seek flush)', t.deltaRate(0, 100, 20000, 90), -0.5);
eq('drate: no prev sample -> null', t.deltaRate(null, null, 10000, 5), null);
eq('drate: zero wall time -> null', t.deltaRate(5000, 1, 5000, 2), null);

// srcKind
eq('kind: blob is MSE/hls.js', t.srcKind('blob:http://x/abc'), 'mse-hls');
eq('kind: m3u8 is native hls', t.srcKind('http://x/master.m3u8'), 'hls-native');
eq('kind: plain url is progressive', t.srcKind('http://x/v/stream.mp4'), 'progressive');
eq('kind: empty is none', t.srcKind(''), 'none');
eq(
  'kind: a blob local-copy.js owns is a copy',
  t.srcKind('blob:http://x/abc', function (s) {
    return s === 'blob:http://x/abc';
  }),
  'copy'
);
eq(
  'kind: a blob it does not own stays MSE',
  t.srcKind('blob:http://x/def', function (s) {
    return s === 'blob:http://x/abc';
  }),
  'mse-hls'
);
eq(
  'kind: the copy check only asks about blobs',
  t.srcKind('http://x/v/stream.mp4', function () {
    return true;
  }),
  'progressive'
);

// ownRequest: local-copy.js's fetch() of PlaybackInfo is not the player starting an item
eq('own: the copy-ahead fetch of PlaybackInfo', t.ownRequest('pbinfo', 'fetch'), true);
eq('own: jellyfin-web asks by XHR', t.ownRequest('pbinfo', 'xmlhttprequest'), false);
eq('own: other fetches still count', t.ownRequest('seg', 'fetch'), false);

// stallWorthPosting: blips nobody saw stay home
eq('stall: an item change (0 ms) is not posted', t.stallWorthPosting(0), false);
eq('stall: the last frames of an episode (253 ms) are not', t.stallWorthPosting(253), false);
eq('stall: a stall someone saw (462 ms) is', t.stallWorthPosting(462), true);

// reachesEnd: the buffer already holds the rest of the item
eq('end: a copy 53 s from the end, all buffered', t.reachesEnd(1393.6, 53.49, 1447.1), true);
eq('end: half a second short still counts', t.reachesEnd(1393.6, 53.1, 1447.1), true);
eq('end: 40 s buffered with 10 min left does not', t.reachesEnd(800, 40, 1447.1), false);
eq(
  'end: unknown duration (live / not loaded) does not',
  [t.reachesEnd(10, 5, NaN), t.reachesEnd(10, 5, Infinity), t.reachesEnd(0, 0, 0)],
  [false, false, false]
);

// startup trace: request paths -> id-free, query-free; marks named from the path
const ID = 'a04c1a6c35cb7f639241123b542991ab';
eq(
  'normPath: origin, query and id stripped',
  t.normPath(`https://jf.example/Items/${ID}/PlaybackInfo?UserId=x&api_key=SECRET`),
  '/Items/:id/PlaybackInfo'
);
eq('normPath: dashed uuid', t.normPath('/Sessions/0a35041b-7f09-286e-a6d0-f899d7c1c713/x'), '/Sessions/:id/x');
eq('normPath: never carries a query', t.normPath('/a?b=c').indexOf('?'), -1);
[
  [`/Items/:id/PlaybackInfo`, 'pbinfo'],
  ['/SyncPlay/Ready', 'ready'],
  ['/SyncPlay/Buffering', 'buffer'],
  ['/Sessions/Playing/Stopped', 'stopped'],
  ['/Sessions/Playing/Progress', null],
  ['/Sessions/Playing', 'started'],
  ['/Videos/ActiveEncodings', 'encdel'],
  ['/videos/:id/master.m3u8', 'master'],
  ['/videos/:id/main.m3u8', 'main'],
  ['/videos/:id/hls1/main/0.mp4', 'seg'],
  ['/videos/:id/hls1/main/-1.mp4', 'seg'],
  ['/Videos/:id/stream.mp4', 'stream'],
  ['/Videos/:id/stream', 'stream'],
  ['/Items/:id/Images/Primary', null],
  ['/telemetry', null],
  ['/web/playback-video.75fef68e.chunk.js', null],
  ['/Users/:id/Items/:id', '']
].forEach(([p, want]) => eq(`resMark ${p}`, t.resMark(p), want));
eq('addMark: first occurrence wins', t.addMark(t.addMark({}, 'ready_e', 900.4), 'ready_e', 2000), { ready_e: 900 });
eq('addMark: negative/NaN ignored', t.addMark(t.addMark({}, 'a', -1), 'b', NaN), {});
eq('traceDone: solo waits for playing', t.traceDone({ t0: 0, syncplay: false, marks: { pbinfo_s: 1 } }, 5000), '');
eq('traceDone: solo done on vplay', t.traceDone({ t0: 0, syncplay: false, marks: { vplay: 900 } }, 5000), 'done');
eq(
  'traceDone: group needs ready AND play-after-unpause',
  t.traceDone({ t0: 0, syncplay: true, marks: { ready_e: 1, vplay: 2 } }, 5000),
  ''
);
eq('traceDone: group done', t.traceDone({ t0: 0, syncplay: true, marks: { ready_e: 1, vplay_u: 9 } }, 5000), 'done');
eq(
  'traceDone: wedge posts at the cap',
  t.traceDone({ t0: 1000, syncplay: true, marks: { ready_e: 1 } }, 61001),
  'timeout'
);
// a party room's load into a paused room: over once it could play, as nobody has pressed play
eq(
  'traceDone: held and able to play -> paused',
  t.traceDone({ t0: 0, syncplay: false, held: true, marks: { vcan: 900 } }, 5000),
  'paused'
);
eq(
  'traceDone: held, not able yet',
  t.traceDone({ t0: 0, syncplay: false, held: true, marks: { vmeta: 900 } }, 5000),
  ''
);
eq(
  'traceDone: held never able -> the cap',
  t.traceDone({ t0: 0, syncplay: false, held: true, marks: { vmeta: 900 } }, 60001),
  'timeout'
);
eq(
  'traceDone: without held, canplay alone is not the end',
  t.traceDone({ t0: 0, syncplay: false, marks: { vcan: 900 } }, 5000),
  ''
);
eq(
  'traceDone: without held, canplay alone is not the end of a group either',
  t.traceDone({ t0: 0, syncplay: true, marks: { ready_e: 1, vcan: 900 } }, 5000),
  ''
);
eq(
  'traceDone: without held, playing is done as before',
  t.traceDone({ t0: 0, syncplay: false, marks: { vcan: 900, vplay: 950 } }, 5000),
  'done'
);
eq(
  'resString: compact',
  t.resString([
    { p: 'pbinfo', s: 310, d: 95 },
    { p: 'seg', s: 2040, d: 310 }
  ]),
  'pbinfo@310+95;seg@2040+310'
);
eq(
  'resString: capped under the server limit',
  t.resString(Array.from({ length: 200 }, () => ({ p: '/x'.repeat(25), s: 1, d: 1 }))).length <= 1800,
  true
);

// inStartup(now, loadAt, playedAt, traceAt): a new item / stream is still starting
eq('startup: new src loading, not played yet', t.inStartup(10000, 5000, 0, 0), true);
eq('startup: played 3 s ago (< 8 s settle)', t.inStartup(10000, 5000, 7000, 0), true);
eq('startup: played 8 s ago -> settled', t.inStartup(15000, 5000, 7000, 0), false);
eq('startup: never played but 60 s since load -> real problem, not startup', t.inStartup(65000, 5000, 0, 0), false);
eq('startup: nothing loaded, no trace', t.inStartup(10000, 0, 0, 0), false);
eq('startup: SyncPlay queue changed, old stream still the one playing', t.inStartup(10000, 1000, 2000, 9000), true);
eq('startup: trace, then the new item played 8 s', t.inStartup(30000, 12000, 20000, 9000), false);
eq('startup: trace 60 s old (wedged) -> not startup any more', t.inStartup(70000, 0, 0, 9000), false);
eq('startup: mid-episode, played long ago, old trace', t.inStartup(900000, 5000, 7000, 3000), false);

// stallPhase(sinceSeekMs, starting): what the viewer was doing when the stall began
eq('phase: just seeked', t.stallPhase(1200, true), 'seek');
eq('phase: item starting', t.stallPhase(null, true), 'startup');
eq('phase: mid-play', t.stallPhase(null, false), 'play');

// bufferShape(buffered, t): range count + the hole before the range bufferAhead counted
const tr = pairs => ({ length: pairs.length, start: i => pairs[i][0], end: i => pairs[i][1] });
eq('shape: inside a range -> no gap', JSON.stringify(t.bufferShape(tr([[0, 30]]), 12)), '{"ranges":1,"gapAhead":0}');
eq(
  'shape: parked 0.2 s before the next range',
  JSON.stringify(
    t.bufferShape(
      tr([
        [0, 11.8],
        [12, 40]
      ]),
      11.8
    )
  ),
  '{"ranges":2,"gapAhead":0.2}'
);
eq('shape: nothing at the playhead', JSON.stringify(t.bufferShape(tr([[50, 60]]), 12)), '{"ranges":1,"gapAhead":null}');
eq('shape: empty', JSON.stringify(t.bufferShape(tr([]), 0)), '{"ranges":0,"gapAhead":null}');
eq(
  'shape: agrees with bufferAhead on the gap case',
  t.bufferAhead(
    tr([
      [0, 11.8],
      [12, 40]
    ]),
    11.8
  ) > 2,
  true
);

// connKind: which connection the probe rode
eq('conn: a new connection', t.connKind({ connectStart: 3, connectEnd: 44 }), 'n');
eq('conn: reused', t.connKind({ connectStart: 3, connectEnd: 3 }), 'r');
eq('conn: no timing (another origin without Timing-Allow-Origin)', t.connKind({ connectStart: 0, connectEnd: 0 }), '');
eq('conn: no entry', t.connKind(undefined), '');

if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('all telemetry logic tests passed');
