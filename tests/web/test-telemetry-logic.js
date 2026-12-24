// Pure-helper tests for web/src/stall-telemetry.ts. Run: node tests/web/test-telemetry-logic.js
'use strict';
const t = {
  ...require('../../web/src/telemetry/stall.ts'),
  ...require('../../web/src/telemetry/trace.ts'),
  ...require('../../web/src/shared/buffer.ts'),
  ...require('../../web/src/shared/connection.ts'),
  ...require('../../web/src/shared/movie-video.ts')
};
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

// buffered ranges written '0-10 20-40'
const R = s => ranges(s ? s.split(' ').map(p => p.split('-').map(Number)) : []);

// bufferAhead
[
  ['inside range', '0-30', 10, 20],
  ['at range end', '0-30', 30, 0],
  ['no ranges', '', 10, 0],
  ['in a gap between ranges', '0-10 20-40', 15, 0],
  ['second range wins', '0-10 20-40', 25, 15],
  ['start-slack tolerance', '10.2-40', 10, 30]
].forEach(([name, rs, at, want]) => eq(`ahead: ${name}`, t.bufferAhead(R(rs), at), want));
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
// [name, samples as 't pos ahead', rate]
[
  ['keeping up exactly', ['0 0 20', '10000 10 20'], 1],
  ['draining (half speed)', ['0 0 20', '10000 10 15'], 0.5],
  ['banking ahead', ['0 0 5', '10000 10 25'], 3],
  ['one sample -> null', ['0 0 5'], null],
  ['empty -> null', [], null],
  ['zero wall time -> null', ['5 0 5', '5 0 5'], null]
].forEach(([name, ss, want]) =>
  eq(
    `rate: ${name}`,
    t.ingestRate(
      ss.map(x => {
        const [tt, pos, ahead] = x.split(' ').map(Number);
        return { t: tt, pos, ahead };
      })
    ),
    want
  )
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

// isFrom: only this server's and Jellyfin's requests are listed (a GIF search has a key in its path)
const FROM = ['https://wp.example/party', 'https://JF.example:443/jellyfin/'];
[
  ['https://wp.example/party/rooms/a/gif-search', true],
  ['https://jf.example/jellyfin/videos/x/hls1/main/0.mp4', true],
  ['https://api.klipy.com/api/v1/KEY/gifs/search?q=cat', false],
  ['https://jf.example.evil.example/x', false],
  ['https://jf.example@evil.example/x', false],
  ['https://evil.example/?https://jf.example/', false],
  ['http://jf.example/x', false],
  ['https://jf.example:8096/x', false],
  ['', false]
].forEach(([url, want]) => eq(`isFrom ${url}`, t.isFrom(url, FROM), want));
eq('isFrom: Jellyfin not known yet', t.isFrom('https://api.klipy.com/x', ['https://wp.example', '']), false);
[
  [`/Items/:id/PlaybackInfo`, 'pbinfo'],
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
  ['/Users/:id/Items/:id', 'item'],
  ['/jellyfin/Users/:id/Items/:id', 'item'],
  ['/Users/:id/Items/:id/Similar', ''],
  ['/Playback/BitrateTest', 'btest']
].forEach(([p, want]) => eq(`resMark ${p}`, t.resMark(p), want));
eq('addMark: first occurrence wins', t.addMark(t.addMark({}, 'ready_e', 900.4), 'ready_e', 2000), { ready_e: 900 });
eq('addMark: negative/NaN ignored', t.addMark(t.addMark({}, 'a', -1), 'b', NaN), {});
eq('traceDone: waits for playing', t.traceDone({ t0: 0, marks: { pbinfo_s: 1 } }, 5000), '');
eq('traceDone: done on vplay', t.traceDone({ t0: 0, marks: { vplay: 900 } }, 5000), 'done');
eq('traceDone: wedge posts at the cap', t.traceDone({ t0: 1000, marks: { tlready: 1 } }, 61001), 'timeout');
// a party room's load into a paused room: over once it could play, as nobody has pressed play
eq(
  'traceDone: held and able to play -> paused',
  t.traceDone({ t0: 0, held: true, marks: { vcan: 900 } }, 5000),
  'paused'
);
eq('traceDone: held, not able yet', t.traceDone({ t0: 0, held: true, marks: { vmeta: 900 } }, 5000), '');
eq(
  'traceDone: held never able -> the cap',
  t.traceDone({ t0: 0, held: true, marks: { vmeta: 900 } }, 60001),
  'timeout'
);
eq('traceDone: without held, canplay alone is not the end', t.traceDone({ t0: 0, marks: { vcan: 900 } }, 5000), '');
eq(
  'traceDone: without held, playing is done as before',
  t.traceDone({ t0: 0, marks: { vcan: 900, vplay: 950 } }, 5000),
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
eq('startup: a load began (trace), old stream still the one playing', t.inStartup(10000, 1000, 2000, 9000), true);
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
eq(
  'shape: a range that cannot be read -> the count alone',
  JSON.stringify(t.bufferShape({ length: 1, start: () => [][0].x, end: () => 0 }, 5)),
  '{"ranges":1,"gapAhead":null}'
);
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

// itemLabel: "Series S01E02 Title" for an episode, the Name otherwise
const ep = { Name: 'Pilot', SeriesName: 'The Mentalist', ParentIndexNumber: 5, IndexNumber: 1 };
eq('item: episode', t.itemLabel(ep), 'The Mentalist S05E01 Pilot');
eq('item: movie', t.itemLabel({ Name: 'Red Listed' }), 'Red Listed');
eq('item: null', t.itemLabel(null), '');

// A script still in web/ has copies of its own, which must agree. (bufferAhead's: local-copy.js's test.)
// movieVideo: chat-overlay.js has one; both skip our panel's videos
{
  const ov = require('../../web/chat-overlay.js');
  // `where` is the overlay container the video sits in ('.wp-panel', '.wp-float') or null for the movie;
  // the mock matches it against the selector list the way Element.closest would.
  const V = (where, id) => ({ id, closest: sel => (where && sel.split(/\s*,\s*/).indexOf(where) !== -1 ? {} : null) });
  const P = '.wp-panel',
    F = '.wp-float';
  const doc = vs => ({ getElementsByTagName: () => vs });
  [
    [[V(P, 'self'), V(null, 'movie')], 'movie'],
    [[V(null, 'movie'), V(P, 'tile')], 'movie'],
    [[V(P, 'self'), V(P, 'tile')], null],
    [[], null],
    [[V(F, 'floattile'), V(null, 'movie')], 'movie'],
    [[V(F, 'floattile'), V(P, 'self')], null]
  ].forEach(([vs, want], i) =>
    eq(
      `movieVideo copies agree, case ${i}`,
      [ov.movieVideo, t.movieVideo].map(f => {
        const r = f(doc(vs));
        return r ? r.id : null;
      }),
      [want, want]
    )
  );
}

if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('all telemetry logic tests passed');
