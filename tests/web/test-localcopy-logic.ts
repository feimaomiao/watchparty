// Party copies (web/src/copies/): the pure helpers, and local-copy.js as built, each case on a
// stub page. Run: node tests/web/test-localcopy-logic.ts
import vm from 'node:vm';
import * as check from '../../web/src/copies/check.ts';
import * as cuts from '../../web/src/copies/cuts.ts';
import * as held from '../../web/src/copies/held.ts';
import * as indexFile from '../../web/src/copies/index-file.ts';
import * as plan from '../../web/src/copies/plan.ts';
import * as play from '../../web/src/copies/play.ts';
import * as profile from '../../web/src/copies/profile.ts';
import * as record from '../../web/src/copies/record.ts';
import * as sink from '../../web/src/copies/sink.ts';
import * as spare from '../../web/src/copies/spare.ts';
import * as words from '../../web/src/copies/words.ts';
import type { CopyIndex, CopyRecord, RollRecord, WholeWord } from '../../web/src/copies/index-file.ts';
import type { Job } from '../../web/src/copies/job.ts';
import type { Index, Session } from '../../web/src/copies/pieces/state.ts';
import type { PlanOptions } from '../../web/src/copies/plan.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { CodedError } from '../../web/src/shared/errors.ts';
import { fallbackProfile } from '../../web/src/shared/jellyfin.ts';
import type { ItemSource, ItemStream } from '../../web/src/shared/jellyfin.ts';
import { parseJson } from '../../web/src/shared/json.ts';
import { roomSetting } from '../../web/src/shared/room-settings.ts';
import { recordOf } from '../../web/src/shared/shape.ts';
import { ID as MOVIE, MB, indexOf, page as moviePage, script, started, until } from './copies-page.ts';
import type { CopiesWindow, PageOptions } from './copies-page.ts';
import { there } from './typed.ts';
import { nothing } from './no-react.ts';

const h = {
  ...check,
  ...cuts,
  ...held,
  ...indexFile,
  ...plan,
  ...play,
  ...profile,
  ...record,
  ...sink,
  ...spare,
  ...words
};
let failures = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
// async: an await that never settles would end the run early and quietly; that is a failure too
let reachedEnd = false;
process.on('exit', () => {
  if (reachedEnd) return;
  console.error(`ended before the last test (${failures} failure(s) so far)`);
  process.exitCode = 1;
});
const ok = (name: string, c: unknown, info?: unknown) =>
  eq(name + (info !== undefined && !c ? ' ' + JSON.stringify(info) : ''), !!c, true);

// ---- heldSummary: what a browser holds, for its `copies` row (2026-11-11) ----
{
  const ep = (id: string, n: number, extra?: Partial<CopyRecord>): CopyRecord => ({
    itemId: id,
    type: 'Episode',
    series: 'Northern Lights: Finale',
    season: 2,
    episode: n,
    name: 'Show A ' + n,
    dir: 'd' + n,
    parts: [],
    bytes: 400e6,
    complete: true,
    added: n,
    ...extra
  });
  const copies = {
    a: ep('a', 8, { watched: 1 }),
    b: ep('b', 10, { complete: false, bytes: 120.4e6 }),
    c: ep('c', 9, { stale: true }),
    m: {
      ...{ itemId: 'm', name: 'Spirited Away: the film', dir: 'Spirited Away', parts: [], bytes: 2e9 },
      ...{ complete: true, added: 1 }
    }
  };
  const rolls = {
    r: { itemId: 'r', dir: 'r', name: 'Dune; Part Two', init: 1e6, parts: { 0: 50e6, 1: 49e6 }, added: 5 }
  };
  const s = h.heldSummary(copies, rolls);
  eq(
    'heldSummary: counts',
    [s.copies, s.complete, s.partials, s.stales, s.watchedN, s.rolls, Math.round(s.bytes / 1e6)],
    [4, 2, 1, 1, 1, 1, 3020]
  );
  eq(
    'heldSummary: each copy and movie in pieces, oldest first (a ; or : in a name is a space)',
    s.held,
    'Spirited Away  the film:d:2000;Dune  Part Two:r:100;Northern Light S2E8:d:400:w;Northern Light S2E9:s:400;Northern Light S2E10:p:120'
  );
  eq(
    'heldSummary: whole entries only, then how many more',
    h.heldSummary(copies, rolls, 60).held,
    'Spirited Away  the film:d:2000;Dune  Part Two:r:100;+3'
  );
  eq('heldSummary: nothing held', h.heldSummary(dict(), undefined), {
    copies: 0,
    complete: 0,
    partials: 0,
    stales: 0,
    watchedN: 0,
    rolls: 0,
    bytes: 0,
    held: ''
  });
}

// ---- fallbackProfile: what this browser can decode ----
{
  const f = fallbackProfile({ hevc: true, mkv: false });
  ok('fallbackProfile: hevc when the browser decodes it', /hevc/.test(there(f.DirectPlayProfiles[0]).VideoCodec));
  ok(
    'fallbackProfile: no mkv direct play when the browser says no',
    !f.DirectPlayProfiles.some(d => d.Container === 'mkv')
  );
  ok(
    "fallbackProfile: no hevc when the browser can't",
    !/hevc/.test(there(fallbackProfile({}).DirectPlayProfiles[0]).VideoCodec)
  );
}
// ---- downloadProfile (on fallbackProfile's, as local-copy.js calls it): one progressive mp4 for the HLS target ----
{
  const f = fallbackProfile({ hevc: true, mkv: true });
  const before = JSON.stringify(f);
  const p = h.downloadProfile(f);
  eq(
    'downloadProfile: exactly one video target, progressive mp4 in the Streaming context, the codecs kept',
    p.TranscodingProfiles,
    [
      {
        Container: 'mp4',
        Type: 'Video',
        Context: 'Streaming',
        Protocol: 'http',
        VideoCodec: 'h264,hevc',
        AudioCodec: 'aac',
        MaxAudioChannels: '2'
      }
    ]
  );
  eq('downloadProfile never shrinks the picture for bitrate', [p.MaxStreamingBitrate, p.MaxStaticBitrate], [1e9, 1e9]);
  eq(
    'downloadProfile keeps direct play and the codec rules (no cap: no width limit)',
    [p.DirectPlayProfiles, p.CodecProfiles],
    [f.DirectPlayProfiles, f.CodecProfiles]
  );
  // Smaller: the cap and the width limit
  const cap = { bps: 5e6, width: 1920 };
  const c = h.downloadProfile(f, cap);
  eq('downloadProfile leaves the input alone (with a cap or without)', JSON.stringify(f), before);
  eq('downloadProfile with a cap: the bitrate is the cap', [c.MaxStreamingBitrate, c.MaxStaticBitrate], [5e6, 5e6]);
  eq(
    'downloadProfile with a cap: the codec rules kept, one for every codec added: at most 1920 wide',
    c.CodecProfiles,
    f.CodecProfiles.concat([
      {
        Type: 'Video',
        Conditions: [{ Condition: 'LessThanEqual', Property: 'Width', Value: '1920', IsRequired: false }]
      }
    ])
  );
  const cases: [why: string, args: Parameters<typeof h.capFor>, want: object | null][] = [
    ['original quality has no cap', ['full', 70e6, 5e6, false], null],
    ['a 4K remux gets the cap', ['small', 70e6, 5e6, false], cap],
    ['a 5.7 Mbps H.264 episode comes down as is (under 1.33x the cap)', ['small', 5.7e6, 5e6, false], null],
    ['a file just past 1.33x the cap is re-encoded', ['small', 6.7e6, 5e6, false], cap],
    ['an unknown bitrate is left to the server', ['small', 0, 5e6, false], cap],
    ['resuming a stopped original: as is (a capped plan would lose its parts)', ['small', 70e6, 5e6, true], null]
  ];
  for (const [why, args, want] of cases) eq('capFor: ' + why, h.capFor(...args), want);
}
// ---- quality levels (2026-12-11): the picture's width per level, and the stored setting ----
{
  eq(
    'levelWidth: 4K kept from 20 Mbps, 1080p from 4, 720p below',
    [40e6, 20e6, 10e6, 5e6, 4e6, 3e6, 2e6].map(h.levelWidth),
    [3840, 3840, 1920, 1920, 1920, 1280, 1280]
  );
  eq('capFor: a 2 Mbps level is 720p', h.capFor('small', 70e6, 2e6, false), { bps: 2e6, width: 1280 });
  eq(
    "qualityPref: Auto by default and for the old 'small'; 'full' and '0' the original; a level as is",
    [undefined, '', 'auto', 'small', 'full', '0', '3000000', '40000000', 'junk'].map((v): unknown =>
      Reflect.apply(h.qualityPref, undefined, [v])
    ),
    ['auto', 'auto', 'auto', 'auto', 0, 0, 3e6, 40e6, 'auto']
  );
}

// ---- planDownload ----
const ID = '85bf5a793047af6ad04258be4ff9ffb2';
const streams = (vr?: string | null, a1?: string): ItemStream[] => [
  { Index: 0, Type: 'Video', Codec: vr ? 'hevc' : 'h264', BitRate: 5000000, VideoRangeType: vr || 'SDR' },
  { Index: 1, Type: 'Audio', Codec: a1 || 'ac3', Channels: 6, BitRate: 384000, IsDefault: true },
  { Index: 2, Type: 'Audio', Codec: 'aac', Channels: 2, BitRate: 96000 },
  { Index: 3, Type: 'Subtitle', Codec: 'subrip', IsExternal: true }
];
const convertUrl = (reasons: string) =>
  `/videos/85bf5a79-3047-af6a-d042-58be4ff9ffb2/stream.mp4?&DeviceId=browser-dev&MediaSourceId=${ID}&VideoCodec=av1,hevc,h264,vp9&AudioCodec=aac,mp2,opus,flac&AudioStreamIndex=1&VideoBitrate=999616000&AudioBitrate=384000&PlaySessionId=abc&ApiKey=tok&TranscodingMaxAudioChannels=2&TranscodeReasons=${encodeURIComponent(reasons)}`;
const OPT: PlanOptions = { runTicks: 600 * 1e7, deviceId: 'browser-dev', playSessionId: 'wpcopy1' };
/** The plan, which has to be the original as it is. */
function original(ms: ItemSource) {
  const plan = h.planDownload(ID, ms, OPT);
  if (plan.how !== 'original') throw new Error('not the original: ' + plan.how);
  return plan;
}
/** The plan, which has to be a conversion. */
function conversion(ms: ItemSource, opt = OPT) {
  const plan = h.planDownload(ID, ms, opt);
  if (plan.how !== 'convert') throw new Error('not a conversion: ' + plan.how);
  return plan;
}
{
  const pl = original({
    Id: ID,
    SupportsDirectPlay: true,
    Size: 61816438,
    Container: 'mov,mp4,m4a,3gp,3g2,mj2',
    MediaStreams: [
      { Index: 0, Type: 'Video', Codec: 'h264' },
      { Index: 1, Type: 'Audio', Codec: 'aac', Channels: 2 },
      { Index: 2, Type: 'Audio', Codec: 'aac', Channels: 6, IsDefault: true }
    ]
  });
  eq(
    'plan: direct play → the original bytes from /Download',
    [pl.how, pl.url, pl.expected, pl.container],
    ['original', `/Items/${ID}/Download`, 61816438, 'mp4']
  );
  eq(
    "plan: an original whose first and default-flagged tracks differ: its sound isn't known (converted instead)",
    [pl.audio, pl.mixed],
    [null, true]
  );
  eq('plan: originals are never re-encoded', pl.reencode, false);
  const one = original({
    Id: ID,
    SupportsDirectPlay: true,
    Size: 1,
    Container: 'mkv',
    MediaStreams: [
      { Index: 0, Type: 'Video', Codec: 'h264' },
      { Index: 1, Type: 'Audio', Codec: 'opus', Channels: 2, Language: 'jpn', IsDefault: true },
      { Index: 2, Type: 'Audio', Codec: 'opus', Channels: 2, Language: 'eng' }
    ]
  });
  eq(
    'plan: an original whose first track is the flagged one plays it',
    [one.audio, one.mixed],
    [{ index: 1, codec: 'opus', channels: 2, lang: 'jpn' }, false]
  );
}
// ---- an original copy made before 2026-11-10 says the track it really plays (Show A S2: Japanese first, English flagged) ----
{
  const mixed = {
    Id: 'm1',
    MediaStreams: [
      { Index: 0, Type: 'Video' },
      {
        Index: 1,
        Type: 'Audio',
        Codec: 'opus',
        Channels: 2,
        Language: 'jpn',
        DisplayTitle: 'Stereo (Opus) - Japanese'
      },
      { Index: 2, Type: 'Audio', Codec: 'opus', Channels: 2, Language: 'eng', IsDefault: true }
    ]
  };
  const idx = (t: ItemStream | null) => (t ? t.Index : null);
  eq(
    'original sound: MKV / WebM play the first, MP4 the flagged one',
    [idx(h.originalSound(mixed, 'mkv')), idx(h.originalSound(mixed, 'webm')), idx(h.originalSound(mixed, 'mp4'))],
    [1, 1, 2]
  );
  const rec = {
    kind: 'original',
    msId: 'M1',
    container: 'mkv',
    audio: { index: 2, codec: 'opus', channels: 2, lang: 'eng' }
  };
  eq(
    'fix own sound: an old MKV record is put right',
    [h.fixOwnSound(rec, mixed), rec.audio],
    [true, { index: 1, codec: 'opus', channels: 2, lang: 'jpn' }]
  );
  eq('fix own sound: once', h.fixOwnSound(rec, mixed), false);
  const conv = { kind: 'convert', msId: 'm1', container: 'mp4', audio: { index: 2 } };
  eq(
    'fix own sound: a converted copy, another source, no source: left alone',
    [
      h.fixOwnSound(conv, mixed),
      conv.audio.index,
      h.fixOwnSound({ ...rec, msId: 'm2' }, mixed),
      h.fixOwnSound(rec, null)
    ],
    [false, 2, false, false]
  );
}
{
  const ms = {
    Id: ID,
    SupportsDirectPlay: false,
    Size: 90606732,
    RunTimeTicks: 600 * 1e7,
    MediaStreams: streams(),
    TranscodingUrl: convertUrl('AudioCodecNotSupported'),
    TranscodingSubProtocol: 'http'
  };
  const pl = conversion(ms);
  eq('plan: AC3 in mkv → convert', [pl.how, pl.reencode, pl.container, pl.expected], ['convert', false, 'mp4', null]);
  eq('plan: the converted track is the one the server picked, as AAC stereo', pl.audio, {
    index: 1,
    codec: 'aac',
    channels: 2,
    lang: ''
  });
  const q = h.query(pl.url);
  eq(
    "plan: the download is its own device and play session (a stop elsewhere can't kill it)",
    [q.DeviceId, q.PlaySessionId],
    ['browser-dev-wpcopy', 'wpcopy1']
  );
  eq("plan: those ids are kept to free the server's cached conversion afterwards", pl.dl, {
    device: 'browser-dev-wpcopy',
    session: 'wpcopy1'
  });
  ok(
    'plan: the rest of the server URL is kept',
    q.VideoCodec === 'av1,hevc,h264,vp9' && q.ApiKey === 'tok' && q.MediaSourceId === ID,
    q
  );
  eq(
    'plan: size estimate = video bitrate + AAC stereo over the runtime',
    pl.estimate,
    Math.round(((5000000 + 256000) / 8) * 600)
  );
  // the throwaway mkv (2026-10-13): no per-stream tags, so the video stream carries the file's
  // 1.2 Mbps; the estimate said 110 MB for a 74 MB copy. File bitrate minus the audio is the truth.
  const mkv = conversion({
    ...ms,
    Bitrate: 1208090,
    MediaStreams: streams().map(s => (s.Type === 'Video' ? { ...s, BitRate: 1208090 } : s))
  });
  eq(
    "plan: an mkv's whole-file bitrate on the video stream doesn't inflate the estimate",
    mkv.estimate,
    Math.round(((1208090 - 384000 - 96000 + 256000) / 8) * 600)
  );
}
{
  const dv = (r: string) =>
    conversion({
      Id: ID,
      SupportsDirectPlay: false,
      MediaStreams: streams(r),
      TranscodingUrl: convertUrl('AudioCodecNotSupported,VideoRangeTypeNotSupported')
    });
  // measured on production 2026-10-13: Sample Film! (DOVIWithHDR10) came out HEVC Main 10 PQ, -codec:v copy
  eq('plan: DV with an HDR10 base layer is copied (not a re-encode)', dv('DOVIWithHDR10').reencode, false);
  eq('plan: DV profile 7 (with EL) too', dv('DOVIWithEL').reencode, false);
  eq('plan: DV with no fallback (profile 5) is a re-encode', dv('DOVI').reencode, true);
  eq('plan: a re-encode has no size estimate', dv('DOVI').estimate, null);
  const vc = conversion({
    Id: ID,
    MediaStreams: streams(),
    TranscodingUrl: convertUrl('VideoCodecNotSupported,AudioCodecNotSupported')
  });
  eq('plan: an unplayable picture codec is a re-encode', vc.reencode, true);
  const remux = conversion({
    Id: ID,
    MediaStreams: streams(null, 'aac'),
    TranscodingUrl: convertUrl('ContainerNotSupported')
  });
  eq(
    'plan: container only → picture and sound as is',
    [remux.reencode, remux.audio?.codec, remux.audio?.channels],
    [false, 'aac', 6]
  );
}
{
  // what production answered a capped request for a high-bitrate film: the bitrate the only reason,
  // VideoBitrate = the cap less 384k for the sound; ffmpeg made the AC3 5.1 AAC stereo at 256k
  const cap = { bps: 5e6, width: 1920 };
  const capUrl =
    convertUrl('ContainerBitrateExceedsLimit').replace('VideoBitrate=999616000', 'VideoBitrate=4616000') +
    '&MaxWidth=1920';
  const sm = conversion(
    { Id: ID, Size: 73790438481, MediaStreams: streams('DOVIWithEL'), TranscodingUrl: capUrl },
    { ...OPT, cap }
  );
  eq('plan: over the cap → a re-encode at that cap', [sm.how, sm.reencode, sm.cap], ['convert', true, cap]);
  eq('plan: capped, AC3 5.1 comes out AAC stereo', sm.audio, { index: 1, codec: 'aac', channels: 2, lang: '' });
  eq(
    "plan: capped, the size is the encoder's target + AAC stereo over the runtime",
    sm.estimate,
    Math.round(((4616000 + 256000) / 8) * 600)
  );
  const sdr = conversion(
    {
      Id: ID,
      MediaStreams: streams(null, 'aac').map(s => (s.Index === 1 ? { ...s, Channels: 2 } : s)),
      TranscodingUrl: capUrl
    },
    { ...OPT, cap }
  );
  eq('plan: capped, AAC stereo is copied', [sdr.audio?.codec, sdr.audio?.channels], ['aac', 2]);
  eq(
    'plan: capped, a copied track counts at its own bitrate',
    sdr.estimate,
    Math.round(((4616000 + 384000) / 8) * 600)
  );
  const nocap = conversion(
    { Id: ID, MediaStreams: streams(), TranscodingUrl: convertUrl('AudioCodecNotSupported') },
    { ...OPT, cap }
  );
  eq(
    'plan: a cap asked for but only the sound converted → not a Smaller re-encode',
    [nocap.reencode, nocap.cap],
    [false, null]
  );
}
{
  eq(
    'plan: an HLS-only answer is refused (that is a stream, not a file)',
    h.planDownload(
      ID,
      { Id: ID, MediaStreams: streams(), TranscodingUrl: '/videos/x/master.m3u8?a=1', TranscodingSubProtocol: 'hls' },
      OPT
    ).how,
    'refuse'
  );
  eq(
    'plan: no way to play it at all → refused',
    h.planDownload(ID, { Id: ID, MediaStreams: streams() }, OPT).how,
    'refuse'
  );
  eq('plan: no media source → refused', h.planDownload(ID, null, OPT).how, 'refuse');
}

// ---- small things ----
eq(
  'setParams replaces case-insensitively and appends missing ones',
  h.setParams('/v?deviceid=a&x=1', { DeviceId: 'b c', New: '1' }),
  '/v?DeviceId=b%20c&x=1&New=1'
);
eq('setParams on a URL without a query', h.setParams('/v', { a: '1' }), '/v?a=1');
eq('normContainer', ['mov,mp4,m4a,3gp,3g2,mj2', 'mkv', 'matroska,webm', 'webm', 'avi'].map(h.normContainer), [
  'mp4',
  'mkv',
  'mkv',
  'webm',
  'avi'
]);
eq('mimeOf', ['mp4', 'mkv', 'webm'].map(h.mimeOf), ['video/mp4', 'video/x-matroska', 'video/webm']);
eq(
  'dirName: a movie',
  h.dirName({ Id: '11223344556677889900aabbccddeeff', Type: 'Movie', Name: 'Sample Film!', ProductionYear: 1984 }),
  'Sample Film! (1984) [11223344]'
);
eq(
  'dirName: an episode',
  h.dirName({
    Id: 'abcdef0123',
    Type: 'Episode',
    SeriesName: 'Show',
    ParentIndexNumber: 1,
    IndexNumber: 2,
    Name: 'Pilot'
  }),
  'Show - S01E02 - Pilot [abcdef01]'
);
eq(
  'dirName: no path characters survive',
  h.dirName({ Id: '12345678', Type: 'Movie', Name: 'A/B: C*?"<>| .' }),
  'A B C [12345678]'
);
eq('fmtBytes', [3590638339, 73641513, 1500, 165e9].map(h.fmtBytes), ['3.6 GB', '74 MB', '2 KB', '165 GB']);
eq('fmtEta', [30, 600, 7200, 0, Infinity].map(h.fmtEta), ['30 s', '10 min', '2.0 h', '', '']);
eq('recState', [null, { complete: true }, { complete: false }, { complete: true, stale: true }].map(h.recState), [
  'none',
  'done',
  'partial',
  'stale'
]);
eq('partName', [0, 13].map(h.partName), ['part-000.bin', 'part-013.bin']);

// ---- the server's one conversion slot ----
ok(
  'slotText: who, what, how long',
  /^alice is converting Dune right now \(for 7 min\)\. /.test(
    h.slotText({ busy: true, user: 'alice', name: 'Dune', secs: 400 })
  )
);
ok(
  'slotText: just started',
  /^bob is converting Heat right now\. /.test(h.slotText({ busy: true, user: 'bob', name: 'Heat', secs: 20 }))
);
eq(
  'slotSrc: the token goes, the rest stays',
  h.slotSrc('/videos/x/stream.mp4?DeviceId=d&api_key=SECRET&Tag=t'),
  '/videos/x/stream.mp4?DeviceId=d&Tag=t'
);
eq('slotSrc: last or only', [h.slotSrc('/v?a=1&ApiKey=S'), h.slotSrc('/v?api_key=S')], ['/v?a=1', '/v']);

// ---- copyMeta / groupCopies: what a copy is, and the copies list ----
{
  const ep = (
    ...[id, series, s, e, title, bytes]: [
      id: string,
      series: string,
      s: number,
      e: number,
      title: string,
      bytes: number
    ]
  ): CopyRecord => ({
    itemId: id,
    name: series + ' — ' + title,
    type: 'Episode',
    seriesId: 'sid-' + series,
    series,
    season: s,
    episode: e,
    title,
    bytes,
    parts: [bytes],
    dir: series + ' - S0' + s + 'E0' + e + ' - ' + title + ' [' + id.slice(0, 8) + ']'
  });
  const mv = (id: string, name: string, bytes: number): CopyRecord => ({
    ...{ itemId: id, name, type: 'Movie', bytes, parts: [bytes], dir: name + ' [' + id.slice(0, 8) + ']' }
  });
  const home: CopyRecord = { ...mv('abcdef12', 'Home', 1), type: 'Video', dir: 'A - S01E01 - B [abcdef12]' };
  eq('copyMeta: an episode record', h.copyMeta(ep('c1', 'X', 1, 2, 'Two', 1)), {
    kind: 'episode',
    seriesId: 'sid-X',
    series: 'X',
    season: 1,
    episode: 2,
    title: 'Two'
  });
  eq('copyMeta: a non-episode type is a movie (never swept as an episode)', h.copyMeta(home).kind, 'movie');
  const g = h.groupCopies([
    ep('c3', 'Show: The Return', 2, 1, 'Again', 30),
    mv('m1', 'Zodiac', 100),
    ep('c2', 'Show: The Return', 1, 3, 'Three', 20),
    ep('c1', 'Show: The Return', 1, 1, 'Pilot', 5),
    mv('b2', 'Heat', 9),
    ep('d1', 'Andor', 1, 1, 'Kassa', 7)
  ]);
  eq(
    'groupCopies: movies by name',
    g.movies.map(r => r.name),
    ['Heat', 'Zodiac']
  );
  eq(
    'groupCopies: series by name',
    g.series.map(s => [s.name, s.count, s.bytes]),
    [
      ['Andor', 1, 7],
      ['Show: The Return', 3, 55]
    ]
  );
  eq(
    'groupCopies: a show named like an object method is a show',
    h.groupCopies([ep('x1', 'Constructor', 1, 1, 'Pilot', 3)]).series.map(s => [s.name, s.count]),
    [['Constructor', 1]]
  );
  eq(
    'groupCopies: seasons in order, episodes in order',
    there(g.series[1]).seasons.map(s => [s.season, s.bytes, s.rows.map(r => r.episode)]),
    [
      [1, 25, [1, 3]],
      [2, 30, [1]]
    ]
  );
}

// ---- dueForDrop: when a watched copy goes ----
{
  const now = 1e12,
    epi = { type: 'Episode', watched: now - 3e6, seen: now - 7e5 },
    mov = { type: 'Movie', watched: now - 9e7, seen: now - 9e7 };
  const o: Parameters<typeof h.dueForDrop>[2] = { clean: true, graceMs: 6e5, movieMs: 0 };
  const gone = { stale: true, staleAt: now - h.STALE_MS };
  const cases: [why: string, rec: Partial<CopyRecord>, opts: Partial<typeof o>, want: boolean][] = [
    ['an episode off screen past the grace', epi, {}, true],
    ['not within the grace', { ...epi, seen: now - 1e5 }, {}, false],
    ['episodes kept with clean off', epi, { clean: false }, false],
    ['movies kept by default (movieMs 0), however long ago', mov, {}, false],
    ['a movie past its days', mov, { movieMs: 864e5 }, true],
    ['a movie within them', mov, { movieMs: 7 * 864e5 }, false],
    ['the grace never applies to a movie', { ...mov, seen: now - 7e5 }, { movieMs: 864e5 }, false],
    ['nothing unwatched goes', { type: 'Episode' }, {}, false],
    ['a party room still on it keeps it', { itemId: 'e1', ...epi }, { roomItems: { e1: true } }, false],
    ['a room on something else does not', { itemId: 'e1', ...epi }, { roomItems: { e2: true } }, true],
    ['an outdated copy goes even with a room on it', { itemId: 'e1', ...gone }, { roomItems: { e1: true } }, true],
    ['an outdated copy goes STALE_MS after it was found out', gone, {}, true],
    ['not before', { ...gone, staleAt: gone.staleAt + 1000 }, {}, false],
    ['an outdated movie goes too, even with movies kept', { type: 'Movie', ...gone }, {}, true],
    ['outdated with no date yet (loadIndex dates it) stays', { stale: true, watched: 1 }, {}, false]
  ];
  for (const [why, rec, opts, want] of cases)
    eq('dueForDrop: ' + why, h.dueForDrop({ itemId: 'x', ...rec }, now, { ...o, ...opts }), want);
}

// ---- downloading alongside a stream: shareGate / sharePace / shareBudget ----
{
  const P = { calmMs: 60000, tailS: 3, startS: 400, stopS: 240, fallS: 45, frac: 0.5, floorBps: 5e5, maxBps: 1e7 };
  type Bank = Parameters<typeof h.shareGate>[0];
  const s = (o: Partial<Bank>): Bank => ({ ...{ ahead: 600, toEnd: 900, calmMs: 1e6, fall: 0, sharing: false }, ...o });
  // want: the mode it goes in, or '-' and why not
  const gates: [why: string, o: Partial<Bank>, want: string][] = [
    ['settling after a start, stall or seek: no, whatever the bank', { calmMs: 59000, toEnd: 0 }, '-settling'],
    ['the rest of the item is in the bank: tail (full speed), even under the floor', { ahead: 100, toEnd: 2 }, 'tail'],
    ['a deep bank mid-item: mid', {}, 'mid'],
    ['under startS: not started', { ahead: 399 }, '-thin'],
    ['started, between stopS and startS: keeps going', { ahead: 300, sharing: true }, 'mid'],
    ['started, under stopS: stops', { ahead: 239, sharing: true }, '-low'],
    ['the bank keeps falling: stops', { fall: 46, sharing: true }, '-falling'],
    ['unknown duration (Infinity to the end), no bank: no', { ahead: 0, toEnd: Infinity }, '-thin']
  ];
  for (const [why, o, want] of gates)
    eq(
      'shareGate: ' + why,
      h.shareGate(s(o), P),
      want[0] === '-' ? { go: false, why: want.slice(1) } : { go: true, mode: want }
    );
  // shareDepth: the thresholds for the bank the player holds (production: hls.js topped out ~325 s)
  const D = { ...P, minStartS: 120, startFrac: 0.8, plateauMs: 90000 };
  eq('shareDepth: still growing: startS/stopS as set', h.shareDepth(327, 89999, D, null), { startS: 400, stopS: 240 });
  eq('shareDepth: nothing seen yet: as set', h.shareDepth(0, 1e6, D, null), { startS: 400, stopS: 240 });
  const d327 = h.shareDepth(327, 90000, D, null);
  eq(
    'shareDepth: a bank flat at 327 s: start at 80% of it, stop at the same 0.6 of the start',
    [Math.round(d327.startS * 10) / 10, Math.round(d327.stopS * 10) / 10],
    [261.6, 157]
  );
  eq('shareDepth: ...which a bank at that depth opens', h.shareGate(s({ ahead: 320 }), { ...P, ...d327 }), {
    go: true,
    mode: 'mid'
  });
  eq('shareDepth: growing again after one: the judged ones stand', h.shareDepth(340, 5000, D, d327), d327);
  eq('shareDepth: ...and a new plateau sets new ones', h.shareDepth(340, 90000, D, d327).startS, 272);
  eq('shareDepth: a 600 s bank: never above startS/stopS', h.shareDepth(600, 1e6, D, null), {
    startS: 400,
    stopS: 240
  });
  eq('shareDepth: a shallow bank (100 s): the floor, which it never reaches', h.shareDepth(100, 1e6, D, null), {
    startS: 120,
    stopS: 72
  });
  eq(
    'shareDepth: a test-sized startS (e2e prefs) stays as small',
    h.shareDepth(300, 1e6, { ...D, startS: 20, stopS: 10 }, null),
    { startS: 20, stopS: 10 }
  );
  eq('sharePace: half the pipe less the stream', h.sharePace(3e6, 0.72e6, P), 0.78e6);
  eq('sharePace: a thin pipe: the floor', h.sharePace(1.2e6, 1e6, P), 5e5);
  eq('sharePace: a fat pipe: the cap', h.sharePace(100e6, 1e6, P), 1e7);
  eq(
    'sharePace: unknown pipe or content rate: the floor',
    [h.sharePace(null, 1e6, P), h.sharePace(3e6, null, P)],
    [5e5, 5e5]
  );
  // a viewer's numbers: 24-min episodes (1452 s), a 600 s bank, a 500 MB copy; mid starts with ~1300 s left
  const o = (tail: number, mid: number) => ({ capS: 600, startS: 400, calmS: 60, tailBps: tail, midBps: mid });
  const mb = (x: number | null) => (x === null ? null : Math.round(x / 1e6));
  // at 3 Mbps (mid at the 0.5 Mbps floor): this item's tail 225 MB + mid 40 MB = 265 MB before E(n+1);
  // + 225 + 50 = 540 MB before E(n+2): E(n+1) won't make it, E(n+2) will
  eq(
    'shareBudget: 3 Mbps: ~265 MB before the next episode, ~540 MB before the one after',
    h.shareBudget(1300, [1452, 1452], o(3e6, 5e5)).map(mb),
    [265, 540]
  );
  // at 20 Mbps (mid paced to 10 Mbps less the stream: 9 Mbps): plenty before the next one
  eq('shareBudget: 20 Mbps: the next episode fits', h.shareBudget(1300, [1452], o(20e6, 9e6)).map(mb), [2220]);
  eq(
    'shareBudget: a bank that never reaches the mid start (30 s, unpatched): the tail only',
    h.shareBudget(1300, [1452], { capS: 30, startS: 400, calmS: 60, tailBps: 3e6, midBps: 5e5 }).map(mb),
    [11]
  );
  eq(
    'shareBudget: under the tail already (100 s left): just that',
    h.shareBudget(100, [1452], o(3e6, 5e5)).map(mb),
    [38]
  );
  eq('shareBudget: no speed known yet: try them all', h.shareBudget(1300, [1452, 1452], o(0, 5e5)), [null, null]);
}

// ---- readIndexFile: people's downloads hang on what other versions of the page wrote ----
{
  // (as a file has it: written by that version's code, its fields in its order)
  const first = {
    // 2026-10-13, the first version: no rolls yet, and a record has no level, dl, ver, type or title
    v: 1,
    copies: {
      a1: {
        itemId: 'a1',
        msId: 'm1',
        name: 'Show A S1E1 – One',
        kind: 'original',
        cap: 0,
        container: 'mkv',
        audio: null,
        expected: 1234,
        estimate: 1234,
        bytes: 1234,
        parts: [1000, 234],
        complete: true,
        sourceSize: 1234,
        runTicks: 1.2e10,
        dir: 'Show A S1E1 [a1]',
        added: 1791900000000,
        done: 1791900300000
      }
    }
  };
  const now = {
    v: 1,
    copies: {
      b2: {
        itemId: 'b2',
        msId: 'm2',
        name: 'M',
        kind: 'convert',
        cap: 0,
        level: 5e6,
        container: 'mp4',
        audio: { index: 1, codec: 'aac', channels: 2, lang: '' },
        expected: null,
        estimate: 5e8,
        bytes: 3e7,
        parts: [3e7],
        complete: false,
        sourceSize: null,
        runTicks: 0,
        dir: 'M [b2]',
        added: 2,
        dl: null,
        ver: 'abc123',
        type: '',
        title: '',
        lease: 'L'
      },
      c3: {
        itemId: 'c3',
        dir: 'E [c3]',
        bytes: 8,
        parts: [4, 4],
        pre: 'p',
        dl: { device: 'd', session: 's' },
        ver: null,
        type: 'Episode',
        seriesId: null,
        series: '',
        season: 0,
        episode: 0,
        stale: true,
        staleAt: 5,
        watched: 6,
        seen: 7,
        'from a later version': { x: [null, 1] }
      }
    },
    done: { e1: 10, e2: -20 },
    rolls: {
      d4: {
        itemId: 'd4',
        name: 'N',
        ver: 'v',
        dir: 'N (in pieces) [d4]',
        parts: { 0: 100, 7: 50 },
        init: 1000,
        runTicks: 9,
        added: 1,
        cap: 0,
        level: 0,
        used: 3,
        copy: { msId: 'm4', cap: 0, container: 'mp4', audio: null, estimate: null, sourceSize: 77 },
        size: 9000,
        ix: { ok: true, done: true, ver: 'v', init: 1000, whole: true, secs: 60, size: 9000 },
        full: 4,
        nofit: 5
      }
    }
  };
  const written = JSON.stringify(now);
  eq(
    'readIndexFile: nothing in the file is lost or moved',
    JSON.stringify(h.readIndexFile(JSON.parse(written))),
    written
  );
  const old = there(h.readIndexFile(JSON.parse(JSON.stringify(first))));
  eq("...nor in the first version's", JSON.stringify(old.copies), JSON.stringify(first.copies));
  eq('...which gets what it had none of', [old.v, old.rolls, old.done], [1, dict(), dict()]);
  eq('noCopies is one it reads', h.readIndexFile(JSON.parse(JSON.stringify(h.noCopies()))), h.noCopies());
  // one that can't be read: the whole file isn't, so no save writes over the copies in it
  const broken = (part: object) =>
    h.readIndexFile({ ...now, copies: { ...now.copies, b2: { ...now.copies.b2, ...part } } });
  eq(
    "readIndexFile: a record that can't be found or added up: none",
    [{ dir: null }, { itemId: 5 }, { bytes: '8' }, { parts: { 0: 4 } }, { parts: [4, null] }].map(
      p => broken(p) === undefined
    ),
    [true, true, true, true, true]
  );
  // ...nor where a field its deletion hangs on is there, but of a type no version wrote
  const odd = {
    complete: 1,
    kind: 1,
    ver: 1,
    msId: 1,
    pre: 1,
    type: 1,
    stale: 1,
    staleAt: '1',
    watched: true,
    seen: '1'
  };
  const oddRoll = { ver: 1, added: '1', used: '1' };
  const roll = (part: object) => h.readIndexFile({ ...now, rolls: { d4: { ...now.rolls.d4, ...part } } });
  const readable = (read: (part: object) => CopyIndex | undefined, fields: object, v?: () => null | undefined) =>
    Object.entries(fields).flatMap(([k, wrong]) => {
      const part = dict<unknown>();
      part[k] = v ? v() : wrong;
      return read(part) ? [k] : [];
    });
  eq('readIndexFile: a copy with an odd field a deletion goes by: none', readable(broken, odd), []);
  eq('...a movie in pieces too', readable(roll, oddRoll), []);
  eq(
    '...null, or missing: read as ever',
    [null, undefined].map(v => readable(broken, odd, () => v).length + readable(roll, oddRoll, () => v).length),
    [13, 13]
  );
  eq(
    '...an odd field nothing hangs on: left out, the rest read',
    there(there(broken({ name: 5 })).copies.b2).name,
    undefined
  );
  eq(
    'readIndexFile: not an index',
    ['null', '5', '"x"', '[]', '{}', '{"copies":[]}', '{"copies":{"a":null}}'].map(
      x => h.readIndexFile(JSON.parse(x)) === undefined
    ),
    [true, true, true, true, true, true, true]
  );
}

// ---- mergeIndex: two tabs, one index file ----
{
  const J = (x: object) => JSON.stringify(x),
    rec = (id: string, extra?: Partial<CopyRecord>): CopyRecord => ({
      itemId: id,
      dir: id,
      parts: [],
      bytes: 1,
      ...extra
    });
  const a = rec('a'),
    b = rec('b'),
    c = rec('c');
  const base = { a: J(a), b: J(b), c: J(c) };
  // this tab: changed a, deleted b, added n; the file: another tab added x, deleted c, changed b
  const mem = {
    copies: { a: { ...a, watched: 5 }, c: rec('c'), n: rec('n') },
    done: { e1: 10 }
  };
  const disk = {
    copies: { a: rec('a', { bytes: 9 }), b: rec('b', { seen: 2 }), x: rec('x') },
    done: { e1: 4, e2: 8 }
  };
  const m = h.mergeIndex(disk, mem, base);
  eq(
    "mergeIndex: this tab's change wins; its deletion stays deleted; its addition kept",
    [m.copies.a?.watched, 'b' in m.copies, !!m.copies.n],
    [5, false, true]
  );
  eq(
    "mergeIndex: another tab's addition kept, its deletion of a copy unchanged here applied",
    [!!m.copies.x, 'c' in m.copies],
    [true, false]
  );
  eq('mergeIndex: done keeps the latest of both', m.done, { e1: 10, e2: 8 });
  eq(
    'mergeIndex: what this tab changed keeps its old base (still its own next time)',
    [m.base.a, m.base.n, m.base.x],
    [J(a), undefined, J(rec('x'))]
  );
  const same = { copies: { a: rec('a') } },
    keep = h.mergeIndex({ copies: { a: rec('a') } }, same, { a: J(a) });
  ok(
    "mergeIndex: an unchanged copy the file agrees on keeps this tab's object (references to it stay good)",
    keep.copies.a === same.copies.a
  );
  const theirs = h.mergeIndex({ copies: { a: rec('a', { seen: 99 }) } }, { copies: { a: rec('a') } }, { a: J(a) });
  eq("mergeIndex: unchanged here, changed there → the file's", theirs.copies.a?.seen, 99);
  eq(
    'mergeIndex: an empty file loses nothing this tab has',
    Object.keys(h.mergeIndex(null, { copies: { n: rec('n') } }, dict()).copies),
    ['n']
  );
  // an entry is never removed, only overtaken: a tombstone cleared here
  eq(
    "mergeIndex: a tombstone cleared here (a newer -when) beats the file's older one",
    h.mergeIndex({ copies: dict(), done: { e1: 4 } }, { copies: dict(), done: { e1: -8 } }, dict()).done.e1,
    -8
  );
  eq(
    'mergeIndex: ...and a newer tombstone there beats an older clearing here',
    h.mergeIndex({ copies: dict(), done: { e1: 12 } }, { copies: dict(), done: { e1: -8 } }, dict()).done.e1,
    12
  );
  // movies in pieces (idx.rolls): the same rules, their own base keys, apart from copies
  const r1: RollRecord = { itemId: 'm1', dir: 'm1', parts: { 0: 5 } },
    r2: RollRecord = { itemId: 'm2', dir: 'm2', parts: dict() };
  const rb = { a: J(a), 'roll:m1': J(r1), 'roll:m2': J(r2) };
  const rm = h.mergeIndex(
    { copies: { a: rec('a') }, rolls: { m1: r1, m2: { ...r2, parts: { 3: 7 } } } },
    { copies: { a: rec('a') }, rolls: { m1: { ...r1, parts: { 0: 5, 1: 5 } } } },
    rb
  );
  eq(
    "mergeIndex: rolls -- this tab's part kept, its deletion of one stays deleted",
    [rm.rolls.m1?.parts, 'm2' in rm.rolls],
    [{ 0: 5, 1: 5 }, false]
  );
  eq(
    'mergeIndex: rolls never land among the copies, nor copies among them',
    [Object.keys(rm.copies), Object.keys(rm.rolls)],
    [['a'], ['m1']]
  );
  eq("mergeIndex: a roll's base stays under its own key", [rm.base['roll:m1'], 'm1' in rm.base], [J(r1), false]);
  eq(
    "mergeIndex: another tab's new roll kept",
    Object.keys(h.mergeIndex({ copies: dict(), rolls: { m9: r2 } }, { copies: dict(), rolls: dict() }, dict()).rolls),
    ['m9']
  );
  eq(
    'mergeIndex: an index from before rolls (none) is fine',
    h.mergeIndex({ copies: dict() }, { copies: dict() }, dict()).rolls,
    dict()
  );
}

// ---- audio tracks: production Show A S1E4 (2026-10-16) -- an EXTERNAL subtitle takes Index 0 ----
{
  const S1E4 = {
    MediaStreams: [
      { Index: 0, Type: 'Subtitle', Codec: 'subrip', Language: 'eng', IsExternal: true },
      { Index: 1, Type: 'Video', Codec: 'hevc' },
      {
        Index: 2,
        Type: 'Audio',
        Codec: 'aac',
        Language: 'eng',
        Channels: 6,
        IsDefault: true,
        DisplayTitle: 'English - AAC - 5.1 - Default'
      },
      { Index: 3, Type: 'Audio', Codec: 'aac', Language: 'jpn', Channels: 2, DisplayTitle: 'Japanese - AAC - Stereo' },
      { Index: 4, Type: 'Subtitle', Codec: 'PGSSUB' },
      { Index: 5, Type: 'Subtitle', Codec: 'PGSSUB' }
    ]
  };
  const tr = h.audioTracks(S1E4);
  eq(
    'audioTracks: the audio streams, past an external subtitle',
    tr.map(t => t.index + ' ' + t.lang),
    ['2 eng', '3 jpn']
  );
  eq('pickAudio: a remembered language picks its track', h.pickAudio(tr, 'jpn'), 3);
  eq('pickAudio: a language the episode lacks picks nothing (the server decides)', h.pickAudio(tr, 'fre'), null);
  eq('pickAudio: nothing remembered', h.pickAudio(tr, ''), null);
  const ext = h.audioTracks({
    MediaStreams: [
      { Index: 0, Type: 'Audio', Language: 'eng', IsExternal: true },
      { Index: 1, Type: 'Audio', Language: 'jpn' }
    ]
  });
  eq('pickAudio: never an external track', h.pickAudio(ext, 'eng'), null);
}

// ---- watchedEnough: Jellyfin's "played" line ----
eq('watchedEnough: past 90% of a 24-min episode', h.watchedEnough(1310, 1452, 0.9), true);
eq('watchedEnough: just short of it', h.watchedEnough(1300, 1452, 0.9), false);
eq('watchedEnough: no duration known yet', h.watchedEnough(50, 0, 0.9), false);
eq('watchedEnough: NaN duration (metadata not loaded)', h.watchedEnough(50, NaN, 0.9), false);

/** A folder that keeps what is written to it, and in which order files were closed or given up. */
function fakeDir() {
  const files = dict<Buffer>(),
    log: string[] = [];
  const writable = (name: string) => {
    const chunks: Blob[] = [];
    return Object.assign(new WritableStream(), {
      write(b: FileSystemWriteChunkType) {
        if (!(b instanceof Blob)) throw new Error('not a Blob');
        chunks.push(b);
        return Promise.resolve();
      },
      close: async () => {
        const bufs = await Promise.all(chunks.map(c => c.arrayBuffer()));
        files[name] = Buffer.concat(bufs.map(x => Buffer.from(x)));
        log.push('close ' + name);
      },
      abort() {
        log.push('abort ' + name);
        return Promise.resolve();
      },
      seek: unasked,
      truncate: unasked
    });
  };
  const unasked = () => Promise.reject(new Error('not asked for by a PartSink'));
  const getFileHandle = (name: string) =>
    Promise.resolve({
      ...{ kind: 'file' as const, name, getFile: unasked, isSameEntry: unasked },
      createWritable: () => Promise.resolve(writable(name))
    });
  return { files, log, getFileHandle };
}

// ---- PartSink: a byte stream into 10-byte parts in a fake directory; commits: rec.bytes at each ----
const mk = () => {
  const dir = fakeDir(),
    rec: Pick<CopyRecord, 'parts' | 'bytes'> = { parts: [], bytes: 0 },
    commits: number[] = [];
  return { dir, rec, commits, sink: new h.PartSink(dir, rec, () => commits.push(rec.bytes), 10) };
};
const a = mk(),
  src = Buffer.from(Array.from({ length: 37 }, (_, i) => i));
const stretches: [from: number, to: number][] = [
  [0, 4],
  [4, 15],
  [15, 16],
  [16, 37]
];
for (const [from, to] of stretches) await a.sink.push(new Uint8Array(src.subarray(from, to)));
eq('PartSink: in flight before the end', a.sink.bytes(), 37);
await a.sink.end();
eq('PartSink: full parts plus the tail', a.rec.parts, [10, 10, 10, 7]);
eq(
  'PartSink: every byte, in order, across part boundaries',
  Buffer.concat(
    Object.keys(a.dir.files)
      .sort()
      .map(k => there(a.dir.files[k]))
  ).equals(src),
  true
);
eq('PartSink: onCommit after each part, with the bytes recorded', a.commits, [10, 20, 30, 37]);
const b = mk();
await b.sink.push(new Uint8Array(13));
await b.sink.flush();
await b.sink.abort();
eq(
  'PartSink: an abort keeps the committed parts and discards the open one',
  [b.rec.parts, b.dir.log],
  [[10], ['close part-000.bin', 'abort part-001.bin']]
);
// a cut that can resume keeps what came down (2026-11-09): flushed and buffered bytes become a short part
const k = mk();
await k.sink.push(new Uint8Array(13));
await k.sink.flush();
await k.sink.push(new Uint8Array(2)); // buffered, not yet written
await k.sink.keep();
eq(
  'PartSink: keep commits the open part, short, so a resume starts after it',
  [k.rec.parts, k.rec.bytes, k.commits, k.dir.log],
  [[10, 5], 15, [10, 15], ['close part-000.bin', 'close part-001.bin']]
);
const e = mk();
await e.sink.keep();
eq('PartSink: keep with nothing open is nothing', [e.rec.parts, e.dir.log], [[], []]);
const x = mk();
await x.sink.push(new Uint8Array(20));
await x.sink.end();
eq('PartSink: an exact multiple leaves no empty tail part', x.rec.parts, [10, 10]);
// ---- reloadFree: a dead tab's slot booking is freed by the reloaded page, once ----
{
  const rec: Partial<CopyRecord> = { itemId: 'x', lease: 'abcdefghijklmnopqrstuvwx' },
    never: Partial<CopyRecord> = { itemId: 'y' };
  eq('reloadFree: the booking to free', h.reloadFree(rec), {
    op: 'free',
    lease: 'abcdefghijklmnopqrstuvwx',
    outcome: 'stopped',
    why: 'page reloaded'
  });
  eq('reloadFree clears it from the record', 'lease' in rec, false);
  eq('reloadFree: nothing to free a second time', h.reloadFree(rec), null);
  eq('reloadFree: a record that never booked', h.reloadFree(never), null);
  eq('reloadFree: junk booking', Reflect.apply(h.reloadFree, undefined, [{ lease: 7 }]), null);
  eq('reloadFree: no record', h.reloadFree(undefined), null);
}
// ---- the copy check's deadline counts only time the tab is in front (2026-11-08: a hidden tab
// that never played media never loads one, so every check in a background tab failed) ----
{
  const timers: { f: () => void; n: number; live: boolean }[] = [];
  const tm = {
    set: (f: () => void, n: number) => timers.push({ f, n, live: true }),
    clear: (t: number) => {
      there(timers[t - 1]).live = false;
    }
  };
  const fire = () => {
    const t = there(timers.filter(x => x.live).pop());
    t.live = false;
    t.f();
  };
  const live = () => timers.filter(x => x.live).length;
  let ls: (() => void)[] = [];
  const doc = {
    hidden: false,
    addEventListener: (_: string, f: () => void) => void ls.push(f),
    removeEventListener: (_: string, f: () => void) => void (ls = ls.filter(x => x !== f)),
    show(hidden: boolean) {
      this.hidden = hidden;
      for (const f of [...ls]) f();
    }
  };
  let late = 0,
    waits = 0;
  h.visibleDeadline(
    doc,
    30000,
    () => late++,
    () => waits++,
    tm
  );
  eq('visibleDeadline: armed for the full time', [live(), timers[0]?.n], [1, 30000]);
  fire();
  eq('visibleDeadline: runs out in front: late at once', [late, waits, ls.length], [1, 0, 0]);

  timers.length = 0;
  late = 0;
  doc.hidden = true;
  h.visibleDeadline(
    doc,
    30000,
    () => late++,
    () => waits++,
    tm
  );
  fire();
  eq('visibleDeadline: runs out hidden: waits for the tab, not late', [late, waits, live(), ls.length], [0, 1, 0, 1]);
  doc.show(true);
  eq('visibleDeadline: still hidden (another visibilitychange): still waiting', [late, live()], [0, 0]);
  doc.show(false);
  eq('visibleDeadline: shown: a fresh full deadline', [late, live(), timers.at(-1)?.n, ls.length], [0, 1, 30000, 0]);
  doc.hidden = true;
  fire();
  doc.show(false);
  eq('visibleDeadline: hidden again: onWait only the first time', [waits, live()], [1, 1]);
  fire();
  eq('visibleDeadline: runs out in front at last: late', late, 1);

  timers.length = 0;
  late = 0;
  waits = 0;
  doc.hidden = true;
  const cancel = h.visibleDeadline(
    doc,
    30000,
    () => late++,
    () => waits++,
    tm
  );
  fire();
  cancel();
  doc.show(false);
  eq('visibleDeadline: cancelled while waiting: nothing re-arms, listener gone', [late, live(), ls.length], [0, 0, 0]);
  timers.length = 0;
  doc.hidden = false;
  const cancel2 = h.visibleDeadline(doc, 30000, () => late++, undefined, tm);
  cancel2();
  eq('visibleDeadline: cancelled before it runs out', [live(), late], [0, 0]);
}
// ---- resuming: what a stopped download keeps, and where the rest comes from ----
{
  const conv = {
    kind: 'convert',
    msId: 'm1',
    ver: 'abc123',
    bytes: 64 << 20,
    parts: [32 << 20, 32 << 20],
    complete: false
  };
  const orig = { kind: 'original', msId: 'm1', bytes: 64 << 20, parts: [32 << 20, 32 << 20], complete: false };
  const direct: Partial<CopyRecord> = { kind: 'convert', bytes: 5 };
  eq('canResume: an original', h.canResume(orig), true);
  eq('canResume: a conversion from the server cache (it has a ver)', h.canResume(conv), true);
  eq('canResume: a conversion straight from Jellyfin', h.canResume(direct), false);
  eq('canResume: nothing', h.canResume(null), false);
  type Loading = NonNullable<Parameters<typeof h.standsAside>[0]>;
  const J = (o?: Partial<Loading>): Loading => ({ itemId: 'e2', auto: true, state: 'downloading', rec: orig, ...o });
  eq(
    'standsAside: an automatic one that can resume, while something else loads',
    [J(), J({ auto: false }), J({ state: 'verifying' }), J({ rec: { kind: 'convert' } }), null].map(j =>
      h.standsAside(j, 'E1')
    ),
    [true, false, false, false, false]
  );
  eq('standsAside: not the copy being loaded', h.standsAside(J(), 'E2'), false);
  eq(
    'retryWait: 3 s more each try, then give up after RETRY_TRIES',
    [1, 2, h.RETRY_TRIES, h.RETRY_TRIES + 1].map(h.retryWait),
    [3000, 6000, Math.min(3000 * h.RETRY_TRIES, 30000), -1]
  );
  const ce = (code: string) => new CodedError(code);
  eq(
    'netFailure: the network, a 5xx or a stall; not a refusal, a 4xx or a bad copy',
    [
      h.netFailure(new TypeError('Failed to fetch')),
      h.netFailure(ce('http502')),
      h.netFailure(ce('stall')),
      h.netFailure(ce('forbidden')),
      h.netFailure(ce('http404')),
      h.netFailure(ce('short')),
      h.netFailure(ce('space'))
    ],
    [true, true, true, false, false, false, false]
  );
  // why a download was cut (2026-11-10: 37 retries in one download, and nothing on what ended each)
  eq(
    'cutKind: our own stall, a 5xx, else where the attempt was when the browser gave up',
    [
      h.cutKind(ce('stall'), 'body'),
      h.cutKind(ce('http503'), 'connect'),
      h.cutKind(new TypeError('Failed to fetch'), 'connect'),
      h.cutKind(new TypeError('network error'), 'body'),
      h.cutKind(null),
      h.cutKind(new Error('x'), 'write')
    ],
    ['stall', 'http503', 'connect', 'body', 'connect', 'write']
  );
  eq(
    'cutKind: an error with a name of its own says so (a disk error counted as a drop)',
    [h.cutKind({ name: 'NotReadableError', code: 0 }, 'write'), h.cutKind({ name: 'Unknown Error!', code: 0 }, 'body')],
    ['write/NotReadableError', 'body/UnknownError']
  );
  eq(
    'cutsNote: seconds in, seconds it ran, kind, MB saved, flags',
    h.cutsNote([
      { t: 23400, ran: 19200, got: 11.26e6, kind: 'body', hidden: true, offline: false, net: false, conn: 'n' },
      { t: 50000, ran: 2100, got: 0, kind: 'connect', hidden: false, offline: true, net: true, conn: 'x' },
      { t: 61000, ran: 45000, got: 3e5, kind: 'stall', hidden: false, offline: false, net: false, conn: '' }
    ]),
    '23+19:body:11.3:hn;50+2:connect:0:oex;61+45:stall:0.3:'
  );
  eq('cutsNote: none', [h.cutsNote([]), Reflect.apply(h.cutsNote, undefined, [null])], ['', '']);
  {
    const worst: Parameters<typeof h.cutsNote>[0] = [];
    for (let i = 0; i < h.CUTS_MAX; i++)
      worst.push({
        t: 9e6,
        ran: 9e5,
        got: 9e9,
        kind: 'write/' + 'N'.repeat(20),
        hidden: true,
        offline: true,
        net: true,
        conn: 'n'
      });
    ok(
      "cutsNote: the most it keeps fits the server's field (telemetry.py, 1500)",
      h.cutsNote(worst).length <= 1500,
      h.cutsNote(worst).length
    );
  }
  const plan = { how: 'convert', msId: 'm1' };
  type Kept = Parameters<typeof h.keepPartial>;
  const again: [why: string, rec: Kept[0], pl: Kept[1], ver: Kept[2], want: boolean][] = [
    ['the same file again', conv, plan, 'abc123', true],
    ['the cache fetched it again (new ver): start over', conv, plan, 'zzz999', false],
    ['no cache this time', conv, plan, null, false],
    ['another source', conv, { how: 'convert', msId: 'm2' }, 'abc123', false],
    ['now an original', conv, { how: 'original', msId: 'm1' }, 'abc123', false],
    ['an original, as before', orig, { how: 'original', msId: 'm1' }, null, true],
    ['stale: no', { ...conv, stale: true }, plan, 'abc123', false],
    ['complete: no', { ...conv, complete: true }, plan, 'abc123', false],
    ['empty: no', { ...conv, bytes: 0 }, plan, 'abc123', false]
  ];
  for (const [why, rec, pl, ver, want] of again) eq('keepPartial: ' + why, h.keepPartial(rec, pl, ver), want);
  // a hidden tab's copy check on the server's word (2026-11-09: the queue waited behind it for the tab)
  const have = { ...conv, bytes: 5000 },
    ix: WholeWord = { ok: true, done: true, ver: 'abc123', init: 1355, whole: true, secs: 1440.2, size: 5000 };
  const fine: object = { bad: null }; // (as the server says it)
  const said = (o: object) => h.cacheVouches({ ...ix, ...fine, ...o }, have, 1440);
  eq(
    "cacheVouches: that file, whole, all here, the item's length",
    [said({}), h.cacheVouches(ix, have, 0)],
    [true, true]
  );
  eq(
    "cacheVouches: the length within the check's tolerance (5 s, or 1%)",
    [said({ secs: 1435.5 }), said({ secs: 1426 }), said({ secs: 1425 }), said({ secs: 1460 })],
    [true, true, false, false]
  );
  eq(
    "cacheVouches: still coming, cut off, unreadable, another file, other bytes: can't say",
    [
      said({ done: false }),
      said({ whole: false }),
      said({ bad: 'box size' }),
      said({ init: null }),
      said({ ver: 'zzz999' }),
      said({ size: 4999 }),
      said({ ok: false }),
      said({ secs: undefined })
    ],
    [false, false, false, false, false, false, false, false]
  );
  eq(
    'cacheVouches: an old server (no secs / whole), no answer, an original, nothing here',
    [
      h.cacheVouches({ ok: true, done: true, ver: 'abc123', init: 1355, size: 5000 }, have, 1440),
      h.cacheVouches(null, have, 1440),
      h.cacheVouches(ix, { ...orig, ver: undefined, bytes: 5000 }, 1440),
      h.cacheVouches({ ...ix, size: 0 }, { ...have, bytes: 0 }, 1440)
    ],
    [false, false, false, false]
  );
  const U = 'https://wp/copies/file?t=TICKET';
  eq('fetchFrom: a conversion resumes by query (a simple request)', h.fetchFrom(conv, U, 'abc123'), {
    url: U + '&from=' + (64 << 20) + '&ver=abc123',
    from: 64 << 20
  });
  eq('fetchFrom: another ver: from the top', h.fetchFrom(conv, U, 'zzz999'), { url: U, from: 0 });
  eq('fetchFrom: an original resumes with Range', h.fetchFrom(orig, '/Items/x/Download', null), {
    url: '/Items/x/Download',
    range: 'bytes=' + (64 << 20) + '-',
    from: 64 << 20
  });
  eq('fetchFrom: a stretch of a conversion', h.fetchFrom(conv, U, 'abc123', 500, 900), {
    url: U + '&from=500&to=900&ver=abc123',
    from: 500
  });
  eq('fetchFrom: a stretch of an original, its first', h.fetchFrom(orig, '/Items/x/Download', null, 0, 400), {
    url: '/Items/x/Download',
    range: 'bytes=0-399',
    from: 0
  });
  eq('fetchFrom: nothing yet', h.fetchFrom({ ...conv, bytes: 0 }, U, 'abc123'), { url: U, from: 0 });
}
// each booking a play session of its own (2026-11-25: one reusing a stopped one's got its dying file)
{
  const plan = {
    how: 'convert' as const,
    dl: { device: 'd-wpcopy', session: 'wpcopy1' },
    url: '/videos/x/stream.mp4?DeviceId=d-wpcopy&PlaySessionId=wpcopy1&AudioStreamIndex=1'
  };
  h.freshSession(plan);
  const s1 = plan.dl.session;
  h.freshSession(plan);
  eq(
    'freshSession: a new session each time, in the URL too',
    [
      s1 !== 'wpcopy1',
      plan.dl.session !== s1,
      plan.dl.device,
      plan.url.indexOf('PlaySessionId=' + plan.dl.session) > 0,
      /AudioStreamIndex=1/.test(plan.url),
      (plan.url.match(/PlaySessionId/g) || []).length
    ],
    [true, true, 'd-wpcopy', true, true, 1]
  );
  const orig = original({ Id: 'm1', SupportsDirectPlay: true });
  h.freshSession(orig);
  eq('freshSession: an original has none', orig.url, `/Items/${ID}/Download`);
}
// movies in pieces, each case on a page of its own (copies-page.ts): the server and Jellyfin say what they say there
{
  const movie = (o?: PageOptions) => moviePage({ kind: 'cached', type: 'Movie', ...o }),
    OTHER = 'b'.repeat(32),
    play = { play: true, pos: 0 };
  // open() twice for one movie (a fill ahead, then Play): both get the session's API
  const p = await movie();
  const got = await Promise.all([p.T.openPieces(MOVIE, { pos: 0 }), p.T.openPieces(MOVIE, play)]);
  eq(
    'openPieces: Play over a fill ahead gets the same API',
    [typeof got[1]?.loaders, typeof got[1]?.close, got[0] === got[1]],
    ['function', 'function', true]
  );
  // why open() gave the player nothing (the room's play row), each exit
  eq('rollWhy: a session given: none', p.lc.rollWhy(), '');
  eq("standAside: the player's movie stays", p.T.standAside(), false);
  const why = async (o: PageOptions, set?: (x: Awaited<ReturnType<typeof movie>>) => void) => {
    const x = await movie(o);
    set?.(x);
    x.T.pieces.why = "previous item's";
    return [(await x.lc.roll(MOVIE, { pos: 0 })) === null, x.lc.rollWhy()];
  };
  eq('rollWhy: plays as is', await why({ kind: 'original' }), [true, 'as-is']);
  eq('rollWhy: slot busy', await why({}, x => (x.slot = { ok: false, busy: { user: 'bob' } })), [true, 'slot-busy']);
  eq('rollWhy: slot down', await why({}, x => (x.slot = { status: 500 })), [true, 'slot-error']);
  eq('rollWhy: no cache', await why({ kind: 'direct' }), [true, 'no-cache']);
  eq('rollWhy: anything else', await why({}, x => (x.planned = 500)), [true, 'error']);
  eq('rollWhy: off', await why({ on: false }), [true, 'off']);
  eq('rollWhy: no index yet', await why({}, x => (x.st.idx = null)), [true, 'not-ready']);
  eq('rollWhy: streaming only', await why({}, x => (x.streamOnly = true)), [true, 'streaming-only']);
  eq('rollWhy: play off', await why({}, x => x.kept.set('wp_lc_play', 'stream')), [true, 'play-off']);
  {
    const x = await movie();
    await x.lc.roll(MOVIE, { pos: 0 });
    eq(
      'rollWhy: another movie is playing in pieces',
      [await x.lc.roll(OTHER, { pos: 0 }), x.lc.rollWhy()],
      [null, 'roll-busy']
    );
    x.T.pieces.why = 'kept';
    await x.T.openPieces(OTHER, { pos: 0 });
    eq('rollWhy: a fill ahead never writes it', x.lc.rollWhy(), 'kept');
  }
  // not at the conversion yet: the player's wait runs out
  {
    const x = await movie({ kind: 'fetching' }),
      { ix } = x;
    x.ix = { ...ix, frags: [], done: false };
    x.asks = () => (x.skew += 5000); // (between two looks at it)
    x.lc.setRoomList([]); // (nothing books it again to download it ahead)
    eq(
      'rollWhy: not converted that far',
      [await x.lc.roll(MOVIE, { pos: 0 }), x.lc.rollWhy()],
      [null, 'not-converted']
    );
    await x.tick();
    eq(
      '...the booking is kept: the conversion goes on for the download (2026-11-25: it was stopped)',
      [...x.leases],
      ['L']
    );
    x.ix = ix;
    await x.tick();
    eq('...until the server has all of it', [[...x.leases], x.takes], [[], 1]);
  }
  // a step of the player's open that went quiet (2026-11-10 review): the player isn't held, nor the session left open
  {
    const x = await movie();
    const quiet = async (id: string) => {
      x.hold = 'plan';
      const opening = x.lc.roll(id, { pos: 0 });
      await until('its deadline', () => x.later.some(([, ms]) => ms === 30000));
      for (const [f] of x.later.splice(0).filter(([, ms]) => ms === 30000)) f();
      return [await opening, x.lc.rollWhy()];
    };
    eq('openPieces: a quiet step: the movie streams', await quiet(MOVIE), [null, 'slow']);
    eq("openPieces: and the next movie isn't held off as busy", await quiet(OTHER), [null, 'slow']);
  }
  // an episode due and a movie filling ahead: it stops only once the server holds the whole conversion
  {
    const x = await movie();
    x.ix = { ...x.ix, done: false };
    const fill = there(await x.T.openPieces(MOVIE, { pos: 0 }));
    eq(
      'standAside: still converting (the slot is taken anyway, and the parts would go)',
      [x.T.standAside(), fill.done()],
      [false, false]
    );
    const done = await movie();
    const f2 = there(await done.T.openPieces(MOVIE, { pos: 0 }));
    eq(
      'standAside: converted: it stops, once',
      [f2.done(), done.T.standAside(), done.T.standAside()],
      [true, true, false]
    );
  }
  // the movies nobody opened for two weeks go half a minute after the first need of one in pieces, not before
  {
    const DAY = 86400000,
      roll = (id: string, days: number) => ({
        itemId: id,
        dir: id.slice(0, 1),
        parts: { 0: MB },
        init: 9,
        ver: 'v1',
        used: Date.now() - days * DAY
      });
    const x = await movie({
      index: indexOf([], [roll(OTHER, 15), roll('c'.repeat(32), 13)]),
      files: [
        ['b', 'p0', 'x'],
        ['c', 'p0', 'x']
      ]
    });
    const sweeps = () => x.later.filter(([, ms]) => ms === 30000).length;
    x.lc.setRoomList([]);
    await x.quiet();
    eq('sweep: none on a page that needs no movie in pieces', sweeps(), 0);
    await x.lc.roll(MOVIE, { pos: 0 });
    await x.lc.roll(MOVIE, { pos: 0 });
    for (const [f] of x.later.splice(0)) f();
    await x.tick();
    const left = Object.keys((await x.index()).rolls).map(id => id[0]);
    eq('sweep: what is two weeks old goes, and its folder', left.sort(), ['c', MOVIE[0]]);
    eq('...the other one stays', [await x.file('b', 'p0'), await x.file('c', 'p0')], [undefined, 1]);
  }
}
// ---- the room's player: what plays, and why not (pure) ----
{
  // (the rest of copyWhy, sourceDiff, soundFits and copyGone: end to end, through copyFor below)
  const why = (o: Partial<Parameters<typeof h.copyWhy>[0]>) =>
    h.copyWhy({
      ...{ enabled: true, idx: true, streamOnly: false, playOff: false, rec: { complete: true } },
      ...{ downloading: false, deleted: false, gaveUp: false, listed: false },
      ...o
    });
  eq(
    "copyWhy: tried out; what's whole isn't downloading",
    [why({ rec: undefined, listed: true, gaveUp: true }), why({ downloading: true })],
    ['gave-up', '']
  );
  eq(
    "sourceDiff: a size missing on either side isn't a change",
    [h.sourceDiff({ msId: 'AB', sourceSize: 100 }, { Id: 'ab' }), h.sourceDiff({ msId: 'ab' }, { Id: 'ab', Size: 7 })],
    ['', '']
  );
  const ms = { DefaultAudioStreamIndex: 1 };
  eq(
    'soundFits: none asked for (-1, undefined)',
    [h.soundFits({ audio: { index: 2 } }, ms, undefined), h.soundFits({ audio: { index: 2 } }, ms, -1)],
    [true, true]
  );
  eq(
    "soundFits: a copy that doesn't say: the default",
    [h.soundFits({}, ms, 1), h.soundFits({}, ms, 2)],
    [true, false]
  );
  eq(
    'copyGone: no permission, no error: not gone',
    [h.copyGone({ code: 'permission' }), h.copyGone(null)],
    [false, false]
  );
  const ep = (i: number) => ({ Id: 'e' + i }),
    wanted = (x: { Id: string }) => x.Id !== 'done';
  eq('roomOrder: an episode to fetch goes before the movies', h.roomOrder([ep(1)], [{ Id: 'm' }], wanted), 'eps');
  eq('roomOrder: nothing to fetch of them: the movies', h.roomOrder([{ Id: 'done' }], [{ Id: 'm' }], wanted), 'movies');
  eq('roomOrder: no episodes', h.roomOrder([], [{ Id: 'm' }], wanted), 'movies');
  eq('roomOrder: nothing', h.roomOrder([{ Id: 'done' }], [], wanted), '');
}
// ---- the real local-copy.js on a stub page: copyFor, roomTick ----
{
  const bare = (name: string) => Object.assign(new Error(name), { name });
  type Mode = 'ok' | 'busy' | 'missing' | 'noroot'; // of the disk: how a file, or all of it, can't be read
  const page: {
    mode: Mode;
    so: boolean;
    urls: number;
    url: string;
    videos: { src: string }[];
    size: number;
    skew: number;
    drive: (() => void) | null;
    read: Promise<void> | null;
    rm: string | null;
  } = {
    ...{ mode: 'ok', so: false, urls: 0, url: 'blob:copy', videos: [], size: 4, skew: 0 },
    ...{ drive: null, read: null, rm: null }
  };
  const getFile = async () => {
    await page.read;
    return { size: page.size };
  };
  const folder = {
    getFileHandle: (): Promise<object> =>
      page.mode === 'busy'
        ? Promise.reject(bare('NotReadableError'))
        : page.mode === 'missing'
          ? Promise.reject(bare('NotFoundError'))
          : Promise.resolve({ getFile }),
    getDirectoryHandle: (): Promise<object> => Promise.resolve(folder), // (root() gives this too: the store's folder)
    removeEntry: () => (page.rm ? Promise.reject(bare(page.rm)) : Promise.resolve())
  };
  const readRow = recordOf((x): unknown => x),
    posts: Record<string, unknown>[] = [];
  const dir = {
    getDirectoryHandle: () => Promise.resolve(folder),
    getFileHandle: () => Promise.reject(bare('NotFoundError'))
  };
  const store = new Map<string, string>();
  const H: {
    [ofTheRoom: string]: unknown;
    roomSetting: (key: string) => boolean;
    group: () => string | null;
  } = {
    config: () => Promise.resolve({ partyCopies: true }),
    roomSetting: () => false,
    streamOnly: () => page.so,
    group: () => null,
    user: () => 'carol',
    token: () => 'tok',
    userId: () => 'u',
    deviceId: () => 'd',
    jellyfinUrl: (path: string) => 'http://jf/' + path,
    item: (id: string) => Promise.resolve({ Id: id, Type: id.startsWith('c') ? 'Movie' : 'Episode', Name: 'E' })
  };
  const win: CopiesWindow = {
    addEventListener() {},
    __WATCHPARTY_BASE: '',
    __wpUiBase: nothing,
    location: { href: 'http://x/', hash: '', pathname: '/room/x' },
    __wpNotice: { show() {} },
    __wpHost: H
  };
  const storage: { getDirectory: () => Promise<object>; estimate?: () => Promise<StorageEstimate> } = {
    getDirectory: () => (page.mode === 'noroot' ? Promise.reject(bare('SecurityError')) : Promise.resolve(dir))
  };
  class Clock extends Date {
    static now() {
      return Date.now() + page.skew;
    }
  }
  const element = { style: dict<string>(), appendChild() {}, setAttribute() {} };
  const context = vm.createContext({
    window: win,
    console,
    Promise,
    Date: Clock,
    setTimeout: (f: () => void, ms: number) => {
      if (ms > 4000) return 0;
      const t = setTimeout(f, 1);
      t.unref();
      return t;
    },
    clearTimeout,
    setInterval: (f: () => void, ms: number) => {
      if (ms === 500) page.drive = f;
      return 0;
    },
    clearInterval() {},
    queueMicrotask,
    document: {
      readyState: 'complete',
      addEventListener() {},
      getElementById: () => element,
      createElement: () => element,
      head: element,
      querySelector: () => null,
      querySelectorAll: () => page.videos,
      body: element,
      documentElement: element
    },
    navigator: { storage },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k)
    },
    fetch: (u: string, o?: { body?: string }) => {
      if (/\/telemetry$/.test(u)) posts.push(there(readRow(parseJson(o?.body))));
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    },
    location: win.location,
    URL: { createObjectURL: () => (page.urls++, page.url), revokeObjectURL: () => page.urls-- },
    Blob: class {},
    AbortController
  });
  script.runInContext(context);
  await new Promise(d => setTimeout(d, 30));
  const { lc, T, st, idx } = started(win),
    id = 'a'.repeat(32),
    MS: ItemSource = { Id: 'm1', Size: 100, DefaultAudioStreamIndex: 1 };
  const copy = (o?: Partial<CopyRecord>): CopyRecord => ({
    ...{ itemId: id, msId: 'm1', sourceSize: 100, complete: true, parts: [4], dir: 'd', container: 'mp4', bytes: 4 },
    ...o
  });
  const download = (o?: Partial<Job>): Job => ({
    ...{ itemId: id, auto: false, state: 'downloading', ctrl: new AbortController() },
    ...{ samples: [], speed: 0, t0: 0, hidden0: false },
    ...o
  });
  const fresh = (rec?: CopyRecord) => {
    st.enabled = true;
    st.job = null;
    st.urls = dict();
    page.mode = 'ok';
    page.size = 4;
    page.so = false;
    store.delete('wp_lc_play');
    st.idx = { v: 1, copies: dict(), done: dict(), rolls: dict() };
    if (rec) idx().copies[id] = rec;
    lc.setRoomList([]);
  };
  const stale = () => !!idx().copies[id]?.stale;
  const ask = (ms?: ItemSource, audio?: number | null) => lc.copyFor(id, ms || MS, audio);

  fresh(copy());
  st.playing = 'before';
  eq('copyFor: asked early, the same', (await lc.copyFor(id, MS, null, true)).url, 'blob:copy');
  eq('copyFor: but not on screen', st.playing, 'before');
  eq('copyFor: a whole copy', await ask(), { url: 'blob:copy', why: '', pct: 100, sound: null });
  eq('copyFor: it counts as on screen', [st.playing, stale()], [id, false]);
  // #17, the failures: a copy is lost only if it really is
  const unread: [mode: Mode, gone: boolean][] = [
    ['busy', false],
    ['noroot', false],
    ['missing', true]
  ];
  for (const [mode, gone] of unread) {
    fresh(copy());
    page.mode = mode;
    const got = await ask();
    eq("copyFor: can't read it (" + mode + ')', [got.why, got.url], ['unreadable', null]);
    eq("copyFor: stale only if it's gone (" + mode + ')', stale(), gone);
    page.mode = 'ok';
    eq('copyFor: after it (' + mode + ')', (await ask()).why, gone ? 'stale' : '');
  }
  fresh(copy());
  page.size = 3;
  eq('copyFor: a part of the wrong size', (await ask()).why, 'unreadable');
  eq('copyFor: damaged is stale', stale(), true);
  // its address takes Firefox seconds to make, and the copy can be deleted meanwhile
  fresh(copy());
  {
    let read = () => {};
    page.read = new Promise(done => (read = done));
    page.urls = 0;
    const [one, two] = [ask(), ask()];
    await new Promise(d => setTimeout(d, 5));
    T.revoke(id);
    idx().copies = dict();
    read();
    eq('copyFor: deleted while its address is made', [(await one).url, (await two).url], [null, null]);
    eq('copyFor: ...and nothing is kept of it', [st.urls[id], page.urls], [undefined, 0]);
    page.read = null;
    fresh(copy());
    eq('copyFor: a new copy of it', [(await ask()).url, page.urls], ['blob:copy', 1]);
  }
  // the room moves on: the address of the one before goes, once no player shows it
  {
    const other = 'b'.repeat(32),
      ids = () => Object.keys(st.urls).sort();
    fresh(copy());
    idx().copies[other] = copy({ itemId: other });
    await ask();
    page.url = 'blob:next';
    await lc.copyFor(other, MS, null, true);
    eq('moving on: both, while the next one is only made ready', ids(), [id, other]);
    page.videos = [{ src: 'blob:copy' }];
    await lc.copyFor(other, MS, null);
    eq('moving on: not what a player still shows', ids(), [id, other]);
    page.videos = [{ src: 'blob:next' }];
    await lc.copyFor(other, MS, null);
    eq('moving on: the one before is given back', ids(), [other]);
    page.videos = [];
    page.url = 'blob:copy';
  }
  // #17, the library file
  fresh(copy());
  eq('copyFor: the file changed', await ask({ Id: 'm1', Size: 101 }), { url: null, why: 'source-changed', pct: 100 });
  eq('copyFor: that makes it stale', stale(), true);
  fresh(copy());
  eq(
    'copyFor: another source only streams',
    [(await ask({ Id: 'm2', Size: 100 })).why, stale()],
    ['source-changed', false]
  );
  fresh(copy());
  eq('copyFor: the same source, whatever the case', (await ask({ Id: 'M1', Size: 100 })).url, 'blob:copy');
  // the sound: the copy's own
  fresh(copy({ audio: { index: 2 } }));
  eq("copyFor: the copy's sound asked for", (await ask(MS, 2)).url, 'blob:copy');
  eq(
    "copyFor: Jellyfin's default isn't the copy's",
    [(await ask(MS, 1)).why, (await ask(MS, 1)).url],
    ['other-audio', null]
  );
  eq('copyFor: none asked for', (await ask(MS, null)).url, 'blob:copy');
  // the reasons, end to end
  fresh();
  eq('copyFor: nothing here', await ask(), { url: null, why: 'not-listed', pct: null });
  lc.setRoomList([{ Id: id.toUpperCase(), Type: 'Episode' }]);
  eq('copyFor: on the list', (await ask()).why, 'queued');
  idx().done[id] = 5;
  eq('copyFor: deleted here', (await ask()).why, 'deleted-here');
  fresh(copy({ complete: false, parts: [1], expected: 4 }));
  eq('copyFor: part of it, how much', await ask(), { url: null, why: 'partial', pct: 25 });
  st.job = download({
    rec: copy({ complete: false, expected: 4 }),
    sink: new h.PartSink(fakeDir(), { parts: [], bytes: 2 }, () => {})
  });
  eq('copyFor: downloading, how much', await ask(), { url: null, why: 'downloading', pct: 50 });
  fresh(copy({ stale: true }));
  eq('copyFor: outdated', (await ask()).why, 'stale');
  fresh(copy());
  page.so = true;
  eq('copyFor: Streaming only', (await ask()).why, 'streaming-only');
  page.so = false;
  store.set('wp_lc_play', 'stream');
  eq('copyFor: copies not played here', (await ask()).why, 'play-off');
  st.enabled = false;
  eq('copyFor: off', (await ask()).why, 'off');
  st.enabled = null;
  eq('copyFor: no answer yet', (await ask()).why, 'not-ready');
  fresh(copy());
  st.idx = null;
  eq('copyFor: no index', (await ask()).why, 'not-ready');
  // a decode error (room/player/): it goes as an outdated copy does
  fresh(copy());
  lc.copyBad(id.toUpperCase());
  eq('copyBad: stale', stale(), true);
  lc.copyBad('b'.repeat(32));
  eq(
    'copyBad: an id with no copy: nothing made, nothing else touched',
    ['b'.repeat(32) in idx().copies, stale()],
    [false, true]
  );
  // a sound picked in the room becomes the show's
  const ms2 = {
    Id: 'm2',
    MediaStreams: [
      { Type: 'Audio', Index: 1, Language: 'eng' },
      { Type: 'Audio', Index: 2, Language: 'jpn' },
      { Type: 'Audio', Index: 3, Language: 'und' }
    ]
  };
  lc.soundPick('s1', ms2, 2);
  eq("soundPick: the show's language", store.get('wp_lc_lang:s1'), 'jpn');
  lc.soundPick('s1', ms2, 3);
  lc.soundPick('s1', ms2, 9);
  eq('soundPick: no language, no track: it stays', store.get('wp_lc_lang:s1'), 'jpn');
  eq('getItem: a queued id', (await lc.getItem(id.toUpperCase())).Type, 'Episode');
  // roomTick: the episodes on the list before its movies, through the real tick
  const opened: string[] = [],
    mv = { Id: 'c'.repeat(32), Type: 'Movie', pos: 0 },
    ep = { Id: 'b'.repeat(32), Type: 'Episode', Name: 'E' };
  // (a movie opened in pieces ends at once too, on the stub; a fill() of ours stays)
  let cur: Session | null = null;
  Object.defineProperty(T.pieces, 'cur', {
    get: () => cur,
    set: (s: Session | null) => {
      cur = s;
      if (s) opened.push(s.itemId);
    }
  });
  const coming = (done: boolean): Index => ({ frags: [], frontS: 0, done });
  const fill = (o: Partial<Session>): Session => {
    const s: Session = {
      ...{ itemId: mv.Id, job: { itemId: mv.Id, auto: true }, play: false, now: false, pos: 0, closed: false },
      ...{ files: new Map(), fetch: { i: 0, ctrl: new AbortController() }, bursting: false, samples: [], speed: 0 },
      ...{ ix: null, ...o }
    };
    cur = s;
    return s;
  };
  // (a download started here ends at once, on the stub: the job is seen as it starts)
  let job: Job | null = null;
  const jobs: string[] = [];
  Object.defineProperty(st, 'job', {
    get: () => job,
    set: (v: Job | null) => {
      job = v;
      if (v) jobs.push(v.itemId);
    }
  });
  const planned = (id2: string, how: 'original' | 'convert') => {
    const file = { Id: 'm', SupportsDirectPlay: how === 'original', TranscodingUrl: '/v/stream.mp4?a=1' };
    st.plans[id2] = {
      ...h.planDownload(id2, file),
      want: null,
      auto: true,
      ms0: undefined,
      itemId: id2,
      item: { Id: id2, Type: 'Movie' },
      quality: 'small',
      bps: 5e6,
      resuming: false,
      lang: ''
    };
  };
  planned(mv.Id, 'convert');
  const tick = async () => {
    page.skew += 11 * 60000; // (a movie that didn't come is tried again after ten)
    there(page.drive)();
    for (let i = 0; i < 20; i++) await new Promise(d => setImmediate(d));
  };
  fresh();
  lc.setRoomList([mv, ep]);
  await tick();
  eq('roomTick: an episode first, the movie waits', [opened, jobs], [[], [ep.Id]]);
  fresh();
  idx().copies[ep.Id] = copy({ itemId: ep.Id });
  lc.setRoomList([mv, ep]);
  jobs.length = 0;
  await tick();
  eq('roomTick: the episodes here: the movie', [opened, jobs], [[mv.Id], []]);
  // a fill ahead under way: it stays while it can't yield, and an episode due stops it when it can
  opened.length = 0;
  fresh();
  const ix = coming(false),
    under = fill({ ix });
  lc.setRoomList([mv, ep]);
  jobs.length = 0;
  await tick();
  eq("roomTick: the fill can't stop yet", [under.closed, jobs], [false, []]);
  ix.done = true;
  await tick();
  eq('roomTick: it stopped: the episode comes', [under.closed, jobs], [true, [ep.Id]]);
  fresh();
  idx().copies[ep.Id] = copy({ itemId: ep.Id });
  const alone = fill({ ix: coming(true) });
  await tick();
  eq("roomTick: no episode due: the fill isn't stopped", [alone.closed, opened.length], [false, 0]);
  // ---- 2026-11-24: a room's movies: not held by Episodes ahead, whole where they play as they are ----
  cur = null;
  fresh();
  store.set('wp_lc_ahead', '0');
  opened.length = jobs.length = 0;
  lc.setRoomList([mv, ep]);
  await tick();
  eq("roomTick: Episodes ahead off: the movie still comes, the episode doesn't", [opened, jobs], [[mv.Id], []]);
  const asIs = { Id: 'd'.repeat(32), Type: 'Movie', Name: 'A' };
  planned(asIs.Id, 'original');
  opened.length = 0;
  lc.setRoomList([asIs]);
  await tick();
  eq('roomTick: a movie that plays as it is comes whole', [opened, jobs], [[], [asIs.Id]]);
  planned(asIs.Id, 'original'); // (the try dropped its plan, to ask afresh)
  eq('nowState: a movie can be downloaded now', [lc.nowState().can, lc.nowState().why], [true, '']);
  fresh();
  jobs.length = 0;
  planned(asIs.Id, 'original');
  idx().done[asIs.Id] = 5;
  lc.setRoomList([asIs]);
  await tick();
  eq("roomTick: one deleted here doesn't come back by itself", jobs, []);
  fresh();
  idx().copies[mv.Id] = copy({ itemId: mv.Id });
  opened.length = 0;
  lc.setRoomList([mv]);
  await tick();
  eq("roomTick: one saved whole isn't opened again", [opened, lc.nowState().why], [[], 'none']);
  planned(mv.Id, 'convert');
  fresh();
  lc.setRoomList([mv]);
  eq('nowState: a movie in pieces not filled: Download now', lc.nowState().can, true);
  idx().rolls[mv.Id] = { itemId: mv.Id, dir: 'n', parts: dict(), init: 9, full: Date.now() + page.skew };
  eq('nowState: filled: none', lc.nowState().why, 'none');
  delete idx().rolls[mv.Id];
  fill({ now: false });
  eq('nowState: filling ahead: can be made now', lc.nowState(), { can: true, why: 'downloading' });
  fill({ now: true });
  eq('nowState: filling now', lc.nowState(), { can: false, why: 'downloading' });
  cur = null;
  // the room's settings: the page's, when it says a key is the room's; another room's page has its own
  store.delete('wp_lc_ahead');
  const rooms = { A: new Map<string, string>(), B: new Map<string, string>() };
  let now: keyof typeof rooms = 'A';
  H.roomSetting = roomSetting;
  H.pref = (k: string, d: string | null) => rooms[now].get(k) ?? d;
  H.setPref = (k: string, v: string) => void rooms[now].set(k, v);
  H.group = () => 'room:' + now;
  T.setPref('wp_lc_ahead', '5');
  T.setPref('wp_lc_budget_gb', '40');
  T.setPref('wp_lc_quality', 'full');
  lc.setWhole(mv.Id, true);
  eq("room A's", [T.ahead(), lc.budgetSet(), T.quality(), lc.whole(mv.Id)], [5, 40, 'full', true]);
  now = 'B';
  eq(
    'room B has its own (the defaults); the storage is one for all',
    [T.ahead(), lc.budgetSet(), T.quality(), lc.whole(mv.Id)],
    [2, 40, 'small', false]
  );
  eq(
    "...and only the storage is the browser's",
    ['wp_lc_ahead', 'wp_lc_budget_gb', 'wp_lc_quality'].map(k => store.get(k)),
    [undefined, '40', undefined]
  );
  // the storage: every room's copies count in it
  fresh(copy({ bytes: 100 }));
  idx().rolls.x = { itemId: 'x', dir: 'x', parts: { 0: 7 }, init: 0 };
  eq('usedBytes: in room B, all of it', lc.usedBytes(), 107);
  now = 'A';
  eq('usedBytes: in room A, the same', lc.usedBytes(), 107);
  // the storage row (2026-11-25): what the browser lets the site keep, and what's in use
  eq("storageRow: the browser's storage", h.storageRow({ quota: 10e9, usage: 3e9 }, 2e9, 10.74e9, 'browser'), {
    quotaMb: 10000,
    usedMb: 3000,
    freeMb: 7000,
    copiesMb: 2000,
    budgetMb: 10740,
    leftMb: 7000
  });
  eq(
    'storageRow: the limit is the smaller',
    h.storageRow({ quota: 100e9, usage: 3e9 }, 2e9, 5e9, 'browser').leftMb,
    3000
  );
  eq('storageRow: a folder: only the limit', h.storageRow({ quota: 1e9, usage: 1e9 }, 2e9, 5e9, 'folder').leftMb, 3000);
  eq('storageRow: over the limit', h.storageRow({ quota: 100e9, usage: 9e9 }, 9e9, 5e9, 'browser').leftMb, 0);
  eq('storageRow: no answer', h.storageRow({}, 2e9, 5e9, 'browser'), {
    quotaMb: null,
    usedMb: null,
    freeMb: null,
    copiesMb: 2000,
    budgetMb: 5000,
    leftMb: 3000
  });
  posts.length = 0;
  const est = { quota: 10e9, usage: 1e9 };
  storage.estimate = () => Promise.resolve(est);
  const rows = () => posts.filter(x => x.type === 'storage').map(x => [x.reason, x.quotaMb, x.usedMb, x.user]);
  await T.storageReport('start');
  await T.storageReport('used');
  eq('storage: at start; nothing moved, nothing more', rows(), [['start', 10000, 1000, 'carol']]);
  est.usage = 1.2e9;
  await T.storageReport('used');
  page.skew += 2 * 3600000;
  await T.storageReport('used');
  await T.storageReport('full');
  await T.storageReport('full');
  eq('storage: it moved; an hour on; full (once a minute)', rows().slice(1), [
    ['used', 10000, 1200, 'carol'],
    ['used', 10000, 1200, 'carol'],
    ['full', 10000, 1200, 'carol']
  ]);
  delete storage.estimate;
  // a movie taken as a whole copy from its pieces plays its parts under their own names
  const asked2: string[] = [],
    gf = folder.getFileHandle;
  Object.assign(folder, {
    getFileHandle(n: string) {
      asked2.push(n);
      return gf();
    }
  });
  fresh(copy({ pre: 'p', parts: [4, 4], bytes: 8 }));
  await ask();
  folder.getFileHandle = gf;
  eq('copyFor: a copy that came in pieces: its own part names', asked2, ['p0', 'p1']);
  const dirOf = () => T.rollDir({ Id: id, Name: 'M', Type: 'Movie' }),
    firstDir = dirOf();
  there(idx().copies[id]).dir = firstDir;
  eq(
    'rollDir: not the folder a whole copy of it kept',
    [firstDir.indexOf('(in pieces) ') > 0, dirOf().indexOf('(in pieces 2) ') > 0],
    [true, true]
  );
  H.roomSetting = () => false;
  // ---- 2026-11-11: what stopped a download, and every delete, reach /telemetry ----
  fresh(copy());
  st.job = download();
  T.stop('stream');
  T.stop('delete');
  eq('stop: the cause is kept, the first one', [st.job.stopBy, st.job.ctrl.signal.aborted], ['stream', true]);
  const settle = () => new Promise(d => setTimeout(d, 120));
  const events = () =>
    posts.filter(r => r.type === 'copyevent').map(r => [r.action, r.reason, r.itemId, r.mb, r.auto, r.user]);
  fresh(copy({ name: 'Show A S2E4', bytes: 385.9e6 }));
  posts.length = 0;
  await T.removeMany([id]);
  await settle();
  eq('delete by hand: a copyevent row', events(), [['deleted', 'hand', id, 385.9, false, 'carol']]);
  fresh(copy({ name: 'Show A S2E4', bytes: 1e6 }));
  idx().copies['b'.repeat(32)] = copy({ itemId: 'b'.repeat(32), bytes: 2e6 });
  posts.length = 0;
  page.rm = 'NotAllowedError';
  await T.removeMany([id, 'b'.repeat(32)], 's1');
  await settle();
  page.rm = null;
  eq(
    'a delete that fails says so, each copy',
    events().map(e => e.slice(0, 3)),
    [
      ['not-deleted', 'series', id],
      ['not-deleted', 'series', 'b'.repeat(32)]
    ]
  );
  ok(
    '...with why',
    /NotAllowedError/.test(JSON.stringify(there(posts.find(r => r.type === 'copyevent')).detail ?? '')),
    posts[0]
  );
  fresh(copy({ name: 'Show A S2E4' }));
  posts.length = 0;
  page.rm = 'NotFoundError';
  await T.removeMany([id]);
  await settle();
  page.rm = null;
  eq(
    'a copy already gone counts as deleted',
    events().map(e => e[0]),
    ['deleted']
  );
  fresh(copy({ name: 'Show A S2E4' }));
  posts.length = 0;
  T.markWatched(id, true);
  T.markWatched(id, false);
  await settle();
  eq(
    'marked watched and back by hand',
    events().map(e => e.slice(0, 2)),
    [
      ['watched', 'hand'],
      ['unwatched', 'hand']
    ]
  );
}
reachedEnd = true;
if (failures) {
  console.error(failures + ' FAILED');
  process.exit(1);
}
console.log('all local-copy logic tests passed');
