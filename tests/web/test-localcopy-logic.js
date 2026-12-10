// Pure-helper tests for local-copy.js (party copies). Run: node tests/web/test-localcopy-logic.js
'use strict';
const h = require('../../web/local-copy.js');
let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
const ok = (name, c, info) => eq(name + (info !== undefined && !c ? ' ' + JSON.stringify(info) : ''), !!c, true);

// ---- heldSummary: what a browser holds, for its `copies` row (2026-11-11) ----
{
  const ep = (id, n, extra) =>
    Object.assign(
      {
        itemId: id,
        type: 'Episode',
        series: 'Northern Lights: Finale',
        season: 2,
        episode: n,
        name: 'Show A ' + n,
        dir: 'd' + n,
        bytes: 400e6,
        complete: true,
        added: n
      },
      extra || {}
    );
  const copies = {
    a: ep('a', 8, { watched: 1 }),
    b: ep('b', 10, { complete: false, bytes: 120.4e6 }),
    c: ep('c', 9, { stale: true }),
    m: { itemId: 'm', name: 'Spirited Away: the film', dir: 'Spirited Away', bytes: 2e9, complete: true, added: 1 }
  };
  const rolls = { r: { name: 'Dune; Part Two', init: 1e6, parts: { 0: 50e6, 1: 49e6 }, at: 20 } };
  const s = h.heldSummary(copies, rolls);
  eq(
    'heldSummary: counts',
    [s.copies, s.complete, s.partials, s.stales, s.watchedN, s.rolls, Math.round(s.bytes / 1e6)],
    [4, 2, 1, 1, 1, 1, 3020]
  );
  eq(
    'heldSummary: each copy, oldest first (a ; or : in a name is a space)',
    s.held,
    'Spirited Away  the film:d:2000;Northern Light S2E8:d:400:w;Northern Light S2E9:s:400;Northern Light S2E10:p:120;Dune  Part Two:r:100'
  );
  eq(
    'heldSummary: whole entries only, then how many more',
    h.heldSummary(copies, rolls, 60).held,
    'Spirited Away  the film:d:2000;Northern Light S2E8:d:400:w;+3'
  );
  eq('heldSummary: nothing held', h.heldSummary({}, undefined), {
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

// ---- the device profile jellyfin-web 10.11 sends from Chrome (trimmed; captured 2026-10-13) ----
const PROFILE = {
  MaxStreamingBitrate: 120000000,
  MaxStaticBitrate: 100000000,
  MusicStreamingTranscodingBitrate: 384000,
  DirectPlayProfiles: [
    {
      Container: 'mp4,m4v',
      Type: 'Video',
      VideoCodec: 'h264,hevc,vp9,av1',
      AudioCodec: 'aac,mp3,mp2,opus,flac,vorbis'
    },
    { Container: 'mkv', Type: 'Video', VideoCodec: 'h264,hevc,vp9,av1', AudioCodec: 'aac,mp3,mp2,opus,flac,vorbis' }
  ],
  TranscodingProfiles: [
    {
      Container: 'mp4',
      Type: 'Audio',
      AudioCodec: 'aac',
      Context: 'Streaming',
      Protocol: 'hls',
      MaxAudioChannels: '2'
    },
    { Container: 'mp3', Type: 'Audio', AudioCodec: 'mp3', Context: 'Static', Protocol: 'http', MaxAudioChannels: '2' },
    {
      Container: 'mp4',
      Type: 'Video',
      AudioCodec: 'aac,mp2,opus,flac',
      VideoCodec: 'av1,hevc,h264,vp9',
      Context: 'Streaming',
      Protocol: 'hls',
      MaxAudioChannels: '2',
      MinSegments: '2',
      BreakOnNonKeyFrames: true
    },
    {
      Container: 'ts',
      Type: 'Video',
      AudioCodec: 'aac,mp3,mp2',
      VideoCodec: 'h264',
      Context: 'Streaming',
      Protocol: 'hls',
      MaxAudioChannels: '2',
      MinSegments: '2',
      BreakOnNonKeyFrames: true
    }
  ],
  ContainerProfiles: [],
  CodecProfiles: [{ Type: 'Video', Codec: 'hevc', Conditions: [] }],
  SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }]
};

// ---- downloadProfile: one progressive mp4 instead of the HLS video targets ----
{
  const before = JSON.stringify(PROFILE);
  const p = h.downloadProfile(PROFILE);
  eq('downloadProfile leaves the captured profile alone', JSON.stringify(PROFILE), before);
  const vids = p.TranscodingProfiles.filter(t => t.Type === 'Video');
  eq('downloadProfile: exactly one video target, progressive mp4 in the Streaming context', vids, [
    {
      Container: 'mp4',
      Type: 'Video',
      Context: 'Streaming',
      Protocol: 'http',
      VideoCodec: 'av1,hevc,h264,vp9',
      AudioCodec: 'aac,mp2,opus,flac',
      MaxAudioChannels: '2'
    }
  ]);
  eq('downloadProfile keeps the audio targets', p.TranscodingProfiles.filter(t => t.Type === 'Audio').length, 2);
  eq('downloadProfile never shrinks the picture for bitrate', [p.MaxStreamingBitrate, p.MaxStaticBitrate], [1e9, 1e9]);
  eq(
    'downloadProfile keeps direct play and codec rules',
    [p.DirectPlayProfiles.length, p.CodecProfiles.length],
    [2, 1]
  );
  const ts = h.downloadProfile({
    TranscodingProfiles: [{ Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls' }]
  });
  eq(
    'downloadProfile from a ts-only HLS profile (Safari-like) keeps its codecs',
    ts.TranscodingProfiles[0].VideoCodec + '/' + ts.TranscodingProfiles[0].Protocol,
    'h264/http'
  );
}
// ---- Smaller: the cap and the width limit ----
{
  const cap = { bps: 5e6, width: 1920 };
  const before = JSON.stringify(PROFILE);
  const p = h.downloadProfile(PROFILE, cap);
  eq('downloadProfile with a cap leaves the captured profile alone', JSON.stringify(PROFILE), before);
  eq('downloadProfile with a cap: the bitrate is the cap', [p.MaxStreamingBitrate, p.MaxStaticBitrate], [5e6, 5e6]);
  eq(
    'downloadProfile with a cap: the codec rules kept, one for every codec added: at most 1920 wide',
    p.CodecProfiles,
    PROFILE.CodecProfiles.concat([
      {
        Type: 'Video',
        Conditions: [{ Condition: 'LessThanEqual', Property: 'Width', Value: '1920', IsRequired: false }]
      }
    ])
  );
  eq(
    'downloadProfile with no cap adds no width limit',
    h.downloadProfile(PROFILE).CodecProfiles,
    PROFILE.CodecProfiles
  );
  eq('capFor: original quality has no cap', h.capFor('full', 70e6, 5e6), null);
  eq('capFor: a 4K remux gets the cap', h.capFor('small', 70e6, 5e6), cap);
  eq('capFor: a 5.7 Mbps H.264 episode comes down as is (under 1.33x the cap)', h.capFor('small', 5.7e6, 5e6), null);
  eq('capFor: a file just past 1.33x the cap is re-encoded', h.capFor('small', 6.7e6, 5e6), cap);
  eq('capFor: an unknown bitrate is left to the server', h.capFor('small', 0, 5e6), cap);
  eq(
    'capFor: a stopped original of it resumes as the original (a capped plan would throw its parts away)',
    h.capFor('small', 70e6, 5e6, true),
    null
  );
  eq('fmtRate', [h.fmtRate(5e6), h.fmtRate(4.6e6), h.fmtRate(300000)], ['5 Mbps', '4.6 Mbps', '300 kbps']);
}
{
  const f = h.fallbackProfile({ hevc: true, mkv: false });
  ok('fallbackProfile: hevc when the browser decodes it', /hevc/.test(f.DirectPlayProfiles[0].VideoCodec));
  ok(
    'fallbackProfile: no mkv direct play when the browser says no',
    !f.DirectPlayProfiles.some(d => d.Container === 'mkv')
  );
  ok(
    "fallbackProfile: no hevc when the browser can't",
    !/hevc/.test(h.fallbackProfile({}).DirectPlayProfiles[0].VideoCodec)
  );
  eq(
    'fallbackProfile → downloadProfile gives a progressive target',
    h.downloadProfile(f).TranscodingProfiles[0].Protocol,
    'http'
  );
}

// ---- planDownload ----
const ID = '85bf5a793047af6ad04258be4ff9ffb2';
const streams = (vr, a1, extra) =>
  [
    { Index: 0, Type: 'Video', Codec: vr ? 'hevc' : 'h264', BitRate: 5000000, VideoRangeType: vr || 'SDR' },
    { Index: 1, Type: 'Audio', Codec: a1 || 'ac3', Channels: 6, BitRate: 384000, IsDefault: true },
    { Index: 2, Type: 'Audio', Codec: 'aac', Channels: 2, BitRate: 96000 },
    { Index: 3, Type: 'Subtitle', Codec: 'subrip', DeliveryMethod: 'External' }
  ].concat(extra || []);
const convertUrl = reasons =>
  `/videos/85bf5a79-3047-af6a-d042-58be4ff9ffb2/stream.mp4?&DeviceId=browser-dev&MediaSourceId=${ID}&VideoCodec=av1,hevc,h264,vp9&AudioCodec=aac,mp2,opus,flac&AudioStreamIndex=1&VideoBitrate=999616000&AudioBitrate=384000&PlaySessionId=abc&ApiKey=tok&TranscodingMaxAudioChannels=2&TranscodeReasons=${encodeURIComponent(reasons)}`;
const OPT = { runTicks: 600 * 1e7, deviceId: 'browser-dev', playSessionId: 'wpcopy1' };
{
  const pl = h.planDownload(
    ID,
    {
      Id: ID,
      SupportsDirectPlay: true,
      Size: 61816438,
      Container: 'mov,mp4,m4a,3gp,3g2,mj2',
      MediaStreams: [
        { Index: 0, Type: 'Video', Codec: 'h264' },
        { Index: 1, Type: 'Audio', Codec: 'aac', Channels: 2 },
        { Index: 2, Type: 'Audio', Codec: 'aac', Channels: 6, IsDefault: true }
      ]
    },
    OPT
  );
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
  const one = h.planDownload(
    ID,
    {
      Id: ID,
      SupportsDirectPlay: true,
      Size: 1,
      Container: 'mkv',
      MediaStreams: [
        { Index: 0, Type: 'Video', Codec: 'h264' },
        { Index: 1, Type: 'Audio', Codec: 'opus', Channels: 2, Language: 'jpn', IsDefault: true },
        { Index: 2, Type: 'Audio', Codec: 'opus', Channels: 2, Language: 'eng' }
      ]
    },
    OPT
  );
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
  const idx = t => (t ? t.Index : null);
  eq(
    'original sound: MKV / WebM play the first, MP4 the flagged one',
    [idx(h.originalSound(mixed, 'mkv')), idx(h.originalSound(mixed, 'webm')), idx(h.originalSound(mixed, 'mp4'))],
    [1, 1, 2]
  );
  const rec = {
    kind: 'original',
    msId: 'M1',
    container: 'mkv',
    audio: { index: 2, codec: 'opus', channels: 2, lang: 'eng', name: 'English' }
  };
  eq(
    'fix own sound: an old MKV record is put right',
    [h.fixOwnSound(rec, mixed), rec.audio],
    [true, { index: 1, codec: 'opus', channels: 2, lang: 'jpn', name: 'Japanese' }]
  );
  eq('fix own sound: once', h.fixOwnSound(rec, mixed), false);
  const conv = { kind: 'convert', msId: 'm1', container: 'mp4', audio: { index: 2 } };
  eq(
    'fix own sound: a converted copy, another source, no source: left alone',
    [
      h.fixOwnSound(conv, mixed),
      conv.audio.index,
      h.fixOwnSound(Object.assign({}, rec, { msId: 'm2' }), mixed),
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
  const pl = h.planDownload(ID, ms, OPT);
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
  const mkv = h.planDownload(
    ID,
    Object.assign({}, ms, {
      Bitrate: 1208090,
      MediaStreams: streams().map(s => (s.Type === 'Video' ? Object.assign({}, s, { BitRate: 1208090 }) : s))
    }),
    OPT
  );
  eq(
    "plan: an mkv's whole-file bitrate on the video stream doesn't inflate the estimate",
    mkv.estimate,
    Math.round(((1208090 - 384000 - 96000 + 256000) / 8) * 600)
  );
  eq(
    'plan text for a sound conversion',
    h.planText(pl),
    'The picture as is; the sound converted to AAC stereo so this browser can play it.'
  );
}
{
  const dv = r =>
    h.planDownload(
      ID,
      {
        Id: ID,
        SupportsDirectPlay: false,
        MediaStreams: streams(r),
        TranscodingUrl: convertUrl('AudioCodecNotSupported,VideoRangeTypeNotSupported')
      },
      OPT
    );
  // measured on production 2026-10-13: Sample Film! (DOVIWithHDR10) came out HEVC Main 10 PQ, -codec:v copy
  eq('plan: DV with an HDR10 base layer is copied (not a re-encode)', dv('DOVIWithHDR10').reencode, false);
  eq('plan: DV profile 7 (with EL) too', dv('DOVIWithEL').reencode, false);
  eq('plan: DV with no fallback (profile 5) is a re-encode', dv('DOVI').reencode, true);
  eq('plan: a re-encode has no size estimate', dv('DOVI').estimate, null);
  ok('plan text warns about a re-encode', /re-encodes/.test(h.planText(dv('DOVI'))));
  const vc = h.planDownload(
    ID,
    { Id: ID, MediaStreams: streams(), TranscodingUrl: convertUrl('VideoCodecNotSupported,AudioCodecNotSupported') },
    OPT
  );
  eq('plan: an unplayable picture codec is a re-encode', vc.reencode, true);
  const remux = h.planDownload(
    ID,
    { Id: ID, MediaStreams: streams(null, 'aac'), TranscodingUrl: convertUrl('ContainerNotSupported') },
    OPT
  );
  eq(
    'plan: container only → picture and sound as is',
    [remux.reencode, remux.audio.codec, remux.audio.channels],
    [false, 'aac', 6]
  );
  eq('plan text for a repackage', h.planText(remux), 'Repackaged as one MP4 file; picture and sound as is.');
}
{
  // what production answered a capped request for a high-bitrate film: the bitrate the only reason,
  // VideoBitrate = the cap less 384k for the sound; ffmpeg made the AC3 5.1 AAC stereo at 256k
  const cap = { bps: 5e6, width: 1920 };
  const capUrl =
    convertUrl('ContainerBitrateExceedsLimit').replace('VideoBitrate=999616000', 'VideoBitrate=4616000') +
    '&MaxWidth=1920';
  const sm = h.planDownload(
    ID,
    { Id: ID, Size: 73790438481, MediaStreams: streams('DOVIWithEL'), TranscodingUrl: capUrl },
    Object.assign({ cap }, OPT)
  );
  eq('plan: over the cap → a re-encode at that cap', [sm.how, sm.reencode, sm.cap], ['convert', true, cap]);
  eq('plan: capped, AC3 5.1 comes out AAC stereo', sm.audio, { index: 1, codec: 'aac', channels: 2, lang: '' });
  eq(
    "plan: capped, the size is the encoder's target + AAC stereo over the runtime",
    sm.estimate,
    Math.round(((4616000 + 256000) / 8) * 600)
  );
  eq('plan: capped HDR / DV is made SDR', sm.hdr, true);
  eq(
    'plan text for Smaller',
    h.planText(sm),
    'Smaller: the server re-encodes it to 1080p at 5 Mbps, in SDR (the HDR is lost) as it downloads, so it takes longer than a plain copy.'
  );
  const sdr = h.planDownload(
    ID,
    {
      Id: ID,
      MediaStreams: streams(null, 'aac').map(s => (s.Index === 1 ? Object.assign({}, s, { Channels: 2 }) : s)),
      TranscodingUrl: capUrl
    },
    Object.assign({ cap }, OPT)
  );
  eq(
    'plan: capped, AAC stereo is copied; an SDR picture says nothing about HDR',
    [sdr.audio.codec, sdr.audio.channels, sdr.hdr, /HDR/.test(h.planText(sdr))],
    ['aac', 2, false, false]
  );
  eq(
    'plan: capped, a copied track counts at its own bitrate',
    sdr.estimate,
    Math.round(((4616000 + 384000) / 8) * 600)
  );
  const nocap = h.planDownload(
    ID,
    { Id: ID, MediaStreams: streams(), TranscodingUrl: convertUrl('AudioCodecNotSupported') },
    Object.assign({ cap }, OPT)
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

// ---- rewritePlaybackInfo: what jellyfin-web is told ----
const REC = {
  itemId: ID,
  msId: ID,
  container: 'mp4',
  bytes: 73641513,
  sourceSize: 90606732,
  audio: { index: 1, codec: 'aac', channels: 2 }
};
const piAnswer = () => ({
  PlaySessionId: 'p1',
  MediaSources: [
    {
      Id: ID,
      Protocol: 'File',
      Path: '/media/WP Test C (2003).mkv',
      Container: 'mkv',
      Size: 90606732,
      IsRemote: false,
      SupportsDirectPlay: false,
      SupportsDirectStream: false,
      SupportsTranscoding: true,
      RequiredHttpHeaders: {},
      TranscodingUrl: '/videos/x/master.m3u8?x=1',
      TranscodingSubProtocol: 'hls',
      TranscodingContainer: 'mp4',
      DefaultAudioStreamIndex: 2,
      DefaultSubtitleStreamIndex: -1,
      MediaStreams: streams()
    },
    {
      Id: 'other0000000000000000000000000000',
      Protocol: 'File',
      Size: 5,
      SupportsDirectPlay: false,
      SupportsTranscoding: true,
      MediaStreams: []
    }
  ]
});
{
  const out = h.rewritePlaybackInfo(piAnswer(), REC, 'blob:http://jf/1234');
  const ms = out.json.MediaSources[0];
  eq('rewrite: used, not stale', [out.used, out.stale], [true, false]);
  eq(
    'rewrite: a direct-play http source at the blob URL',
    [
      ms.Path,
      ms.Protocol,
      ms.IsRemote,
      ms.SupportsDirectPlay,
      ms.SupportsDirectStream,
      ms.SupportsTranscoding,
      ms.Container,
      ms.Size
    ],
    ['blob:http://jf/1234', 'Http', false, true, false, false, 'mp4', 73641513]
  );
  eq(
    'rewrite: no transcoding left for jellyfin-web to pick',
    [ms.TranscodingUrl, ms.TranscodingSubProtocol, ms.TranscodingContainer],
    [undefined, undefined, undefined]
  );
  eq(
    "rewrite: only the copy's audio track is offered, as it is in the copy",
    ms.MediaStreams.filter(s => s.Type === 'Audio').map(s => [s.Index, s.Codec, s.Channels]),
    [[1, 'aac', 2]]
  );
  // jellyfin-web 10.11 htmlVideoPlayer: options.mediaSource.MediaStreams[DefaultSubtitleStreamIndex]
  // (array position = stream Index). 2026-10-13 e2e: removing the unused audio track shifted the
  // subtitles, and a server-chosen English track never showed.
  eq(
    'rewrite: every stream stays at its array position (jellyfin-web indexes by position)',
    ms.MediaStreams.map((s, i) => s.Index === i),
    [true, true, true, true]
  );
  eq(
    'rewrite: MediaStreams[3] is still the subtitle',
    [ms.MediaStreams[3].Type, ms.MediaStreams[3].Codec],
    ['Subtitle', 'subrip']
  );
  eq('rewrite: that track is the default', ms.DefaultAudioStreamIndex, 1);
  eq(
    'rewrite: subtitles still come from the server',
    ms.MediaStreams.filter(s => s.Type === 'Subtitle').map(s => s.DeliveryMethod),
    ['External']
  );
  eq('rewrite: another version of the item is left alone', out.json.MediaSources[1].SupportsTranscoding, true);
  eq("rewrite: the caller's stream objects are not mutated", streams()[1].Codec, 'ac3');

  // jellyfin-web 10.11.0 src/components/playback/playbackmanager.js supportsDirectPlay(), verbatim
  // apart from the stubs: isHostReachable must never be reached (an out-of-network viewer would
  // be sent to the server's stream), and appHost.supports(RemoteVideo) is irrelevant (IsRemote false).
  const isHostReachable = () => {
    throw new Error('isHostReachable reached');
  };
  const appHost = { supports: () => false },
    AppFeature = { RemoteVideo: 'remotevideo' };
  function supportsDirectPlay(apiClient, item, mediaSource) {
    const isFolderRip =
      mediaSource.VideoType === 'BluRay' || mediaSource.VideoType === 'Dvd' || mediaSource.VideoType === 'HdDvd';
    if (mediaSource.SupportsDirectPlay || isFolderRip) {
      if (mediaSource.IsRemote && !appHost.supports(AppFeature.RemoteVideo)) {
        return Promise.resolve(false);
      }
      if (mediaSource.Protocol === 'Http' && !mediaSource.RequiredHttpHeaders.length) {
        if (!mediaSource.SupportsDirectStream && !mediaSource.SupportsTranscoding) {
          return Promise.resolve(true);
        } else {
          return isHostReachable(mediaSource, apiClient);
        }
      }
    }
    return Promise.resolve(false);
  }
  let verdict = null;
  try {
    verdict = supportsDirectPlay(null, {}, ms);
  } catch (e) {
    verdict = e.message;
  }
  Promise.resolve(verdict).then(v =>
    eq("jellyfin-web's own supportsDirectPlay says yes without asking the network", v, true)
  );
}
{
  // live audio on this server: every track stays offered, and the playback says which one it's on
  const keep = h.rewritePlaybackInfo(piAnswer(), REC, 'blob:x', { keepTracks: true }).json.MediaSources[0];
  eq(
    'rewrite (live audio): every audio track stays an audio track, in place',
    keep.MediaStreams.map(s => s.Type),
    ['Video', 'Audio', 'Audio', 'Subtitle']
  );
  eq("rewrite (live audio): the copy's own track is the default without a pick", keep.DefaultAudioStreamIndex, 1);
  const onLive = h.rewritePlaybackInfo(piAnswer(), REC, 'blob:x', { keepTracks: true, audioIndex: 2 }).json
    .MediaSources[0];
  eq(
    "rewrite (live audio): a live pick is the playback's track; the copy's keeps the copy's codec",
    [onLive.DefaultAudioStreamIndex, onLive.MediaStreams[1].Codec, onLive.MediaStreams[2].Codec],
    [2, 'aac', 'aac']
  );
  const noLive = h.rewritePlaybackInfo(piAnswer(), REC, 'blob:x').json.MediaSources[0];
  eq(
    'rewrite (no live audio): the other tracks are retyped, as before',
    noLive.MediaStreams.map(s => s.Type),
    ['Video', 'Audio', 'Data', 'Subtitle']
  );
  const stale = h.rewritePlaybackInfo(piAnswer(), Object.assign({}, REC, { sourceSize: 1 }), 'blob:x');
  eq(
    'rewrite: a changed library file makes the copy stale and nothing is rewritten',
    [stale.used, stale.stale, stale.json.MediaSources[0].Protocol],
    [false, true, 'File']
  );
  const other = h.rewritePlaybackInfo(piAnswer(), Object.assign({}, REC, { msId: 'nope' }), 'blob:x');
  eq(
    'rewrite: no matching version → untouched',
    [other.used, other.json.MediaSources[0].Path],
    [false, '/media/WP Test C (2003).mkv']
  );
  const noAudio = h.rewritePlaybackInfo(piAnswer(), Object.assign({}, REC, { audio: null }), 'blob:x');
  eq(
    'rewrite: a copy with unknown audio keeps the track list',
    noAudio.json.MediaSources[0].MediaStreams.filter(s => s.Type === 'Audio').length,
    2
  );
}

// ---- small things ----
eq(
  'setParams replaces case-insensitively and appends missing ones',
  h.setParams('/v?deviceid=a&x=1', { DeviceId: 'b c', New: '1' }),
  '/v?DeviceId=b%20c&x=1&New=1'
);
eq('setParams on a URL without a query', h.setParams('/v', { a: 1 }), '/v?a=1');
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
// the details button never looks like jellyfin-web's own Download (file_download / get_app / download)
{
  const states = [['none'], ['downloading', 42], ['downloading', null], ['partial'], ['done'], ['stale']];
  const looks = states.map(([s, p]) => h.buttonLook(s, p));
  eq(
    'buttonLook: icons per state',
    looks.map(l => l.icon),
    ['download_for_offline', 'downloading', 'downloading', 'download_for_offline', 'offline_pin', 'sync_problem']
  );
  eq(
    'buttonLook: labels per state',
    looks.map(l => l.label),
    ['Party copy', 'Party copy 42%', 'Party copy …', 'Party copy · stopped', 'Party copy ✓', 'Party copy · outdated']
  );
  ok(
    "buttonLook: never Jellyfin's download icons",
    looks.every(l => ['file_download', 'get_app', 'download', 'download_done'].indexOf(l.icon) === -1)
  );
  eq(
    'buttonLook: the downloading tooltip carries the % (the label may be hidden)',
    [looks[1].title, looks[2].title],
    [
      'Party copy: downloading (42%) — click to see progress or stop it.',
      'Party copy: downloading — click to see progress or stop it.'
    ]
  );
  eq(
    'buttonLook: streaming only (the way back to the dialog)',
    [h.buttonLook('streamonly').icon, h.buttonLook('streamonly').label],
    ['cloud', 'Streaming only']
  );
  ok(
    'buttonLook: the tooltip says where the copy is NOT',
    /not in Downloads/.test(h.buttonLook('none').title) && /not in Downloads/.test(h.buttonLook('done').title)
  );
}
eq('parts are 32 MiB (a stop loses at most one)', h.PART, 32 * 1024 * 1024);

// ---- the server's one conversion slot ----
eq(
  'slotText: who, what, how long',
  h.slotText({ busy: true, user: 'alice', name: 'Dune', secs: 400 }),
  'alice is converting Dune right now (for 7 min). The server converts one movie at a time, so this one can start when theirs is done.'
);
eq(
  'slotText: just started',
  h.slotText({ busy: true, user: 'bob', name: 'Heat', secs: 20 }),
  'bob is converting Heat right now. The server converts one movie at a time, so this one can start when theirs is done.'
);

// ---- PartSink: a byte stream into committed parts (fake directory) ----
// ---- nextEpisodeOf: the shape of a real Shows/{id}/Episodes?StartItemId= answer (2026-10-16) ----
{
  const E5 = '237586e7ddb62718c7752808f1ec580a',
    E6 = '93762ed3aaaaaaaaaaaaaaaaaaaaaaaa';
  const ep = (Id, extra) => Object.assign({ Id, LocationType: 'FileSystem', MediaSources: [{ Id }] }, extra);
  const items = [ep(E5), ep(E6), ep('47a5575caaaaaaaaaaaaaaaaaaaaaaaa')];
  eq('nextEpisodeOf: the row after the current one', h.nextEpisodeOf(items, E5).Id, E6);
  eq("nextEpisodeOf: the current episode needn't be first", h.nextEpisodeOf([ep('x'), ...items], E5).Id, E6);
  eq(
    'nextEpisodeOf: skips a missing (virtual) and a file-less episode',
    h.nextEpisodeOf(
      [ep(E5), ep('v', { LocationType: 'Virtual', MediaSources: undefined }), ep('n', { MediaSources: [] }), ep(E6)],
      E5
    ).Id,
    E6
  );
  eq("nextEpisodeOf: the series' last episode has none", h.nextEpisodeOf([ep(E5)], E5), null);
  eq('nextEpisodeOf: an answer without the current episode', h.nextEpisodeOf([ep(E6)], E5), null);
  eq(
    "nextEpisodeOf: Jellyfin's ids may come in upper case",
    h.nextEpisodeOf([ep(E5.toUpperCase()), ep(E6)], E5).Id,
    E6
  );
  const E7 = '47a5575caaaaaaaaaaaaaaaaaaaaaaaa',
    ids = l => l.map(e => e.Id);
  eq('nextEpisodesOf: the next two', ids(h.nextEpisodesOf(items, E5, 2)), [E6, E7]);
  eq('nextEpisodesOf: fewer when the series ends', ids(h.nextEpisodesOf(items, E5, 5)), [E6, E7]);
  eq('nextEpisodesOf: inclusive starts at the episode itself (Next Up)', ids(h.nextEpisodesOf(items, E5, 2, true)), [
    E5,
    E6
  ]);
  eq(
    'nextEpisodesOf: skips missing episodes on the way',
    ids(
      h.nextEpisodesOf(
        [ep(E5), ep('v', { LocationType: 'Virtual' }), ep(E6), ep('n', { MediaSources: [] }), ep(E7)],
        E5,
        2
      )
    ),
    [E6, E7]
  );
}

// ---- copyMeta / groupCopies: what a copy is, and the copies list ----
{
  const ep = (id, series, s, e, title, bytes, extra) =>
    Object.assign(
      {
        itemId: id,
        name: series + ' — ' + title,
        type: 'Episode',
        seriesId: 'sid-' + series,
        series,
        season: s,
        episode: e,
        title,
        bytes,
        dir: series + ' - S0' + s + 'E0' + e + ' - ' + title + ' [' + id.slice(0, 8) + ']'
      },
      extra
    );
  const mv = (id, name, bytes) => ({ itemId: id, name, type: 'Movie', bytes, dir: name + ' [' + id.slice(0, 8) + ']' });
  // copies saved before records carried a type: only the folder says what they are
  const oldEp = {
    itemId: 'aaaa1111',
    name: 'Show: The Return — Pilot',
    bytes: 5,
    dir: 'Show The Return - S01E01 - Pilot [aaaa1111]'
  };
  const oldMovie = { itemId: 'bbbb2222', name: 'Heat', bytes: 9, dir: 'Heat (1995) [bbbb2222]' };
  eq('copyMeta: an episode record', h.copyMeta(ep('c1', 'X', 1, 2, 'Two', 1)), {
    kind: 'episode',
    seriesId: 'sid-X',
    series: 'X',
    season: 1,
    episode: 2,
    title: 'Two'
  });
  eq('copyMeta: an old record, from its folder', h.copyMeta(oldEp), {
    kind: 'episode',
    seriesId: null,
    series: 'Show The Return',
    season: 1,
    episode: 1,
    title: 'Pilot'
  });
  eq('copyMeta: an old movie stays a movie', h.copyMeta(oldMovie).kind, 'movie');
  eq(
    'copyMeta: a movie named like an episode folder is still a movie when its record says so',
    h.copyMeta(Object.assign(mv('m9', 'X', 1), { dir: 'X - S01E01 - Y [m9aaaaaa]' })).kind,
    'movie'
  );
  eq(
    'copyMeta: a non-episode type is a movie (never swept as an episode)',
    h.copyMeta({ type: 'Video', name: 'Home', dir: 'A - S01E01 - B [abcdef12]' }).kind,
    'movie'
  );
  const g = h.groupCopies([
    ep('c3', 'Show: The Return', 2, 1, 'Again', 30),
    mv('m1', 'Zodiac', 100),
    ep('c2', 'Show: The Return', 1, 3, 'Three', 20),
    oldEp,
    oldMovie,
    ep('d1', 'Andor', 1, 1, 'Kassa', 7)
  ]);
  eq(
    'groupCopies: movies by name',
    g.movies.map(r => r.name),
    ['Heat', 'Zodiac']
  );
  eq(
    'groupCopies: series by name, an old record joins its series by the folder-safe name',
    g.series.map(s => [s.name, s.count, s.bytes]),
    [
      ['Andor', 1, 7],
      ['Show: The Return', 3, 55]
    ]
  );
  eq(
    'groupCopies: seasons in order, episodes in order',
    g.series[1].seasons.map(s => [s.season, s.bytes, s.rows.map(r => r.episode)]),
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
  const o = { clean: true, graceMs: 6e5, movieMs: 0 };
  eq('dueForDrop: an episode off screen past the grace', h.dueForDrop(epi, now, o), true);
  eq('dueForDrop: not within the grace', h.dueForDrop(Object.assign({}, epi, { seen: now - 1e5 }), now, o), false);
  eq('dueForDrop: episodes kept with clean off', h.dueForDrop(epi, now, Object.assign({}, o, { clean: false })), false);
  eq('dueForDrop: movies kept by default (movieMs 0), however long ago', h.dueForDrop(mov, now, o), false);
  eq('dueForDrop: a movie past its days', h.dueForDrop(mov, now, Object.assign({}, o, { movieMs: 864e5 })), true);
  eq('dueForDrop: a movie within them', h.dueForDrop(mov, now, Object.assign({}, o, { movieMs: 7 * 864e5 })), false);
  eq(
    'dueForDrop: the grace never applies to a movie',
    h.dueForDrop(Object.assign({}, mov, { seen: now - 7e5 }), now, Object.assign({}, o, { movieMs: 864e5 })),
    false
  );
  eq('dueForDrop: nothing unwatched goes', h.dueForDrop({ type: 'Episode' }, now, o), false);
  eq(
    'dueForDrop: a party room still on it keeps it',
    h.dueForDrop(Object.assign({ itemId: 'e1' }, epi), now, Object.assign({}, o, { roomItems: { e1: true } })),
    false
  );
  eq(
    'dueForDrop: a room on something else does not',
    h.dueForDrop(Object.assign({ itemId: 'e1' }, epi), now, Object.assign({}, o, { roomItems: { e2: true } })),
    true
  );
  eq(
    'dueForDrop: an outdated copy goes even with a room on it',
    h.dueForDrop(
      { itemId: 'e1', stale: true, staleAt: now - h.STALE_MS },
      now,
      Object.assign({}, o, { roomItems: { e1: true } })
    ),
    true
  );
  eq(
    'slotSrc: the token goes, the rest stays',
    h.slotSrc('/videos/x/stream.mp4?DeviceId=d&api_key=SECRET&Tag=t'),
    '/videos/x/stream.mp4?DeviceId=d&Tag=t'
  );
  eq('slotSrc: last or only', [h.slotSrc('/v?a=1&ApiKey=S'), h.slotSrc('/v?api_key=S')], ['/v?a=1', '/v']);
  eq(
    'dueForDrop: an outdated copy goes STALE_MS after it was found out',
    h.dueForDrop({ stale: true, staleAt: now - h.STALE_MS }, now, o),
    true
  );
  eq('dueForDrop: not before', h.dueForDrop({ stale: true, staleAt: now - h.STALE_MS + 1000 }, now, o), false);
  eq(
    'dueForDrop: an outdated movie goes too, even with movies kept',
    h.dueForDrop({ type: 'Movie', stale: true, staleAt: now - h.STALE_MS }, now, o),
    true
  );
  eq(
    'dueForDrop: outdated with no date yet (loadIndex dates it) stays',
    h.dueForDrop({ stale: true, watched: 1 }, now, o),
    false
  );
}

// ---- streamFollows: a series streamed in a party is followed (downloaded ahead while idle) ----
{
  const ep = { Type: 'Episode', SeriesId: 's1' };
  eq('streamFollows: an episode, its series not followed yet', h.streamFollows(ep, undefined), true);
  eq('streamFollows: already followed: again (its time moves on)', h.streamFollows(ep, { at: 1 }), true);
  eq(
    'streamFollows: not a series whose copies were deleted all at once',
    h.streamFollows(ep, { at: 1, off: true }),
    false
  );
  eq(
    'streamFollows: a movie, an episode without a series, nothing',
    [h.streamFollows({ Type: 'Movie' }), h.streamFollows({ Type: 'Episode' }), h.streamFollows(null)],
    [false, false, false]
  );
}

// ---- downloading alongside a stream: shareGate / sharePace / shareBudget ----
{
  const P = { calmMs: 60000, tailS: 3, startS: 400, stopS: 240, fallS: 45, frac: 0.5, floorBps: 5e5, maxBps: 1e7 };
  const s = o => Object.assign({ ahead: 600, toEnd: 900, calmMs: 1e6, fall: 0, sharing: false }, o);
  eq(
    'shareGate: settling after a start, stall or seek: no, whatever the bank',
    h.shareGate(s({ calmMs: 59000, toEnd: 0 }), P),
    { go: false, why: 'settling' }
  );
  eq(
    'shareGate: the rest of the item is in the bank: tail (full speed), even under the floor',
    h.shareGate(s({ ahead: 100, toEnd: 2 }), P),
    { go: true, mode: 'tail' }
  );
  eq('shareGate: a deep bank mid-item: mid', h.shareGate(s({}), P), { go: true, mode: 'mid' });
  eq('shareGate: under startS: not started', h.shareGate(s({ ahead: 399 }), P), { go: false, why: 'thin' });
  eq('shareGate: started, between stopS and startS: keeps going', h.shareGate(s({ ahead: 300, sharing: true }), P), {
    go: true,
    mode: 'mid'
  });
  eq('shareGate: started, under stopS: stops', h.shareGate(s({ ahead: 239, sharing: true }), P), {
    go: false,
    why: 'low'
  });
  eq(
    "shareGate: stopS sits above abr-lite's aheadMax (150 s): it never steps down because of a share",
    P.stopS > require('../../web/abr-lite.js').P.aheadMax,
    true
  );
  eq('shareGate: the bank keeps falling: stops', h.shareGate(s({ fall: 46, sharing: true }), P), {
    go: false,
    why: 'falling'
  });
  eq(
    'shareGate: unknown duration (Infinity to the end), no bank: no',
    h.shareGate(s({ ahead: 0, toEnd: Infinity }), P),
    { go: false, why: 'thin' }
  );
  eq('sharePace: half the pipe less the stream', h.sharePace(3e6, 0.72e6, P), 0.78e6);
  eq('sharePace: a thin pipe: the floor', h.sharePace(1.2e6, 1e6, P), 5e5);
  eq('sharePace: a fat pipe: the cap', h.sharePace(100e6, 1e6, P), 1e7);
  eq(
    'sharePace: unknown pipe or content rate: the floor',
    [h.sharePace(null, 1e6, P), h.sharePace(3e6, null, P)],
    [5e5, 5e5]
  );
  // bob's numbers: 24-min episodes (1452 s), a 600 s bank, a 500 MB copy; mid starts with ~1300 s left
  const o = (tail, mid) => ({ capS: 600, startS: 400, calmS: 60, tailBps: tail, midBps: mid });
  const mb = x => (x === null ? null : Math.round(x / 1e6));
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

// ---- mergeIndex: two tabs, one index file ----
{
  const J = JSON.stringify,
    rec = (id, extra) => Object.assign({ itemId: id, bytes: 1 }, extra);
  const a = rec('a'),
    b = rec('b'),
    c = rec('c');
  const base = { a: J(a), b: J(b), c: J(c) };
  // this tab: changed a, deleted b, added n; the file: another tab added x, deleted c, changed b
  const mem = {
    copies: { a: Object.assign({}, a, { watched: 5 }), c: rec('c'), n: rec('n') },
    done: { e1: 10 },
    follow: { s1: { name: 'S', at: 3 } }
  };
  const disk = {
    copies: { a: rec('a', { bytes: 9 }), b: rec('b', { seen: 2 }), x: rec('x') },
    done: { e1: 4, e2: 8 },
    follow: { s1: { name: 'S', at: 7 }, s2: { name: 'T', at: 1 } }
  };
  const m = h.mergeIndex(disk, mem, base);
  eq(
    "mergeIndex: this tab's change wins; its deletion stays deleted; its addition kept",
    [m.copies.a.watched, 'b' in m.copies, !!m.copies.n],
    [5, false, true]
  );
  eq(
    "mergeIndex: another tab's addition kept, its deletion of a copy unchanged here applied",
    [!!m.copies.x, 'c' in m.copies],
    [true, false]
  );
  eq(
    'mergeIndex: done and follow keep the latest of both',
    [m.done, m.follow],
    [
      { e1: 10, e2: 8 },
      { s1: { name: 'S', at: 7 }, s2: { name: 'T', at: 1 } }
    ]
  );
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
  eq("mergeIndex: unchanged here, changed there → the file's", theirs.copies.a.seen, 99);
  eq(
    'mergeIndex: an empty file loses nothing this tab has',
    Object.keys(h.mergeIndex(null, { copies: { n: rec('n') } }, {}).copies),
    ['n']
  );
  // an entry is never removed, only overtaken: an unfollow here, a tombstone cleared here
  const un = h.mergeIndex(
    { copies: {}, follow: { s1: { name: 'S', at: 5 } }, done: { e1: 4 } },
    { copies: {}, follow: { s1: { name: 'S', at: 9, off: true } }, done: { e1: -8 } },
    {}
  );
  eq('mergeIndex: an unfollow made here survives a save over a file that still follows the series', un.follow.s1, {
    name: 'S',
    at: 9,
    off: true
  });
  eq("mergeIndex: a tombstone cleared here (a newer -when) beats the file's older one", un.done.e1, -8);
  eq(
    'mergeIndex: ...and a newer tombstone there beats an older clearing here',
    h.mergeIndex({ copies: {}, done: { e1: 12 } }, { copies: {}, done: { e1: -8 } }, {}).done.e1,
    12
  );
  // movies in pieces (idx.rolls, local-copy-roll.js): the same rules, their own base keys, apart from copies
  const r1 = { itemId: 'm1', parts: { 0: 5 } },
    r2 = { itemId: 'm2', parts: {} };
  const rb = { a: J(a), 'roll:m1': J(r1), 'roll:m2': J(r2) };
  const rm = h.mergeIndex(
    { copies: { a: rec('a') }, rolls: { m1: r1, m2: Object.assign({}, r2, { parts: { 3: 7 } }) } },
    { copies: { a: rec('a') }, rolls: { m1: Object.assign({}, r1, { parts: { 0: 5, 1: 5 } }) } },
    rb
  );
  eq(
    "mergeIndex: rolls -- this tab's part kept, its deletion of one stays deleted",
    [rm.rolls.m1.parts, 'm2' in rm.rolls],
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
    Object.keys(h.mergeIndex({ copies: {}, rolls: { m9: r2 } }, { copies: {}, rolls: {} }, {}).rolls),
    ['m9']
  );
  eq(
    'mergeIndex: an index from before rolls (none) is fine',
    h.mergeIndex({ copies: {} }, { copies: {} }, {}).rolls,
    {}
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
    "audioTracks: Jellyfin index -> the file's audio position (ffmpeg 0:a:n), past an external subtitle",
    tr.map(t => [t.index, t.lang, t.pos]),
    [
      [2, 'eng', 0],
      [3, 'jpn', 1]
    ]
  );
  eq('pickAudio: a remembered language picks its track', h.pickAudio(tr, 'jpn'), 3);
  eq('pickAudio: a language the episode lacks picks nothing (the server decides)', h.pickAudio(tr, 'fre'), null);
  eq('pickAudio: nothing remembered', h.pickAudio(tr, ''), null);
  eq(
    'trackName: the language in words, not a title that comes first',
    [h.trackName(tr[1]), h.trackName({ title: 'Surround - English - Dolby Digital - 5.1', lang: 'eng' })],
    ['Japanese', 'English']
  );
  eq(
    "trackName: no language: the label's first part",
    h.trackName({ title: 'Commentary - AAC - Stereo', lang: '' }),
    'Commentary'
  );
  const ext = h.audioTracks({
    MediaStreams: [
      { Index: 0, Type: 'Audio', Language: 'eng', IsExternal: true },
      { Index: 1, Type: 'Audio', Language: 'jpn' }
    ]
  });
  eq(
    'audioTracks: an external audio file has no place in the file',
    ext.map(t => t.pos),
    [-1, 0]
  );
  eq('pickAudio: never an external track', h.pickAudio(ext, 'eng'), null);
  // the show's sound over a copy: the original's track in it, unless the copy already has it
  const own = { index: 2, lang: 'eng' };
  eq(
    'showTrack: the show in Japanese over an English copy: the Japanese track, at its place in the file',
    (t => [t.index, t.pos])(h.showTrack(tr, 'jpn', own)),
    [3, 1]
  );
  eq("showTrack: the copy already has the show's sound", h.showTrack(tr, 'eng', own), null);
  eq(
    'showTrack: nothing set, or "undetermined"',
    [h.showTrack(tr, '', own), h.showTrack(tr, 'und', own)],
    [null, null]
  );
  eq("showTrack: an episode without that language plays its copy's own", h.showTrack(tr, 'fre', own), null);
  eq(
    "showTrack: never an external file (it isn't in the original)",
    h.showTrack(ext, 'eng', { index: 1, lang: 'jpn' }),
    null
  );
}
// ---- showLangs: the languages a show's episodes have sound in ----
{
  const ep = (...langs) => ({
    MediaStreams: [{ Index: 0, Type: 'Video' }].concat(
      langs.map((l, i) => ({ Index: i + 1, Type: 'Audio', Language: l }))
    )
  });
  const eps = [
    ep('jpn', 'eng'),
    ep('jpn', 'eng'),
    ep('jpn'),
    ep('jpn', 'jpn'),
    ep('und'),
    ep(),
    { LocationType: 'Virtual', MediaStreams: [] },
    { Name: 'not scanned yet' },
    {
      MediaStreams: [
        { Index: 0, Type: 'Audio', Language: 'fre', IsExternal: true },
        { Index: 1, Type: 'Audio', Language: 'jpn' }
      ]
    }
  ];
  eq(
    'showLangs: per language, how many episodes have it (once per episode), most first; und, empty, external, missing and unscanned skipped',
    h.showLangs(eps),
    {
      total: 7,
      langs: [
        { lang: 'jpn', n: 5 },
        { lang: 'eng', n: 2 }
      ]
    }
  );
  eq(
    'showLangs: a tie goes by code',
    h.showLangs([ep('jpn'), ep('eng')]).langs.map(l => l.lang),
    ['eng', 'jpn']
  );
  eq('showLangs: no episodes', h.showLangs(undefined), { total: 0, langs: [] });
  eq(
    "showLook: the series page button names the show's sound",
    [h.showLook('jpn').label, h.showLook('').label, h.showLook('und').label],
    ['Party copies · Japanese', 'Party copies', 'Party copies']
  );
}

// ---- watchedEnough: Jellyfin's "played" line ----
eq('watchedEnough: past 90% of a 24-min episode', h.watchedEnough(1310, 1452, 0.9), true);
eq('watchedEnough: just short of it', h.watchedEnough(1300, 1452, 0.9), false);
eq('watchedEnough: no duration known yet', h.watchedEnough(50, 0, 0.9), false);
eq('watchedEnough: NaN duration (metadata not loaded)', h.watchedEnough(50, NaN, 0.9), false);

function fakeDir() {
  const files = {},
    log = [];
  return {
    files,
    log,
    getFileHandle(name) {
      return Promise.resolve({
        createWritable() {
          const chunks = [];
          return Promise.resolve({
            write(b) {
              chunks.push(b);
              return Promise.resolve();
            },
            close() {
              return Promise.all(chunks.map(c => c.arrayBuffer())).then(bufs => {
                files[name] = Buffer.concat(bufs.map(x => Buffer.from(x)));
                log.push('close ' + name);
              });
            },
            abort() {
              log.push('abort ' + name);
              return Promise.resolve();
            }
          });
        }
      });
    }
  };
}

// ---- the details-page button: icon only when its label overflows a fixed-width row ----
{
  // fake elements: [left, width] boxes; widths measured as Finimalism renders them (273 px row)
  const box = (left, width) => ({
    getBoundingClientRect: () => ({ left, width, right: left + width }),
    offsetWidth: width
  });
  const row = (kids, w) =>
    Object.assign(box(63, w || 273), { clientWidth: w || 273, children: kids.map(k => box(k[0], k[1])) });
  ok(
    "rowOverflows: the theme's own buttons fit",
    !h.rowOverflows(
      row([
        [63, 93],
        [191, 25],
        [251, 25],
        [311, 25]
      ])
    )
  );
  ok(
    'rowOverflows: a hidden button (0 wide) never counts',
    !h.rowOverflows(
      row([
        [63, 93],
        [0, 0],
        [900, 0],
        [311, 25]
      ])
    )
  );
  ok(
    'rowOverflows: the series label pushes ⋯ past the edge',
    h.rowOverflows(
      row([
        [63, 93],
        [156, 25],
        [182, 178],
        [360, 25],
        [385, 25],
        [411, 25]
      ])
    )
  );
  ok(
    'rowOverflows: subpixel rounding is not overflow',
    !h.rowOverflows(
      row([
        [63, 93],
        [311.5, 25.4]
      ])
    )
  );

  // fitButton: the label drives the row's layout, so this fake row overflows only while it shows
  const lbl = { textContent: 'Party copies · Japanese' };
  const cls = new Set(),
    attrs = {};
  let measured = 0;
  const b = {
    querySelector: () => lbl,
    classList: { add: c => cls.add(c), remove: c => cls.delete(c) },
    getAttribute: k => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => {
      attrs[k] = v;
    },
    offsetWidth: 178
  };
  const r = {
    clientWidth: 273,
    children: [b],
    getBoundingClientRect: () => {
      measured++;
      return { right: 336 };
    }
  };
  b.getBoundingClientRect = () => {
    const w = cls.has('wp-lc-compact') ? 25 : lbl.textContent.length * 8;
    return { left: 182, width: w, right: 182 + w };
  };
  h.fitButton(r, b);
  ok('fitButton: a label that overflows → icon only', cls.has('wp-lc-compact'));
  h.fitButton(r, b);
  eq('fitButton: unchanged label and row → not measured again', measured, 1);
  lbl.textContent = 'Party copy';
  h.fitButton(r, b);
  ok('fitButton: a label that fits shows again', !cls.has('wp-lc-compact'));
  r.clientWidth = 200;
  lbl.textContent = 'Party copies · Japanese';
  h.fitButton(r, b);
  ok('fitButton: re-measured after the row changes', cls.has('wp-lc-compact') && measured === 3);
}
(async () => {
  const dir = fakeDir(),
    rec = { parts: [], bytes: 0 },
    commits = [];
  const sink = new h.PartSink(
    dir,
    rec,
    () => {
      commits.push(rec.bytes);
    },
    10
  );
  const src = Buffer.from(Array.from({ length: 37 }, (_, i) => i));
  for (const [a, b] of [
    [0, 4],
    [4, 15],
    [15, 16],
    [16, 37]
  ])
    await sink.push(new Uint8Array(src.subarray(a, b)));
  eq('PartSink: in flight before the end', sink.bytes(), 37);
  await sink.end();
  eq('PartSink: full parts plus the tail', rec.parts, [10, 10, 10, 7]);
  eq(
    'PartSink: every byte, in order, across part boundaries',
    Buffer.concat(
      Object.keys(dir.files)
        .sort()
        .map(k => dir.files[k])
    ).equals(src),
    true
  );
  eq('PartSink: onCommit after each part, with the bytes recorded', commits, [10, 20, 30, 37]);
  const dir2 = fakeDir(),
    rec2 = { parts: [], bytes: 0 };
  const s2 = new h.PartSink(dir2, rec2, () => {}, 10);
  await s2.push(new Uint8Array(13));
  await s2.flush();
  await s2.abort();
  eq(
    'PartSink: an abort keeps the committed parts and discards the open one',
    [rec2.parts, dir2.log],
    [[10], ['close part-000.bin', 'abort part-001.bin']]
  );
  // a cut that can resume keeps what came down (2026-11-09): flushed and buffered bytes become a short part
  const dirK = fakeDir(),
    recK = { parts: [], bytes: 0 },
    kept = [];
  const sK = new h.PartSink(
    dirK,
    recK,
    () => {
      kept.push(recK.bytes);
    },
    10
  );
  await sK.push(new Uint8Array(13));
  await sK.flush();
  await sK.push(new Uint8Array(2)); // buffered, not yet written
  await sK.keep();
  eq(
    'PartSink: keep commits the open part, short, so a resume starts after it',
    [recK.parts, recK.bytes, kept, dirK.log],
    [[10, 5], 15, [10, 15], ['close part-000.bin', 'close part-001.bin']]
  );
  const dirE = fakeDir(),
    recE = { parts: [], bytes: 0 };
  const sE = new h.PartSink(dirE, recE, () => {}, 10);
  await sE.keep();
  eq('PartSink: keep with nothing open is nothing', [recE.parts, dirE.log], [[], []]);
  const dir3 = fakeDir(),
    rec3 = { parts: [], bytes: 0 };
  const s3 = new h.PartSink(dir3, rec3, () => {}, 10);
  await s3.push(new Uint8Array(20));
  await s3.end();
  eq('PartSink: an exact multiple leaves no empty tail part', rec3.parts, [10, 10]);
  // ---- reloadFree: a dead tab's slot booking is freed by the reloaded page, once ----
  {
    const rec = { itemId: 'x', lease: 'abcdefghijklmnopqrstuvwx' };
    eq('reloadFree: the booking to free', h.reloadFree(rec), {
      op: 'free',
      lease: 'abcdefghijklmnopqrstuvwx',
      outcome: 'stopped',
      why: 'page reloaded'
    });
    eq('reloadFree clears it from the record', 'lease' in rec, false);
    eq('reloadFree: nothing to free a second time', h.reloadFree(rec), null);
    eq('reloadFree: a record that never booked', h.reloadFree({ itemId: 'y' }), null);
    eq('reloadFree: junk booking', h.reloadFree({ lease: 7 }), null);
    eq('reloadFree: no record', h.reloadFree(undefined), null);
  }
  // ---- liveLeadFor: the next live start asks for sound as far ahead as the last answer took ----
  {
    eq('liveLeadFor: a quick answer keeps the 0.5 s floor', h.liveLeadFor(0.1), 0.5);
    eq('liveLeadFor: a 2 s answer leads 3.2 s, so the next one lands in time', h.liveLeadFor(2), 3.2);
    eq('liveLeadFor: capped at 6 s', h.liveLeadFor(30), 6);
    eq(
      'liveLeadFor: junk is the floor',
      [h.liveLeadFor(NaN), h.liveLeadFor(-1), h.liveLeadFor(undefined)],
      [0.5, 0.5, 0.5]
    );
  }
  // ---- the copy check's deadline counts only time the tab is in front (2026-11-08: a hidden tab
  // that never played media never loads one, so every check in a background tab failed) ----
  {
    const timers = [];
    const tm = {
      set: (f, n) => {
        const t = { f, n, live: true };
        timers.push(t);
        return t;
      },
      clear: t => {
        t.live = false;
      }
    };
    const fire = () => {
      const t = timers.filter(x => x.live).pop();
      t.live = false;
      t.f();
    };
    const live = () => timers.filter(x => x.live).length;
    const doc = {
      hidden: false,
      ls: [],
      addEventListener(n, f) {
        this.ls.push(f);
      },
      removeEventListener(n, f) {
        this.ls = this.ls.filter(x => x !== f);
      },
      show(h) {
        this.hidden = h;
        this.ls.slice().forEach(f => f());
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
    eq('visibleDeadline: armed for the full time', [live(), timers[0].n], [1, 30000]);
    fire();
    eq('visibleDeadline: runs out in front: late at once', [late, waits, doc.ls.length], [1, 0, 0]);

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
    eq(
      'visibleDeadline: runs out hidden: waits for the tab, not late',
      [late, waits, live(), doc.ls.length],
      [0, 1, 0, 1]
    );
    doc.show(true);
    eq('visibleDeadline: still hidden (another visibilitychange): still waiting', [late, live()], [0, 0]);
    doc.show(false);
    eq(
      'visibleDeadline: shown: a fresh full deadline',
      [late, live(), timers[timers.length - 1].n, doc.ls.length],
      [0, 1, 30000, 0]
    );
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
    eq(
      'visibleDeadline: cancelled while waiting: nothing re-arms, listener gone',
      [late, live(), doc.ls.length],
      [0, 0, 0]
    );
    timers.length = 0;
    doc.hidden = false;
    const cancel2 = h.visibleDeadline(doc, 30000, () => late++, null, tm);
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
    eq('canResume: an original', h.canResume(orig), true);
    eq('canResume: a conversion from the server cache (it has a ver)', h.canResume(conv), true);
    eq('canResume: a conversion straight from Jellyfin', h.canResume({ kind: 'convert', bytes: 5 }), false);
    eq(
      'retryWait: 3 s more each try, then give up after RETRY_TRIES',
      [1, 2, h.RETRY_TRIES, h.RETRY_TRIES + 1].map(h.retryWait),
      [3000, 6000, Math.min(3000 * h.RETRY_TRIES, 30000), -1]
    );
    const ce = c => {
      const e = new Error(c);
      e.code = c;
      return e;
    };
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
      [
        h.cutKind({ name: 'NotReadableError', code: 0 }, 'write'),
        h.cutKind({ name: 'Unknown Error!', code: 0 }, 'body')
      ],
      ['write/NotReadableError', 'body/UnknownError']
    );
    eq(
      "connKind: a new connection, a reused one, and an entry that doesn't say",
      [
        h.connKind({ connectStart: 12.5, connectEnd: 80.1 }),
        h.connKind({ connectStart: 12.5, connectEnd: 12.5 }),
        h.connKind({ connectStart: 0, connectEnd: 0 }),
        h.connKind(null),
        h.connKind({})
      ],
      ['n', 'r', '', '', '']
    );
    eq(
      'cutsNote: seconds in, seconds it ran, kind, MB saved, flags',
      h.cutsNote([
        { t: 23400, ran: 19200, got: 11.26e6, kind: 'body', hidden: true, conn: 'n' },
        { t: 50000, ran: 2100, got: 0, kind: 'connect', offline: true, net: true, conn: 'x' },
        { t: 61000, ran: 45000, got: 3e5, kind: 'stall', conn: '' }
      ]),
      '23+19:body:11.3:hn;50+2:connect:0:oex;61+45:stall:0.3:'
    );
    eq('cutsNote: none', [h.cutsNote([]), h.cutsNote(null)], ['', '']);
    {
      const worst = [];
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
    eq(
      "connKind: the telemetry probe's copy agrees",
      [
        { connectStart: 1, connectEnd: 9 },
        { connectStart: 4, connectEnd: 4 },
        { connectStart: 0, connectEnd: 0 },
        null
      ].map(require('../../web/stall-telemetry.js').connKind),
      [
        { connectStart: 1, connectEnd: 9 },
        { connectStart: 4, connectEnd: 4 },
        { connectStart: 0, connectEnd: 0 },
        null
      ].map(h.connKind)
    );
    eq('canResume: nothing', h.canResume(null), false);
    const plan = { how: 'convert', msId: 'm1' };
    eq('keepPartial: the same file again', h.keepPartial(conv, plan, 'abc123'), true);
    eq('keepPartial: the cache fetched it again (new ver): start over', h.keepPartial(conv, plan, 'zzz999'), false);
    eq('keepPartial: no cache this time', h.keepPartial(conv, plan, null), false);
    eq('keepPartial: another source', h.keepPartial(conv, { how: 'convert', msId: 'm2' }, 'abc123'), false);
    eq('keepPartial: now an original', h.keepPartial(conv, { how: 'original', msId: 'm1' }, 'abc123'), false);
    eq('keepPartial: an original, as before', h.keepPartial(orig, { how: 'original', msId: 'm1' }, null), true);
    eq(
      'keepPartial: stale, complete or empty: no',
      [
        h.keepPartial(Object.assign({}, conv, { stale: true }), plan, 'abc123'),
        h.keepPartial(Object.assign({}, conv, { complete: true }), plan, 'abc123'),
        h.keepPartial(Object.assign({}, conv, { bytes: 0 }), plan, 'abc123')
      ],
      [false, false, false]
    );
    // a hidden tab's copy check on the server's word (2026-11-09: the queue waited behind it for the tab)
    const have = Object.assign({}, conv, { bytes: 5000 }),
      ix = { ok: true, done: true, ver: 'abc123', init: 1355, bad: null, whole: true, secs: 1440.2, size: 5000 };
    const said = o => h.cacheVouches(Object.assign({}, ix, o), have, 1440);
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
        h.cacheVouches(ix, Object.assign({}, orig, { bytes: 5000 }), 1440),
        h.cacheVouches(Object.assign({}, ix, { size: 0 }), Object.assign({}, have, { bytes: 0 }), 1440)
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
    eq('fetchFrom: nothing yet', h.fetchFrom(Object.assign({}, conv, { bytes: 0 }), U, 'abc123'), { url: U, from: 0 });
  }
  // each booking a play session of its own (2026-11-25: one reusing a stopped one's got its dying file)
  {
    const plan = {
      how: 'convert',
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
    const orig = { how: 'original', url: '/Items/x/Download' };
    h.freshSession(orig);
    eq('freshSession: an original has none', orig.url, '/Items/x/Download');
  }
  // open() twice for one movie (a fill ahead, then Play): both get the session's API
  {
    const vm = require('vm');
    const ix = {
      ok: true,
      ver: 'v1',
      init: 100,
      frags: [[100, 10, 0, 1000]],
      from: 0,
      end: 1e9,
      size: 1e9,
      done: false
    };
    const LC = {
      BASE: '',
      bookSlot: job => {
        job.file = 't'.repeat(20);
        job.ver = 'v1';
        return Promise.resolve();
      },
      callOn: () => false,
      emit() {},
      err: c => Object.assign(new Error(c), { code: c }),
      explain: String,
      fmtBytes: String,
      freeSpace: () => Promise.resolve(null),
      budget: () => 1e10,
      getItem: () => Promise.resolve({ Type: 'Movie', RunTimeTicks: 1e10, Name: 'M', Id: 'a'.repeat(32) }),
      getPlan: () => Promise.resolve({ how: 'convert', cap: null }),
      itemName: i => i.Name,
      paceRate: () => 1,
      partSize: () => 32 * 1048576,
      playCopies: () => true,
      releaseSlot() {},
      resolved: v => Promise.resolve(v),
      rollDir: i => i.Name,
      root: () =>
        Promise.resolve({ getDirectoryHandle: () => Promise.resolve({}), removeEntry: () => Promise.resolve() }),
      saveIndex() {},
      st: { enabled: true, idx: { rolls: {}, copies: {} } },
      streamOnly: () => false,
      toast() {},
      usedBytes: () => 0
    };
    vm.runInNewContext(require('fs').readFileSync(__dirname + '/../../web/local-copy-roll.js', 'utf8'), {
      window: { __wpLocalCopyApp: LC },
      navigator: {},
      setTimeout: () => 0,
      setInterval: () => 0,
      clearInterval() {},
      clearTimeout() {},
      console,
      Promise,
      fetch: () => Promise.resolve({ status: 200, json: () => Promise.resolve(ix) }),
      Blob: function () {},
      AbortController,
      performance: { now: () => 0 }
    });
    const id = 'a'.repeat(32),
      fill = LC.rollOpen(id, { pos: 0 }),
      play = LC.rollOpen(id, { play: true, pos: 0 });
    const got = await Promise.all([fill, play]);
    eq(
      'rollOpen: Play over a fill ahead gets the same API',
      [typeof got[1].loaders, typeof got[1].close, got[0] === got[1]],
      ['function', 'function', true]
    );
    // why open() gave the player nothing (LC.rollWhy, the room's play row), each exit
    eq('rollWhy: a session given: none', LC.rollWhy, '');
    eq("rollYield: the player's movie stays", LC.rollYield(), false);
    const open = async over => {
      const fresh = Object.assign({}, LC, over),
        s = fresh.st;
      vm.runInNewContext(require('fs').readFileSync(__dirname + '/../../web/local-copy-roll.js', 'utf8'), {
        window: { __wpLocalCopyApp: fresh },
        navigator: {},
        setTimeout: () => 0,
        setInterval: () => 0,
        clearInterval() {},
        clearTimeout() {},
        console,
        Promise,
        fetch: () => Promise.resolve({ status: 200, json: () => Promise.resolve(ix) }),
        Blob: function () {},
        AbortController,
        performance: { now: () => 0 }
      });
      fresh.st = s;
      return fresh;
    };
    const why = async (over, st) => {
      const x = await open(
        Object.assign({ st: Object.assign({}, LC.st, { idx: { rolls: {}, copies: {} } }, st) }, over)
      );
      x.rollWhy = "previous item's";
      const got2 = await x.rollOpen(id, { play: true, pos: 0 });
      return [got2 === null, x.rollWhy];
    };
    const thrown = code => () => Promise.reject(LC.err(code));
    eq('rollWhy: plays as is', await why({ getPlan: () => Promise.resolve({ how: 'original' }) }), [true, 'as-is']);
    eq('rollWhy: slot busy', await why({ bookSlot: thrown('slot') }), [true, 'slot-busy']);
    eq('rollWhy: slot down', await why({ bookSlot: thrown('slotdown') }), [true, 'slot-error']);
    eq('rollWhy: no cache', await why({ bookSlot: () => Promise.resolve() }), [true, 'no-cache']);
    eq('rollWhy: anything else', await why({ getPlan: thrown('http500') }), [true, 'error']);
    eq('rollWhy: off', await why({}, { enabled: false }), [true, 'off']);
    eq('rollWhy: no index yet', await why({}, { idx: null }), [true, 'not-ready']);
    eq('rollWhy: streaming only', await why({ streamOnly: () => true }), [true, 'streaming-only']);
    eq('rollWhy: play off', await why({ playCopies: () => false }), [true, 'play-off']);
    {
      const x = await open({ st: Object.assign({}, LC.st, { idx: { rolls: {}, copies: {} } }) });
      await x.rollOpen(id, { play: true, pos: 0 });
      eq(
        'rollWhy: another movie is playing in pieces',
        [await x.rollOpen('b'.repeat(32), { play: true, pos: 0 }), x.rollWhy],
        [null, 'roll-busy']
      );
      x.rollWhy = 'kept';
      await x.rollOpen('b'.repeat(32), { pos: 0 });
      eq('rollWhy: a fill ahead never writes it', x.rollWhy, 'kept');
    }
    // not at the conversion yet: the player's wait runs out
    {
      const realNow = Date.now,
        t0 = realNow();
      const late = Object.assign({}, ix, { frags: [], done: false });
      const x = await open({ st: Object.assign({}, LC.st, { idx: { rolls: {}, copies: {} } }) });
      const freed = [],
        lingers = [];
      x.bookSlot = job => {
        job.file = 't'.repeat(20);
        job.ver = 'v1';
        job.lease = 'L1';
        return Promise.resolve();
      };
      x.releaseSlot = (job, how) => {
        freed.push(how);
      };
      vm.runInNewContext(require('fs').readFileSync(__dirname + '/../../web/local-copy-roll.js', 'utf8'), {
        window: { __wpLocalCopyApp: x },
        navigator: {},
        setTimeout: (f, ms) => {
          if (ms <= 1000) setImmediate(f);
          return 0;
        },
        setInterval: (f, ms) => {
          if (ms === 15000) lingers.push(f);
          return 0;
        }, // (frontWait's 1 s steps at once; the open's own deadline and the index's, both longer than its whole wait, never)
        clearInterval() {},
        clearTimeout() {},
        console,
        Promise,
        fetch: () => Promise.resolve({ status: 200, json: () => Promise.resolve(late) }),
        Blob: function () {},
        AbortController,
        performance: { now: () => 0 },
        Date: { now: () => realNow() + (realNow() - t0) * 1000 }
      });
      eq(
        'rollWhy: not converted that far',
        [await x.rollOpen(id, { play: true, pos: 0 }), x.rollWhy],
        [null, 'not-converted']
      );
      eq(
        '...the booking is kept: the conversion goes on for the download (2026-11-25: it was stopped)',
        [freed, lingers.length],
        [[], 1]
      );
    }
    // a step of the player's open that went quiet (2026-11-10 review): the player isn't held, nor the session left open
    {
      const x = await open({
        st: Object.assign({}, LC.st, { idx: { rolls: {}, copies: {} } }),
        getPlan: () => new Promise(() => {})
      });
      vm.runInNewContext(require('fs').readFileSync(__dirname + '/../../web/local-copy-roll.js', 'utf8'), {
        window: { __wpLocalCopyApp: x },
        navigator: {},
        setTimeout: (f, ms) => {
          if (ms >= 30000) setImmediate(f);
          return 0;
        },
        setInterval: () => 0,
        clearInterval() {},
        clearTimeout() {},
        console,
        Promise,
        fetch: () => Promise.resolve({ status: 200, json: () => Promise.resolve(ix) }),
        Blob: function () {},
        AbortController,
        performance: { now: () => 0 }
      });
      eq(
        'rollOpen: a quiet step: the movie streams',
        [await x.rollOpen(id, { play: true, pos: 0 }), x.rollWhy],
        [null, 'slow']
      );
      eq(
        "rollOpen: and the next movie isn't held off as busy",
        [await x.rollOpen('b'.repeat(32), { play: true, pos: 0 }), x.rollWhy],
        [null, 'slow']
      );
    }
    // an episode due and a movie filling ahead: it stops only once the server holds the whole conversion
    {
      const x = await open({ st: Object.assign({}, LC.st, { idx: { rolls: {}, copies: {} } }) });
      const fill = await x.rollOpen(id, { pos: 0 });
      eq(
        'rollYield: still converting (the slot is taken anyway, and the parts would go)',
        [x.rollYield(), fill.done()],
        [false, false]
      );
      const done = await open({ st: Object.assign({}, LC.st, { idx: { rolls: {}, copies: {} } }) });
      vm.runInNewContext(require('fs').readFileSync(__dirname + '/../../web/local-copy-roll.js', 'utf8'), {
        window: { __wpLocalCopyApp: done },
        navigator: {},
        setTimeout: () => 0,
        setInterval: () => 0,
        clearInterval() {},
        clearTimeout() {},
        console,
        Promise,
        fetch: () =>
          Promise.resolve({ status: 200, json: () => Promise.resolve(Object.assign({}, ix, { done: true })) }),
        Blob: function () {},
        AbortController,
        performance: { now: () => 0 }
      });
      const f2 = await done.rollOpen(id, { pos: 0 });
      eq('rollYield: converted: it stops, once', [f2.done(), done.rollYield(), done.rollYield()], [true, true, false]);
      eq('rollYield: nothing open', x.rollYield !== undefined, true);
    }
  }
  // ---- the room's player: what plays, and why not (pure) ----
  {
    const base = { enabled: true, idx: true, rec: { complete: true } };
    const why = o => h.copyWhy(Object.assign({}, base, o));
    const none = { rec: undefined };
    eq('copyWhy: a whole copy', why({}), '');
    eq(
      'copyWhy: config not answered / copies off / index unread',
      [why({ enabled: null }), why({ enabled: false }), why({ idx: false })],
      ['not-ready', 'off', 'not-ready']
    );
    eq(
      "copyWhy: this viewer's settings",
      [why({ streamOnly: true }), why({ playOff: true })],
      ['streaming-only', 'play-off']
    );
    eq('copyWhy: no copy', [why(none), why({ rec: undefined, listed: true })], ['not-listed', 'queued']);
    eq(
      'copyWhy: deleted here, tried out',
      [why({ rec: undefined, listed: true, deleted: true }), why({ rec: undefined, listed: true, gaveUp: true })],
      ['deleted-here', 'gave-up']
    );
    eq(
      'copyWhy: part of one',
      [
        why({ rec: { complete: false }, listed: true }),
        why({ rec: { complete: false }, downloading: true }),
        why({ rec: undefined, downloading: true })
      ],
      ['partial', 'downloading', 'downloading']
    );
    eq('copyWhy: outdated', why({ rec: { complete: true, stale: true } }), 'stale');
    eq("copyWhy: what's whole isn't downloading", why({ downloading: true }), '');
    const rec = { msId: 'AB', sourceSize: 100 };
    eq(
      'sourceDiff: the same',
      [
        h.sourceDiff(rec, { Id: 'ab', Size: 100 }),
        h.sourceDiff(rec, { Id: 'AB' }),
        h.sourceDiff({ msId: 'ab' }, { Id: 'ab', Size: 7 })
      ],
      ['', '', '']
    );
    eq('sourceDiff: the file changed', h.sourceDiff(rec, { Id: 'ab', Size: 101 }), 'size');
    eq('sourceDiff: another source', h.sourceDiff(rec, { Id: 'cd', Size: 101 }), 'id');
    const ms = { DefaultAudioStreamIndex: 1 },
      own = { audio: { index: 2 } };
    eq(
      "soundFits: the copy's own track, not Jellyfin's default",
      [h.soundFits(own, ms, 2), h.soundFits(own, ms, 1)],
      [true, false]
    );
    eq(
      'soundFits: none asked for',
      [h.soundFits(own, ms, null), h.soundFits(own, ms, undefined), h.soundFits(own, ms, -1)],
      [true, true, true]
    );
    eq(
      "soundFits: a copy that doesn't say: the default",
      [h.soundFits({}, ms, 1), h.soundFits({}, ms, 2)],
      [true, false]
    );
    eq(
      'copyGone',
      [
        h.copyGone({ code: 'damaged' }),
        h.copyGone({ name: 'NotFoundError' }),
        h.copyGone({ code: 'permission' }),
        h.copyGone({ name: 'NotReadableError' }),
        h.copyGone(null)
      ],
      [true, true, false, false, false]
    );
    const ep = i => ({ Id: 'e' + i }),
      wanted = x => x.Id !== 'done';
    eq('roomOrder: an episode to fetch goes before the movies', h.roomOrder([ep(1)], [{ Id: 'm' }], wanted), 'eps');
    eq(
      'roomOrder: nothing to fetch of them: the movies',
      h.roomOrder([{ Id: 'done' }], [{ Id: 'm' }], wanted),
      'movies'
    );
    eq('roomOrder: no episodes', h.roomOrder([], [{ Id: 'm' }], wanted), 'movies');
    eq('roomOrder: nothing', h.roomOrder([{ Id: 'done' }], [], wanted), '');
  }
  // ---- the real local-copy.js on a stub page: copyFor (implicit-state-machines #17), roomTick ----
  {
    const vm = require('vm');
    const XHR = function () {};
    XHR.prototype = { open() {}, send() {} };
    for (const k of ['responseText', 'response'])
      Object.defineProperty(XHR.prototype, k, {
        get() {
          return '';
        },
        configurable: true
      });
    function Media() {}
    Object.defineProperty(Media.prototype, 'muted', {
      get() {
        return false;
      },
      set() {},
      configurable: true
    });
    const bare = name => Object.assign(new Error(name), { name });
    const page = { mode: 'ok', so: false, size: 4, skew: 0, drive: null };
    const folder = {
      getFileHandle: () =>
        page.mode === 'busy'
          ? Promise.reject(bare('NotReadableError'))
          : page.mode === 'missing'
            ? Promise.reject(bare('NotFoundError'))
            : Promise.resolve({ getFile: () => Promise.resolve({ size: page.size }) })
    };
    folder.getDirectoryHandle = () => Promise.resolve(folder); // (root() gives this too: the store's folder)
    folder.removeEntry = () => (page.rm ? Promise.reject(bare(page.rm)) : Promise.resolve());
    const posts = [];
    const dir = {
      getDirectoryHandle: () => Promise.resolve(folder),
      getFileHandle: () => Promise.reject(bare('NotFoundError'))
    };
    const store = {};
    const win = {
      addEventListener() {},
      __WATCHPARTY_BASE: '',
      location: { href: 'http://x/', hash: '', pathname: '/room/x' },
      __wpNotice: { show() {} },
      __wpHost: {
        kind: 'room',
        streamOnly: () => page.so,
        group: () => null,
        apiClient: () => ({
          accessToken: () => 'tok',
          getCurrentUserId: () => 'u',
          deviceId: () => 'd',
          _currentUser: { Name: 'bob' },
          getItem: (u, id) => Promise.resolve({ Id: id, Type: 'Episode', Name: 'E' })
        })
      }
    };
    class Clock extends Date {
      static now() {
        return Date.now() + page.skew;
      }
    }
    vm.runInNewContext(require('fs').readFileSync(__dirname + '/../../web/local-copy.js', 'utf8'), {
      window: win,
      XMLHttpRequest: XHR,
      HTMLMediaElement: Media,
      console,
      Promise,
      Date: Clock,
      setTimeout: (f, ms) => {
        if (ms > 4000) return 0;
        const t = setTimeout(f, 1);
        t.unref();
        return t;
      },
      clearTimeout,
      setInterval: (f, ms) => {
        if (ms === 500) page.drive = f;
        return 0;
      },
      clearInterval() {},
      document: {
        readyState: 'complete',
        addEventListener() {},
        getElementById: () => ({}),
        createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
        head: { appendChild() {} },
        querySelector: () => null,
        querySelectorAll: () => [],
        body: { appendChild() {} },
        documentElement: {}
      },
      navigator: (page.nav = {
        storage: {
          getDirectory: () => (page.mode === 'noroot' ? Promise.reject(bare('SecurityError')) : Promise.resolve(dir))
        }
      }),
      localStorage: {
        getItem: k => (k in store ? store[k] : null),
        setItem: (k, v) => {
          store[k] = v;
        },
        removeItem: k => {
          delete store[k];
        }
      },
      fetch: (u, o) => {
        if (/\/telemetry$/.test(String(u))) posts.push(JSON.parse(o.body));
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ partyCopies: true }) });
      },
      location: win.location,
      URL: { createObjectURL: () => 'blob:copy', revokeObjectURL() {} },
      Blob: function () {},
      AbortController
    });
    await new Promise(d => setTimeout(d, 30));
    const st = win.__WP_LC_TEST__.st,
      lc = win.__wpLocalCopy,
      id = 'a'.repeat(32),
      MS = { Id: 'm1', Size: 100, DefaultAudioStreamIndex: 1 };
    const copy = o =>
      Object.assign(
        { itemId: id, msId: 'm1', sourceSize: 100, complete: true, parts: [4], dir: 'd', container: 'mp4', bytes: 4 },
        o
      );
    const fresh = rec => {
      st.enabled = true;
      st.job = null;
      st.urls = {};
      page.mode = 'ok';
      page.size = 4;
      page.so = false;
      delete store.wp_lc_play;
      st.idx = { v: 1, copies: rec ? { [id]: rec } : {}, done: {}, rolls: {} };
      lc.setRoomList([]);
    };
    const stale = () => !!(st.idx.copies[id] && st.idx.copies[id].stale);
    const ask = (ms, audio) => lc.copyFor(id, ms || MS, audio);

    fresh(copy());
    eq('copyFor: a whole copy', await ask(), { url: 'blob:copy', why: '', pct: 100, sound: null });
    eq('copyFor: it counts as on screen', [st.playing, stale()], [id, false]);
    // #17, the failures: a copy is lost only if it really is
    for (const [mode, gone] of [
      ['busy', false],
      ['noroot', false],
      ['missing', true]
    ]) {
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
    // #17, the library file: compared as the jellyfin-web path does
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
    st.idx.done[id] = 5;
    eq('copyFor: deleted here', (await ask()).why, 'deleted-here');
    fresh(copy({ complete: false, parts: [1], expected: 4 }));
    eq('copyFor: part of it, how much', await ask(), { url: null, why: 'partial', pct: 25 });
    st.job = { itemId: id, rec: { expected: 4 }, sink: { bytes: () => 2 } };
    eq('copyFor: downloading, how much', await ask(), { url: null, why: 'downloading', pct: 50 });
    fresh(copy({ stale: true }));
    eq('copyFor: outdated', (await ask()).why, 'stale');
    fresh(copy());
    page.so = true;
    eq('copyFor: Streaming only', (await ask()).why, 'streaming-only');
    page.so = false;
    store.wp_lc_play = 'stream';
    eq('copyFor: copies not played here', (await ask()).why, 'play-off');
    st.enabled = false;
    eq('copyFor: off', (await ask()).why, 'off');
    st.enabled = null;
    eq('copyFor: no answer yet', (await ask()).why, 'not-ready');
    fresh(copy());
    st.idx = null;
    eq('copyFor: no index', (await ask()).why, 'not-ready');
    // a decode error (room-player.js): it goes as an outdated copy does
    fresh(copy());
    lc.copyBad(id.toUpperCase());
    eq('copyBad: stale', stale(), true);
    lc.copyBad('b'.repeat(32));
    // a sound picked in the room becomes the show's
    const ms2 = {
      MediaStreams: [
        { Type: 'Audio', Index: 1, Language: 'eng' },
        { Type: 'Audio', Index: 2, Language: 'jpn' },
        { Type: 'Audio', Index: 3, Language: 'und' }
      ]
    };
    lc.soundPick('s1', ms2, 2);
    eq("soundPick: the show's language", store['wp_lc_lang:s1'], 'jpn');
    lc.soundPick('s1', ms2, 3);
    lc.soundPick('s1', ms2, 9);
    eq('soundPick: no language, no track: it stays', store['wp_lc_lang:s1'], 'jpn');
    eq('getItem: a queued id', (await lc.getItem(id.toUpperCase())).Type, 'Episode');
    // roomTick: the episodes on the list before its movies, through the real tick
    const LC = win.__wpLocalCopyApp,
      opened = [],
      mv = { Id: 'c'.repeat(32), Type: 'Movie', pos: 0 },
      ep = { Id: 'b'.repeat(32), Type: 'Episode', Name: 'E' };
    LC.rollPrefetch = m => {
      opened.push(m.Id);
      return true;
    };
    // (a download started here ends at once, on the stub: the job is seen as it starts)
    let job = null;
    const jobs = [];
    Object.defineProperty(st, 'job', {
      get: () => job,
      set: v => {
        job = v;
        if (v) jobs.push(v.itemId);
      }
    });
    const planned = (id2, how) => {
      st.plans[id2] = {
        how,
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
      page.skew += 60000;
      page.drive();
      for (let i = 0; i < 20; i++) await new Promise(d => setImmediate(d));
    };
    fresh();
    lc.setRoomList([mv, ep]);
    await tick();
    eq('roomTick: an episode first, the movie waits', [opened, jobs], [[], [ep.Id]]);
    fresh();
    st.idx.copies[ep.Id] = copy({ itemId: ep.Id });
    lc.setRoomList([mv, ep]);
    jobs.length = 0;
    await tick();
    eq('roomTick: the episodes here: the movie', [opened, jobs], [[mv.Id], []]);
    // a fill ahead under way: it stays while it can't yield, and an episode due stops it when it can
    opened.length = 0;
    fresh();
    LC.rollBusy = () => true;
    let yields = false,
      asked = 0;
    LC.rollYield = () => {
      asked++;
      return yields;
    };
    lc.setRoomList([mv, ep]);
    await tick();
    eq("roomTick: the fill can't stop yet", [asked, jobs], [1, []]);
    yields = true;
    await tick();
    eq('roomTick: it stopped: the episode comes', [asked, jobs], [2, [ep.Id]]);
    fresh();
    st.idx.copies[ep.Id] = copy({ itemId: ep.Id });
    asked = 0;
    await tick();
    eq("roomTick: no episode due: the fill isn't stopped", [asked, opened.length], [0, 0]);
    // ---- 2026-11-24: a room's movies: not held by Episodes ahead, whole where they play as they are ----
    LC.rollBusy = () => false;
    fresh();
    store.wp_lc_ahead = '0';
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
    st.idx.done[asIs.Id] = 5;
    lc.setRoomList([asIs]);
    await tick();
    eq("roomTick: one deleted here doesn't come back by itself", jobs, []);
    fresh();
    st.idx.copies[mv.Id] = copy({ itemId: mv.Id });
    opened.length = 0;
    lc.setRoomList([mv]);
    await tick();
    eq("roomTick: one saved whole isn't opened again", [opened, lc.nowState().why], [[], 'none']);
    planned(mv.Id, 'convert');
    LC.rollFilled = () => false;
    fresh();
    lc.setRoomList([mv]);
    eq('nowState: a movie in pieces not filled: Download now', lc.nowState().can, true);
    LC.rollFilled = () => true;
    eq('nowState: filled: none', lc.nowState().why, 'none');
    LC.rollFilled = () => false;
    LC.rollFill = () => ({ itemId: mv.Id, now: false });
    eq('nowState: filling ahead: can be made now', lc.nowState(), { can: true, why: 'downloading' });
    LC.rollFill = () => ({ itemId: mv.Id, now: true });
    eq('nowState: filling now', lc.nowState(), { can: false, why: 'downloading' });
    const nows = [];
    LC.rollFill = () => null;
    LC.rollNow = (m, pos) => {
      nows.push([m.Id, pos]);
      return Promise.resolve(null);
    };
    LC.parts = { roll: true };
    win.__wpHost.setStreamOnly = () => {};
    // the room's settings: the page's, when it says a key is the room's; another room's page has its own
    delete store.wp_lc_ahead;
    const rooms = { A: {}, B: {} };
    let now = 'A';
    const H = win.__wpHost;
    H.roomSetting = require('../../web/room.js').roomSetting;
    H.pref = (k, d) => (k in rooms[now] ? rooms[now][k] : d);
    H.setPref = (k, v) => {
      rooms[now][k] = v;
    };
    H.group = () => 'room:' + now;
    LC.setPref('wp_lc_ahead', '5');
    lc.setBudget(40);
    LC.setPref('wp_lc_quality', 'full');
    lc.setWhole(mv.Id, true);
    eq("room A's", [lc.aheadSet(), lc.budgetSet(), LC.quality(), lc.whole(mv.Id)], [5, 40, 'full', true]);
    now = 'B';
    eq(
      'room B has its own (the defaults); the storage is one for all',
      [lc.aheadSet(), lc.budgetSet(), LC.quality(), lc.whole(mv.Id)],
      [2, 40, 'small', false]
    );
    eq(
      "...and only the storage is the browser's",
      [store.wp_lc_ahead, store.wp_lc_budget_gb, store.wp_lc_quality],
      [undefined, '40', undefined]
    );
    // the storage: every room's copies count in it
    fresh(copy({ bytes: 100 }));
    st.idx.rolls.x = { itemId: 'x', parts: { 0: 7 }, init: 0 };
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
    eq(
      'storageRow: a folder: only the limit',
      h.storageRow({ quota: 1e9, usage: 1e9 }, 2e9, 5e9, 'folder').leftMb,
      3000
    );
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
    const est = (win.__est = { quota: 10e9, usage: 1e9 });
    page.nav.storage.estimate = () => Promise.resolve(est);
    const rows = () =>
      posts.filter(x => x.type === 'storage').map(x => [x.reason, x.quotaMb, x.usedMb, x.page, x.user]);
    await LC.storageReport('start');
    await LC.storageReport('used');
    eq('storage: at start; nothing moved, nothing more', rows(), [['start', 10000, 1000, 'room', 'bob']]);
    est.usage = 1.2e9;
    await LC.storageReport('used');
    page.skew += 2 * 3600000;
    await LC.storageReport('used');
    await LC.storageReport('full');
    await LC.storageReport('full');
    eq('storage: it moved; an hour on; full (once a minute)', rows().slice(1), [
      ['used', 10000, 1200, 'room', 'bob'],
      ['used', 10000, 1200, 'room', 'bob'],
      ['full', 10000, 1200, 'room', 'bob']
    ]);
    delete page.nav.storage.estimate;
    // a movie taken as a whole copy from its pieces plays its parts under their own names
    const asked2 = [],
      gf = folder.getFileHandle;
    folder.getFileHandle = n => {
      asked2.push(n);
      return gf(n);
    };
    fresh(copy({ pre: 'p', parts: [4, 4], bytes: 8 }));
    await ask();
    folder.getFileHandle = gf;
    eq('copyFor: a copy that came in pieces: its own part names', asked2, ['p0', 'p1']);
    eq(
      'rollDir: not the folder a whole copy of it kept',
      [
        LC.rollDir({ Id: id, Name: 'M', Type: 'Movie' }).indexOf('(in pieces) ') > 0,
        ((st.idx.copies[id].dir = LC.rollDir({ Id: id, Name: 'M', Type: 'Movie' })),
        LC.rollDir({ Id: id, Name: 'M', Type: 'Movie' }).indexOf('(in pieces 2) ') > 0)
      ],
      [true, true]
    );
    delete H.roomSetting;
    LC.rollBusy = LC.rollFill = LC.rollFilled = null;
    // ---- 2026-11-11: what stopped a download, and every delete, reach /telemetry ----
    fresh(copy());
    st.job = { itemId: id, ctrl: new AbortController() };
    LC.stop('stream');
    LC.stop();
    eq('stop: the cause is kept, the first one', [st.job.stopBy, st.job.ctrl.signal.aborted], ['stream', true]);
    st.job = { itemId: id, ctrl: new AbortController() };
    LC.stop();
    eq("stop: the copies dialog's Stop", st.job.stopBy, 'user');
    const settle = () => new Promise(d => setTimeout(d, 120));
    const events = () =>
      posts.filter(r => r.type === 'copyevent').map(r => [r.action, r.reason, r.itemId, r.mb, r.page, r.auto, r.user]);
    fresh(copy({ name: 'Show A S2E4', bytes: 385.9e6 }));
    posts.length = 0;
    await LC.removeMany([id]);
    await settle();
    eq('delete by hand: a copyevent row', events(), [['deleted', 'hand', id, 385.9, 'room', false, 'bob']]);
    fresh(copy({ name: 'Show A S2E4', bytes: 1e6 }));
    st.idx.copies['b'.repeat(32)] = copy({ itemId: 'b'.repeat(32), bytes: 2e6 });
    st.idx.follow = {};
    posts.length = 0;
    page.rm = 'NotAllowedError';
    await LC.removeMany([id, 'b'.repeat(32)], 's1');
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
    ok('...with why', /NotAllowedError/.test(posts.filter(r => r.type === 'copyevent')[0].detail || ''), posts[0]);
    fresh(copy({ name: 'Show A S2E4' }));
    posts.length = 0;
    page.rm = 'NotFoundError';
    await LC.removeMany([id]);
    await settle();
    page.rm = null;
    eq(
      'a copy already gone counts as deleted',
      events().map(e => e[0]),
      ['deleted']
    );
    fresh(copy({ name: 'Show A S2E4' }));
    posts.length = 0;
    LC.markWatched(id, true);
    LC.markWatched(id, false);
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
  if (failures) {
    console.error(failures + ' FAILED');
    process.exit(1);
  }
  console.log('all local-copy logic tests passed');
})();
