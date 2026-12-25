// Pure-helper tests for web/src/stall-telemetry.ts. Run: node tests/web/test-telemetry-logic.ts
import { bufferAhead } from '../../web/src/shared/buffer.ts';
import { connKind } from '../../web/src/shared/connection.ts';
import { movieVideo } from '../../web/src/shared/movie-video.ts';
import {
  bufferShape,
  classifyStall,
  deltaRate,
  inStartup,
  ingestRate,
  reachesEnd,
  srcKind,
  stallPhase,
  stallWorthPosting,
  stripQuery
} from '../../web/src/telemetry/stall.ts';
import { addMark, isFrom, itemLabel, normPath, resMark, resString, traceDone } from '../../web/src/telemetry/trace.ts';
import { there } from './typed.ts';

let failures = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
function ranges(pairs: [start: number, end: number][]): TimeRanges {
  return { length: pairs.length, start: i => there(pairs[i])[0], end: i => there(pairs[i])[1] };
}

// buffered ranges written '0-10 20-40'
const R = (s: string) =>
  ranges(
    (s ? s.split(' ') : []).map(p => {
      const [start = NaN, end = NaN] = p.split('-').map(Number);
      return [start, end];
    })
  );

// bufferAhead
const aheads: [name: string, ranges: string, at: number, want: number][] = [
  ['inside range', '0-30', 10, 20],
  ['at range end', '0-30', 30, 0],
  ['no ranges', '', 10, 0],
  ['in a gap between ranges', '0-10 20-40', 15, 0],
  ['second range wins', '0-10 20-40', 25, 15],
  ['start-slack tolerance', '10.2-40', 10, 30]
];
for (const [name, rs, at, want] of aheads) eq(`ahead: ${name}`, bufferAhead(R(rs), at), want);
const unreadable: TimeRanges = {
  length: 1,
  start: () => {
    throw new Error('x');
  },
  end: () => 0
};
eq('ahead: throwing buffered -> 0', bufferAhead(unreadable, 5), 0);

// ingestRate — pos+ahead is the buffered frontier, so playback advancing alone is rate 1.0
const rates: [name: string, looks: string[], want: number | null][] = [
  ['keeping up exactly', ['0 0 20', '10000 10 20'], 1],
  ['draining (half speed)', ['0 0 20', '10000 10 15'], 0.5],
  ['banking ahead', ['0 0 5', '10000 10 25'], 3],
  ['one sample -> null', ['0 0 5'], null],
  ['empty -> null', [], null],
  ['zero wall time -> null', ['5 0 5', '5 0 5'], null]
];
for (const [name, ss, want] of rates)
  eq(
    `rate: ${name}`,
    ingestRate(
      ss.map(x => {
        const [tt = NaN, pos = NaN, ahead = NaN] = x.split(' ').map(Number);
        return { t: tt, pos, ahead };
      })
    ),
    want
  );

// classifyStall
eq('classify: dry buffer + starved link', classifyStall(0.1, 0.4), 'network-starved');
eq('classify: data in hand -> not the network', classifyStall(5, 0.4), 'not-network');
eq('classify: dry but link was keeping up', classifyStall(0.1, 1.1), 'transient');
eq('classify: no rate context', classifyStall(0.1, null), 'unknown');
eq('classify: boundary ahead=2 is not-network', classifyStall(2, 0.1), 'not-network');

// stripQuery — stream URLs carry api_key; the query must never leave the page
eq('strip: removes query', stripQuery('http://x/v/stream.mp4?api_key=SECRET'), 'http://x/v/stream.mp4');
eq('strip: no query unchanged', stripQuery('blob:http://x/abc'), 'blob:http://x/abc');
eq('strip: null -> empty', stripQuery(null), '');
eq('strip: caps length', stripQuery('a'.repeat(300)).length, 200);

// deltaRate — frontier gain between two emitted samples; measures through pauses/stalls
eq('drate: keeping up exactly', deltaRate(0, 20, 20000, 40), 1);
eq('drate: banking hard', deltaRate(0, 0, 10000, 300), 30);
eq('drate: frontier regressed (seek flush)', deltaRate(0, 100, 20000, 90), -0.5);
eq('drate: no prev sample -> null', Reflect.apply(deltaRate, undefined, [null, null, 10000, 5]), null);
eq('drate: zero wall time -> null', deltaRate(5000, 1, 5000, 2), null);

// srcKind
eq('kind: blob is MSE/hls.js', srcKind('blob:http://x/abc'), 'mse-hls');
eq('kind: plain url is progressive', srcKind('http://x/v/stream.mp4'), 'progressive');
eq('kind: empty is none', srcKind(''), 'none');
eq(
  'kind: a blob local-copy.js owns is a copy',
  srcKind('blob:http://x/abc', function (s) {
    return s === 'blob:http://x/abc';
  }),
  'copy'
);
eq(
  'kind: a blob it does not own stays MSE',
  srcKind('blob:http://x/def', function (s) {
    return s === 'blob:http://x/abc';
  }),
  'mse-hls'
);
eq(
  'kind: the copy check only asks about blobs',
  srcKind('http://x/v/stream.mp4', function () {
    return true;
  }),
  'progressive'
);

// stallWorthPosting: blips nobody saw stay home
eq('stall: an item change (0 ms) is not posted', stallWorthPosting(0), false);
eq('stall: the last frames of an episode (253 ms) are not', stallWorthPosting(253), false);
eq('stall: a stall someone saw (462 ms) is', stallWorthPosting(462), true);

// reachesEnd: the buffer already holds the rest of the item
eq('end: a copy 53 s from the end, all buffered', reachesEnd(1393.6, 53.49, 1447.1), true);
eq('end: half a second short still counts', reachesEnd(1393.6, 53.1, 1447.1), true);
eq('end: 40 s buffered with 10 min left does not', reachesEnd(800, 40, 1447.1), false);
eq(
  'end: unknown duration (live / not loaded) does not',
  [reachesEnd(10, 5, NaN), reachesEnd(10, 5, Infinity), reachesEnd(0, 0, 0)],
  [false, false, false]
);

// startup trace: request paths -> id-free, query-free; marks named from the path
const ID = 'a04c1a6c35cb7f639241123b542991ab';
eq(
  'normPath: origin, query and id stripped',
  normPath(`https://jf.example/Items/${ID}/PlaybackInfo?UserId=x&api_key=SECRET`),
  '/Items/:id/PlaybackInfo'
);
eq('normPath: dashed uuid', normPath('/Sessions/0a35041b-7f09-286e-a6d0-f899d7c1c713/x'), '/Sessions/:id/x');
eq('normPath: never carries a query', normPath('/a?b=c').indexOf('?'), -1);

// isFrom: only this server's and Jellyfin's requests are listed (a GIF search has a key in its path)
const FROM = ['https://wp.example/party', 'https://JF.example:443/jellyfin/'];
const listed: [url: string, want: boolean][] = [
  ['https://wp.example/party/rooms/a/gif-search', true],
  ['https://jf.example/jellyfin/videos/x/hls1/main/0.mp4', true],
  ['https://api.klipy.com/api/v1/KEY/gifs/search?q=cat', false],
  ['https://jf.example.evil.example/x', false],
  ['https://jf.example@evil.example/x', false],
  ['https://evil.example/?https://jf.example/', false],
  ['http://jf.example/x', false],
  ['https://jf.example:8096/x', false],
  ['', false]
];
for (const [url, want] of listed) eq(`isFrom ${url}`, isFrom(url, FROM), want);
eq('isFrom: Jellyfin not known yet', isFrom('https://api.klipy.com/x', ['https://wp.example', '']), false);
const marks: [path: string, want: string | null][] = [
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
];
for (const [p, want] of marks) eq(`resMark ${p}`, resMark(p), want);
eq('addMark: first occurrence wins', addMark(addMark({}, 'pbinfo_e', 900.4), 'pbinfo_e', 2000), { pbinfo_e: 900 });
eq('addMark: negative/NaN ignored', addMark(addMark({}, 'vload', -1), 'vmeta', NaN), {});
eq('traceDone: waits for playing', traceDone({ t0: 0, marks: { pbinfo_s: 1 } }, 5000), '');
eq('traceDone: done on vplay', traceDone({ t0: 0, marks: { vplay: 900 } }, 5000), 'done');
eq('traceDone: wedge posts at the cap', traceDone({ t0: 1000, marks: { tlready: 1 } }, 61001), 'timeout');
// a party room's load into a paused room: over once it could play, as nobody has pressed play
eq(
  'traceDone: held and able to play -> paused',
  traceDone({ t0: 0, held: true, marks: { vcan: 900 } }, 5000),
  'paused'
);
eq('traceDone: held, not able yet', traceDone({ t0: 0, held: true, marks: { vmeta: 900 } }, 5000), '');
eq('traceDone: held never able -> the cap', traceDone({ t0: 0, held: true, marks: { vmeta: 900 } }, 60001), 'timeout');
eq('traceDone: without held, canplay alone is not the end', traceDone({ t0: 0, marks: { vcan: 900 } }, 5000), '');
eq(
  'traceDone: without held, playing is done as before',
  traceDone({ t0: 0, marks: { vcan: 900, vplay: 950 } }, 5000),
  'done'
);
eq(
  'resString: compact',
  resString([
    { p: 'pbinfo', s: 310, d: 95 },
    { p: 'seg', s: 2040, d: 310 }
  ]),
  'pbinfo@310+95;seg@2040+310'
);
eq(
  'resString: capped under the server limit',
  resString(Array.from({ length: 200 }, () => ({ p: '/x'.repeat(25), s: 1, d: 1 }))).length <= 1800,
  true
);

// inStartup(now, loadAt, playedAt, traceAt): a new item / stream is still starting
eq('startup: new src loading, not played yet', inStartup(10000, 5000, 0, 0), true);
eq('startup: played 3 s ago (< 8 s settle)', inStartup(10000, 5000, 7000, 0), true);
eq('startup: played 8 s ago -> settled', inStartup(15000, 5000, 7000, 0), false);
eq('startup: never played but 60 s since load -> real problem, not startup', inStartup(65000, 5000, 0, 0), false);
eq('startup: nothing loaded, no trace', inStartup(10000, 0, 0, 0), false);
eq('startup: a load began (trace), old stream still the one playing', inStartup(10000, 1000, 2000, 9000), true);
eq('startup: trace, then the new item played 8 s', inStartup(30000, 12000, 20000, 9000), false);
eq('startup: trace 60 s old (wedged) -> not startup any more', inStartup(70000, 0, 0, 9000), false);
eq('startup: mid-episode, played long ago, old trace', inStartup(900000, 5000, 7000, 3000), false);

// stallPhase(sinceSeekMs, starting): what the viewer was doing when the stall began
eq('phase: just seeked', stallPhase(1200, true), 'seek');
eq('phase: item starting', stallPhase(null, true), 'startup');
eq('phase: mid-play', stallPhase(null, false), 'play');

// bufferShape(buffered, t): range count + the hole before the range bufferAhead counted
eq('shape: inside a range -> no gap', JSON.stringify(bufferShape(ranges([[0, 30]]), 12)), '{"ranges":1,"gapAhead":0}');
eq(
  'shape: parked 0.2 s before the next range',
  JSON.stringify(
    bufferShape(
      ranges([
        [0, 11.8],
        [12, 40]
      ]),
      11.8
    )
  ),
  '{"ranges":2,"gapAhead":0.2}'
);
eq(
  'shape: nothing at the playhead',
  JSON.stringify(bufferShape(ranges([[50, 60]]), 12)),
  '{"ranges":1,"gapAhead":null}'
);
eq(
  'shape: a range that cannot be read -> the count alone',
  JSON.stringify(bufferShape(unreadable, 5)),
  '{"ranges":1,"gapAhead":null}'
);
eq('shape: empty', JSON.stringify(bufferShape(ranges([]), 0)), '{"ranges":0,"gapAhead":null}');
eq(
  'shape: agrees with bufferAhead on the gap case',
  bufferAhead(
    ranges([
      [0, 11.8],
      [12, 40]
    ]),
    11.8
  ) > 2,
  true
);

// connKind: which connection the probe rode
eq('conn: a new connection', connKind({ connectStart: 3, connectEnd: 44 }), 'n');
eq('conn: reused', connKind({ connectStart: 3, connectEnd: 3 }), 'r');
eq('conn: no timing (another origin without Timing-Allow-Origin)', connKind({ connectStart: 0, connectEnd: 0 }), '');
eq('conn: no entry', connKind(undefined), '');

// itemLabel: "Series S01E02 Title" for an episode, the Name otherwise
const ep = { Name: 'Pilot', SeriesName: 'The Mentalist', ParentIndexNumber: 5, IndexNumber: 1 };
eq('item: episode', itemLabel(ep), 'The Mentalist S05E01 Pilot');
eq('item: movie', itemLabel({ Name: 'Red Listed' }), 'Red Listed');
eq('item: null', itemLabel(null), '');

// (A script still in web/ has a copy of bufferAhead, which must agree: local-copy.js's test.)
// movieVideo: our panel's videos are skipped
{
  // `where` is the overlay container the video sits in ('.wp-panel', '.wp-float') or null for the movie;
  // the mock matches it against the selector list the way Element.closest would.
  const V = (where: string | null, id: string) => ({
    id,
    closest: (sel: string) => (where && sel.split(/\s*,\s*/).indexOf(where) !== -1 ? where : null)
  });
  const P = '.wp-panel',
    F = '.wp-float';
  const cases: [videos: ReturnType<typeof V>[], id: string | null][] = [
    [[V(P, 'self'), V(null, 'movie')], 'movie'],
    [[V(null, 'movie'), V(P, 'tile')], 'movie'],
    [[V(P, 'self'), V(P, 'tile')], null],
    [[], null],
    [[V(F, 'floattile'), V(null, 'movie')], 'movie'],
    [[V(F, 'floattile'), V(P, 'self')], null]
  ];
  cases.forEach(([vs, want], i) => {
    Object.assign(globalThis, { document: { getElementsByTagName: () => vs } });
    eq(`movieVideo, case ${i}`, movieVideo()?.id ?? null, want);
  });
}

if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('all telemetry logic tests passed');
