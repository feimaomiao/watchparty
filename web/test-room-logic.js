// Pure-helper tests for room.js (the party room page). Run: node web/test-room-logic.js
'use strict';
const r = require('./room.js');
const lc = require('./local-copy.js');
const tel = require('./stall-telemetry.js');
let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { failures++; console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
  else console.log(`ok  ${name}`);
}
const ranges = (rs) => ({ length: rs.length, start: (i) => rs[i][0], end: (i) => rs[i][1] });

// ---- the shared clock: the shortest round trip wins ----
eq('clock: best sample', r.clockOffset([{ c: 1000, s: 5100, r: 1200 }, { c: 2000, s: 6020, r: 2040 }, { c: 3000, s: 7000, r: 3300 }]),
   { offset: 4000, rtt: 40 });
eq('clock: none usable', r.clockOffset([{ c: 10, s: 0, r: 5 }]), null);
eq('clock: empty', r.clockOffset([]), null);

// ---- where the room is ----
const playing = { phase: 'playing', pos: 100, at: 50000 };
eq('target: before the start instant', r.targetPos(playing, 49000), 100);
eq('target: moving after it', r.targetPos(playing, 52500), 102.5);
eq('target: paused stays put', r.targetPos({ phase: 'paused', pos: 7, at: 0 }, 99999), 7);
eq('target: no timeline', r.targetPos(null, 1), 0);

// ---- drift: nudge the rate, seek when far ----
eq('drift: close enough', r.driftAction(0.03, 'hls'), { seek: false, rate: 1 });
eq('drift: ahead -> slower', r.driftAction(0.1, 'file'), { seek: false, rate: 0.95 });
eq('drift: behind -> faster', r.driftAction(-0.1, 'file'), { seek: false, rate: 1.05 });
eq('drift: capped at 8%', r.driftAction(0.9, 'file'), { seek: false, rate: 0.92 });
eq('drift: a file seeks past 1 s', r.driftAction(1.2, 'file'), { seek: true, rate: 1 });
eq('drift: HLS tolerates 2.5 s (a seek costs a segment)', r.driftAction(-2.0, 'hls'), { seek: false, rate: 1.08 });
eq('drift: HLS seeks past 2.5 s', r.driftAction(-2.6, 'hls'), { seek: true, rate: 1 });

// ---- ready for the start gate ----
eq('ready: a file is always', r.readyEnough(0, true), true);
eq('ready: a stream needs 2 s ahead', [r.readyEnough(1.9, false), r.readyEnough(2, false)], [false, true]);
eq('ready: the tail of an item needs only what is left', [r.readyEnough(0.8, false, 1), r.readyEnough(0.8, false, 3), r.readyEnough(0, false, 0.2)], [true, false, true]);
eq('reachable: never past the end', [r.reachable(130, 120), r.reachable(50, 120), r.reachable(130, 0)], [119.95, 50, 130]);
eq('ahead: inside', r.bufferAhead(ranges([[0, 30]]), 10), 20);
eq('ahead: copy agrees with stall-telemetry.js',
   [[0, 30], [40, 50]].map((x) => r.bufferAhead(ranges([[0, 30], [40, 50]]), x[0] + 5)),
   [[0, 30], [40, 50]].map((x) => tel.bufferAhead(ranges([[0, 30], [40, 50]]), x[0] + 5)));

// ---- a movie in pieces: seconds on disk, for call.js ----
eq('pieces: what is here, unbroken', r.piecesHere({ aheadS: 340, done: true }, 100, 7200), 340);
eq('pieces: still short of the end of a finished conversion', r.piecesHere({ aheadS: 30, done: true }, 7100, 7200), 30);
eq('pieces: all that is left is here -> the safe line', r.piecesHere({ aheadS: 30, done: true }, 7170, 7200), 120);
eq('pieces: rounded down a second short still counts', r.piecesHere({ aheadS: 29, done: true }, 7170, 7200), 120);
eq('pieces: still converting, the end of what is here is no end', r.piecesHere({ aheadS: 30, done: false }, 7170, 7200), 30);
eq('pieces: unknown end', r.piecesHere({ aheadS: 30, done: true }, 7170, 0), 30);
eq('pieces: no info yet', r.piecesHere(null, 0, 7200), 0);
eq('pieces: the line is call.js\'s', r.PIECES_SAFE_S, require('./call.js').PIECES_SAFE_S);

// ---- subtitles: who draws what ----
eq('subs: kinds', ['ass', 'SSA', 'PGSSUB', 'hdmv_pgs_subtitle', 'dvdsub', 'subrip', 'mov_text', 'vtt', 'eia_608'].map(r.subtitleKind),
   ['ass', 'ass', 'pgs', 'pgs', 'burn', 'text', 'text', 'text', null]);
const vtt = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.500 align:middle\n<i>Hello</i> &amp; welcome\n\n00:01:02.25 --> 00:01:04.000\nTwo\nlines\n\nbad --> cue\nnope\n';
const cues = r.parseVtt(vtt);
eq('vtt: parsed, tags and entities gone', cues, [{ start: 1, end: 3.5, text: 'Hello & welcome' }, { start: 62.25, end: 64, text: 'Two\nlines' }]);
eq('vtt: what shows when', [r.cuesAt(cues, 0.5), r.cuesAt(cues, 1), r.cuesAt(cues, 3.5), r.cuesAt(cues, 63)], ['', 'Hello & welcome', '', 'Two\nlines']);
eq('vtt: overlapping cues stack', r.cuesAt(r.parseVtt('WEBVTT\n\n00:00.000 --> 00:05.000\nA\n\n00:01.000 --> 00:02.000\nB\n'), 1.5), 'A\nB');
eq('vtt: hours', r.parseVtt('WEBVTT\n\n01:00:00.000 --> 01:00:01.000\nH\n')[0].start, 3600);

// ---- the device profile ----
const can = { hevc: true, vp9: true, av1: false, mkv: true };
eq('profile: fallbackProfile copy agrees with local-copy.js', r.fallbackProfile(can), lc.fallbackProfile(can));
const p = r.roomProfile(can, false, 8e6);
eq('profile: bitrate cap', [p.MaxStreamingBitrate, p.MaxStaticBitrate], [8e6, 8e6]);
eq('profile: HEVC stays in HLS', p.TranscodingProfiles[0].VideoCodec, 'h264,hevc,vp9');
eq('profile: after the browser refused HEVC, H.264 only', r.roomProfile(can, true).TranscodingProfiles[0].VideoCodec, 'h264');

// ---- the volume boost's soft clipper: linear below 0.6, bounded by ±1, odd ----
{
  const c = r.clipCurve(1.5, 4097), at = (x) => c[Math.round((x / 1.5 + 1) / 2 * 4096)];   // the curve at sound level x
  eq('clip: linear below 0.6', [at(0), at(0.3), at(-0.5)].map((x) => +x.toFixed(3)), [0, 0.3, -0.5]);
  eq('clip: peaks rounded, never past 1', [at(1.5) < 1, at(1.5) > 0.95, at(1) < 1, at(1) > 0.85], [true, true, true, true]);
  eq('clip: symmetric', +(at(1.2) + at(-1.2)).toFixed(6), 0);
}

// ---- subtitle sync (subsync.py's answers) ----
{
  // Show A's file: an external subtitle numbered first, then eng + jpn sound (production numbering)
  const showB = { MediaStreams: [{ Index: 0, Type: 'Subtitle', IsExternal: true }, { Index: 1, Type: 'Video' },
                               { Index: 2, Type: 'Audio', Language: 'eng' }, { Index: 3, Type: 'Audio', Language: 'jpn' },
                               { Index: 4, Type: 'Audio', Language: 'fre', IsExternal: true }, { Index: 5, Type: 'Audio', Language: 'ger' }] };
  eq('sync: the track\'s place among the file\'s sound streams', [2, 3, 4, 5, 9].map((i) => r.audioPos(showB, i)), [0, 1, -1, 2, -1]);
  eq('sync: audioPos copy agrees with local-copy.js', [2, 3, 4, 5].map((i) => r.audioPos(showB, i)),
     lc.audioTracks(showB).map((t) => t.pos));
  // the sign: ffsubsync's file (moved by x) shows what the original shows with the room's offset
  const srt = '﻿1\r\n00:00:10,000 --> 00:00:12,000\r\nHello\r\n\r\n2\r\n00:01:00,500 --> 00:01:02,000\r\nThere\r\n';
  const orig = r.parseVtt(srt);
  eq('sync: ffsubsync\'s SRT (BOM, CRLF, index lines) parses', orig, [{ start: 10, end: 12, text: 'Hello' }, { start: 60.5, end: 62, text: 'There' }]);
  for (const x of [-46.58, 2.5]) {
    const moved = orig.map((c) => ({ start: c.start + x, end: c.end + x, text: c.text }));
    const ts = [0, 9, 11, 12.5, 56, 59, 61, 63.5].map((t) => t + Math.max(0, x));
    eq('sync: the room\'s offset for a move of ' + x + ' s shows the same', ts.map((t) => r.cuesAt(orig, t + r.toRoomOffset(x))), ts.map((t) => r.cuesAt(moved, t)));
  }
  eq('sync: no -0', Object.is(r.toRoomOffset(0), 0), true);
  // what the timing row says
  const done = (offset, scale, key) => ({ state: 'done', offset, scale, key: key || 'k'.repeat(24), fmt: 'srt' });
  eq('sync view: nothing asked', r.syncView(null, 0, null, null), null);
  eq('sync view: checking', r.syncView({ state: 'running' }, 0, null, null).act, null);
  eq('sync view: failed says why', r.syncView({ state: 'failed', error: 'sound' }, 0, null, null).text, 'Couldn\'t check the subtitles against the sound (sound).');
  eq('sync view: late by the sound', r.syncView(done(-2.34, 1), 0, null, null), { text: 'The subtitles are 2.3 s late for this sound.', act: 'apply', hint: true });
  eq('sync view: counts the offset already set', r.syncView(done(-2.34, 1), 3, null, null).text, 'The subtitles are 0.7 s early for this sound.');
  eq('sync view: in step, nothing to do', r.syncView(done(-2.34, 1), 2.3, null, null), { text: 'In step with this sound.', act: null, hint: false });
  eq('sync view: in step after an Apply here: Undo', r.syncView(done(-2.34, 1), 2.34, null, 0).act, 'undo');
  eq('sync view: a drift wants the synced file', r.syncView(done(1.1, 1.0427), 0, null, null), { text: 'The subtitles drift against this sound (×1.043).', act: 'apply', hint: true });
  eq('sync view: the synced file playing: Undo', r.syncView(done(1.1, 1.0427), 0, 'k'.repeat(24), null), { text: 'Synced to this sound (they ran ×1.043).', act: 'undo', hint: false });
}

// ---- will Jellyfin's offer sound here (production 2026-10-31: an E-AC3 MKV offered for direct play) ----
const eac3 = { MediaStreams: [{ Index: 0, Type: 'Video', Codec: 'hevc' }, { Index: 1, Type: 'Audio', Codec: 'eac3', IsDefault: true }] };
const twoA = { MediaStreams: [{ Index: 1, Type: 'Audio', Codec: 'aac' }, { Index: 2, Type: 'Audio', Codec: 'ac3', IsDefault: true },
                              { Index: 3, Type: 'Audio', Codec: 'flac', IsExternal: true, IsDefault: true }] };
eq('sound: direct play of E-AC3 is silent', r.directSoundOk(eac3, p), false);
eq('sound: direct play plays the default track (AC3 here), not the first', r.directSoundOk(twoA, p), false);
eq('sound: direct play of AAC / Opus / no sound at all', [
  r.directSoundOk({ MediaStreams: [{ Index: 1, Type: 'Audio', Codec: 'AAC' }] }, p),
  r.directSoundOk({ MediaStreams: [{ Index: 1, Type: 'Audio', Codec: 'opus' }] }, p),
  r.directSoundOk({ MediaStreams: [{ Index: 0, Type: 'Video', Codec: 'h264' }] }, p)], [true, true, true]);
const tu = (q) => Object.assign({}, eac3, { TranscodingUrl: '/videos/x/master.m3u8?VideoCodec=h264&' + q + '&TranscodeReasons=AudioCodecNotSupported' });
eq('sound: a stream that makes AAC', r.streamSoundOk(tu('AudioCodec=aac&AudioStreamIndex=1'), p), true);
eq('sound: a stream that would copy the E-AC3', r.streamSoundOk(tu('AudioCodec=eac3,aac&AudioStreamIndex=1'), p), false);
eq('sound: a stream that would make E-AC3', r.streamSoundOk(tu('AudioCodec=eac3'), p), false);
eq('sound: copies a listed decodable source (AAC track 1 of twoA)',
   r.streamSoundOk(Object.assign({}, twoA, { TranscodingUrl: '/m.m3u8?AudioCodec=ac3%2Caac&AudioStreamIndex=1' }), p), true);
eq('sound: no AudioCodec in the URL: Jellyfin decides', r.streamSoundOk(Object.assign({}, eac3, { TranscodingUrl: '/m.m3u8?x=1' }), p), true);
eq('profile: subtitles as the room draws them', p.SubtitleProfiles.map((s) => s.Format + ':' + s.Method),
   ['vtt:External', 'ass:External', 'ssa:External', 'pgssub:External', 'dvdsub:Encode', 'dvbsub:Encode']);
eq('profile: no cap = 1e9', r.roomProfile(can, false).MaxStreamingBitrate, 1e9);
const fakeVideo = (yes) => ({ canPlayType: (t) => (yes.some((y) => t.indexOf(y) !== -1) ? 'probably' : '') });
eq('probe: canPlayType', r.probeCan(fakeVideo(['hvc1', 'matroska'])), { hevc: true, vp9: false, av1: false, mkv: true });

// ---- rooms and the page ----
const id = r.newRoomId(() => 0.5);
eq('room id: 10 unambiguous chars', [id.length, /^[a-km-np-z2-9]+$/.test(id)], [10, true]);
eq('room id: from the path', [r.roomIdFrom('/room/k3x9q2m7pa'), r.roomIdFrom('/watchparty/room/k3x9q2m7pa/'), r.roomIdFrom('/room'),
                              r.roomIdFrom('/room/AB'), r.roomIdFrom('/room/../x')], ['k3x9q2m7pa', 'k3x9q2m7pa', null, null, null]);
eq('time', [r.fmtTime(0), r.fmtTime(65.9), r.fmtTime(3725), r.fmtTime(-3)], ['0:00', '1:05', '1:02:05', '0:00']);
const tl = (o) => Object.assign({ item: 'a'.repeat(32), pos: 754, phase: 'paused', by: 'bob', byNick: 'Bob', why: 'pause' }, o);
eq('status: someone paused', r.statusLine(tl({}), 'alice'), 'Bob paused at 12:34');
eq('status: you', r.statusLine(tl({}), 'bob'), 'You paused at 12:34');
eq('status: buffering', r.statusLine(tl({ phase: 'waiting', why: 'buffering' }), 'alice'), 'Waiting for Bob (buffering)…');
eq('status: my own buffering', r.statusLine(tl({ phase: 'waiting', why: 'buffering' }), 'bob'), 'Waiting for your player to catch up…');
eq('status: start gate', r.statusLine(tl({ phase: 'starting' }), 'alice'), 'Starting when everyone is ready…');
eq('status: moved', r.statusLine(tl({ why: 'seek', pos: 60 }), 'alice'), 'Bob moved to 1:00');
eq('status: loaded paused', r.statusLine(tl({ why: 'load', by: 'alice' }), 'alice'), 'Paused at 12:34');
eq('status: ended', r.statusLine(tl({ why: 'ended' }), 'alice'), 'Finished.');
eq('status: playing says nothing', r.statusLine(tl({ phase: 'playing', why: 'play' }), 'alice'), '');
eq('status: nothing loaded', r.statusLine({ item: null, phase: 'idle' }, 'alice'), 'Nothing playing. Search above to start something.');

// ---- chat lines for the room's timeline ----
const n = (o, me, title) => r.timelineNote(tl(o), me || 'alice', title);
eq('note: pause', n({ why: 'pause' }).text, '⏸ Bob paused at 12:34');
eq('note: my own', n({ why: 'pause', by: 'alice', byNick: 'Ali' }).text, '⏸ You paused at 12:34');
eq('note: seek', n({ why: 'seek', pos: 90 }).text, '⏩ Bob jumped to 1:30');
eq('note: play from the top / resume', [n({ why: 'play', pos: 0 }).text, n({ why: 'play' }).text], ['▶ Bob started it', '▶ Bob resumed at 12:34']);
eq('note: buffering', [n({ why: 'buffering' }).text, n({ why: 'buffering', by: 'alice' }).text], ['⏳ Waiting for Bob (buffering)', '⏳ Waiting for you (buffering)']);
eq('note: a load waits for its title', [n({ why: 'load' }).text, n({ why: 'load' }).needsTitle, n({ why: 'load' }, 'alice', 'Airplane!').text],
   [null, true, '🎬 Bob put on Airplane!']);
eq('note: next', n({ why: 'next' }, 'alice', 'Show — S1E2 Two').text, '🎬 Next up: Show — S1E2 Two');
eq('note: the gate around one action is one line (same key)', n({ why: 'play', phase: 'starting' }).key, n({ why: 'play', phase: 'playing' }).key);
eq('note: nothing for resume / nothing loaded', [n({ why: 'resume' }).text, r.timelineNote({ item: null }, 'a').text], [null, null]);
eq('title', [r.itemTitle({ Type: 'Episode', SeriesName: 'Show A', ParentIndexNumber: 2, IndexNumber: 1, Name: 'Pilot' }), r.itemTitle({ Type: 'Movie', Name: 'Airplane!' }), r.itemTitle(null)],
   ['Show A — S2E1 Pilot', 'Airplane!', '']);

// ---- the room's shows: what downloads ----
const ep = (id, s, e) => ({ Id: id, ParentIndexNumber: s, IndexNumber: e, Name: 'N' + id });
eq('plan: every show\'s next episode first, then the seconds', r.downloadPlan([[ep('a1', 1, 1), ep('a2', 1, 2)], [ep('b1', 2, 4), ep('b2', 2, 5)], []], 2).map((x) => x.Id),
   ['a1', 'b1', 'a2', 'b2']);
eq('plan: n per show, no repeats', r.downloadPlan([[ep('a1'), ep('a2'), ep('a3')], [ep('a1')]], 1).map((x) => x.Id), ['a1']);
eq('plan: none', r.downloadPlan([], 3), []);
eq('episode label', [r.epLabel(ep('x', 2, 4)), r.epLabel(null)], ['S2E4 Nx', '']);
eq('badges', [{ state: 'done' }, { state: 'downloading', pct: 40 }, { state: 'downloading', pct: null }, { state: 'partial', pct: 12 }, { state: 'stale' }, { state: 'none' }, null].map(r.copyBadge),
   ['✓', '40%↓', '↓', '12%', '!', '·', '']);

// ---- the stream's speed (copies of abr-lite.js's) and the bar's download line ----
const abr = require('./abr-lite.js');
const smp = [{ t: 5, bps: 9e6 }, { t: 10, bps: 1e6, shared: true }, { t: 20, bps: 4e6 }, { t: 30, bps: 0.5e6, shared: true }];
eq('cleanBps copy agrees with abr-lite.js', [r.cleanBps(smp, 8), r.cleanBps(smp, 0), r.cleanBps(smp, 25)], [abr.cleanBps(smp, 8), abr.cleanBps(smp, 0), abr.cleanBps(smp, 25)]);
eq('median copy agrees with abr-lite.js', [[3, 1, 2], [], [5, 1]].map(r.median), [[3, 1, 2], [], [5, 1]].map(abr.median));
eq('download line', [r.dlText(null), r.dlText({ name: 'WP Show — S1E4 Four', pct: 37 }), r.dlText({ name: 'WP Show — S1E5', pct: null, share: true }), r.dlText({ name: 'Airplane!', pct: 3 })],
   ['', '↓ S1E4 37%', '↓ S1E5 (alongside)', '↓ Airplane! 3%']);

// ---- the homepage ----
eq('room from a pasted link', ['https://watchparty.x.ts.net/room/k3x9q2m7pa', 'http://h/wp/room/k3x9q2m7pa?item=1', ' k3x9q2m7pa ', 'room/AB', 'nonsense here', ''].map(r.roomIdFromLink),
   ['k3x9q2m7pa', 'k3x9q2m7pa', 'k3x9q2m7pa', null, null, null]);
eq('ago', [r.ago(30), r.ago(600), r.ago(3 * 3600), r.ago(5 * 86400)], ['just now', '10 min ago', '3 h ago', '5 days ago']);
const items = { m1: { Type: 'Movie', Name: 'Airplane!' } };
eq('card: people and what\'s on', r.cardLine({ people: ['alice', 'bob'], item: 'm1', phase: 'playing', active: 0 }, items, 100), 'alice, bob here · watching Airplane!');
eq('card: paused', r.cardLine({ people: ['alice'], item: 'm1', phase: 'paused', active: 0 }, items, 100), 'alice here · on Airplane!');
eq('card: empty', r.cardLine({ people: [], item: null, active: 1000 }, items, 1000 + 7200), 'Empty · used 2 h ago');

// ---- the room info view: pictures, facts, who's here (shapes from a real Jellyfin 10.11 item) ----
const sampleEp = { Id: 'e1', Type: 'Episode', Name: 'Chapter Three', ParentIndexNumber: 2, IndexNumber: 3, ProductionYear: 2017,
  OfficialRating: 'TV-MA', CommunityRating: 8.424, RunTimeTicks: 14520830000, Genres: ['Animation', 'Action', 'Adventure', 'Drama'],
  ImageTags: { Primary: 'p1' }, BackdropImageTags: [], ParentLogoItemId: 's1', ParentLogoImageTag: 'lg',
  ParentBackdropItemId: 's1', ParentBackdropImageTags: ['bd'], ParentThumbItemId: 's1', ParentThumbImageTag: 'th' };
eq('art: an episode takes its series\' logo and backdrop', r.infoArt(sampleEp), {
  backdrop: { id: 's1', type: 'Backdrop', tag: 'bd', index: 0 }, logo: { id: 's1', type: 'Logo', tag: 'lg', index: null },
  thumb: { id: 's1', type: 'Thumb', tag: 'th', index: null } });
eq('art: no backdrop anywhere: an episode\'s still', r.infoArt({ Id: 'e2', Type: 'Episode', ImageTags: { Primary: 'p' } }).backdrop,
  { id: 'e2', type: 'Primary', tag: 'p', index: null });
eq('art: a movie\'s poster is never its backdrop', r.infoArt({ Id: 'm', Type: 'Movie', ImageTags: { Primary: 'p' } }), { backdrop: null, logo: null, thumb: null });
eq('art: no thumb: the backdrop stands in', r.infoArt({ Id: 's', Type: 'Series', ImageTags: { Logo: 'l' }, BackdropImageTags: ['b'] }).thumb,
  { id: 's', type: 'Backdrop', tag: 'b', index: 0 });
eq('art: none for nothing', r.infoArt(null), { backdrop: null, logo: null, thumb: null });
eq('image url', r.imageUrl('https://jf', { id: 's1', type: 'Backdrop', tag: 'bd', index: 0 }, 1920),
  'https://jf/Items/s1/Images/Backdrop/0?tag=bd&maxWidth=1920&quality=85');
eq('image url: no index', r.imageUrl('https://jf', { id: 's1', type: 'Logo', tag: 'a b', index: null }, 800), 'https://jf/Items/s1/Images/Logo?tag=a%20b&maxWidth=800&quality=85');
eq('image url: none', r.imageUrl('https://jf', null, 800), null);
eq('runtime', [r.runtimeText(14520830000), r.runtimeText(67200000000), r.runtimeText(72000000000), r.runtimeText(0)], ['24 min', '1 h 52 min', '2 h', '']);
eq('meta: an episode', r.infoMeta(sampleEp).map((x) => x.t), ['2017', 'TV-MA', '★ 8.4', '24 min', 'Animation, Action, Adventure']);
eq('meta: an ended show\'s run, no runtime', r.infoMeta({ Type: 'Series', ProductionYear: 2013, Status: 'Ended', EndDate: '2022-04-04T07:00:00Z', RunTimeTicks: 1e10 }),
  [{ k: 'year', t: '2013–2022' }]);
eq('meta: a show still going', r.infoMeta({ Type: 'Series', ProductionYear: 2022, Status: 'Continuing' }), [{ k: 'year', t: '2022–' }]);
eq('meta: a one-year show', r.infoMeta({ Type: 'Series', ProductionYear: 2019, Status: 'Ended', EndDate: '2019-12-01' }), [{ k: 'year', t: '2019' }]);
eq('meta: a premiere date only', r.infoMeta({ Type: 'Movie', PremiereDate: '1980-07-02T00:00:00Z' }), [{ k: 'year', t: '1980' }]);
eq('episode place', [r.episodePlace(sampleEp), r.episodePlace({ Type: 'Episode', ParentIndexNumber: 0, IndexNumber: 2 }), r.episodePlace({ Type: 'Movie' })],
  ['Season 2, episode 3', 'Special 2', '']);
eq('here: alone', r.hereLine(['Alice'], 'Alice'), 'Just you here so far');
eq('here: two', r.hereLine(['Alice', 'Bob'], 'Alice'), 'You and Bob are here');
eq('here: three', r.hereLine(['Bob', 'Alice', 'Carol'], 'Alice'), 'You, Bob and Carol are here');
eq('here: four', r.hereLine(['Alice', 'Bob', 'Carol', 'Dan'], 'Alice'), 'You, Bob, Carol and Dan are here');
eq('here: a crowd', r.hereLine(['Alice', 'Bob', 'Carol', 'Dan', 'Eve'], 'Alice'), 'You, Bob, Carol and 2 others are here');
eq('here: before the names come', r.hereLine([], 'Alice'), 'Just you here so far');
eq('call line', [r.callLine([]), r.callLine(['Bob']), r.callLine(['Bob', 'Carol']), r.callLine(['Bob', 'Carol', 'Dan']), r.callLine(['Bob', 'Carol', 'Dan', 'Eve'])],
  ['', 'Bob is in a call', 'Bob and Carol are in a call', 'Bob, Carol and Dan are in a call', 'Bob, Carol and 2 others are in a call']);

// ---- Edit room's Save: only what the dialog changed, on the list as it is now ----
{
  const S1 = { series: 's1', next: 'e1' }, S2 = { series: 's2', next: 'x' }, M = { movie: 'm' };
  eq('mergeShows: added meanwhile survives a rename', r.mergeShows([S1], [S1], [S1, M]), [S1, M]);
  eq('mergeShows: moved on meanwhile survives a rename', r.mergeShows([S1], [S1], [{ series: 's1', next: 'e2' }]), [{ series: 's1', next: 'e2' }]);
  eq('mergeShows: a next changed here wins', r.mergeShows([S1], [{ series: 's1', next: 'e9' }], [{ series: 's1', next: 'e2' }]), [{ series: 's1', next: 'e9' }]);
  eq('mergeShows: taken off here stays off', r.mergeShows([S1, S2], [S2], [S1, S2]), [S2]);
  eq('mergeShows: taken off meanwhile stays off', r.mergeShows([S1, S2], [S1, S2], [S2]), [S2]);
  eq('mergeShows: added here', r.mergeShows([S1], [S1, M], [S1]), [S1, M]);
  eq('mergeShows: order here wins', r.mergeShows([S1, S2], [S2, S1], [S1, S2]), [S2, S1]);
  eq('mergeShows: a next nobody set', r.mergeShows([{ series: 's1' }], [{ series: 's1', next: null }], [{ series: 's1', next: 'e1' }]), [{ series: 's1', next: 'e1' }]);
  eq('mergeShows: a show id like a built-in', r.mergeShows([], [{ movie: 'constructor' }], []), [{ movie: 'constructor' }]);
}

// ---- room-sync.js itself, on a stub of the page: what the viewer's socket really carried ----
{
  const load = (over) => {
    const sent = [];
    const R = Object.assign({
      bufferAhead: r.bufferAhead, driftAction: r.driftAction, err: (c, m) => new Error(m), itemTitle: r.itemTitle, jf: () => Promise.resolve({}),
      msg() {}, reachable: r.reachable, readyEnough: r.readyEnough, sNow: () => 100000, status() {}, statusLine: r.statusLine,
      targetPos: r.targetPos, timelineNote: r.timelineNote, dropHeld: r.dropHeld, $: () => ({ hidden: true, textContent: '' }),
      renderBar() {}, ready() {}, duckLease() {}, up: true, send: (f) => { if (!R.up) return false; sent.push(f); return true; },
      sentReadyRev: -1, sentEndedRev: -1, waitOn: false, me: 'alice'
    }, over);
    global.window = { __wpRoomApp: R };
    delete require.cache[require.resolve('./room-sync.js')];
    require('./room-sync.js');
    delete global.window;
    return { R, sent };
  };
  const stalled = () => ({ currentTime: 50, duration: 100, readyState: 2, paused: false, buffered: ranges([]) });
  const TL = { item: 'i', phase: 'playing', pos: 0, at: 1000, rev: 7 };

  // #26: a frame the socket never carried latches nothing
  {
    const { R, sent } = load({ TL, P: { v: stalled(), meta: true, duration: 100 }, up: false });
    R.sendEnded();
    eq('#26: tl-ended that was not sent stays unsaid', [R.sentEndedRev, sent.length], [-1, 0]);
    R.up = true; R.sendEnded(); R.sendEnded();
    eq('#26: tl-ended goes once the socket is back, once', [R.sentEndedRev, sent.map((f) => f.type)], [7, ['tl-ended']]);
  }
  {
    const v = stalled(), { R, sent } = load({ TL, P: { v, meta: true, duration: 100 }, up: false });
    R.sayStalled(v);
    eq('#26: tl-wait on that was not sent does not latch', [R.waitOn, sent.length], [false, 0]);
    R.up = true; R.sayStalled(v); R.sayStalled(v);
    eq('#26: tl-wait on is sent once when it can be', [R.waitOn, sent], [true, [{ type: 'tl-wait', rev: 7, on: true }]]);
  }
  // #26: a new socket starts clean, and a viewer still stalled says so again
  {
    const v = stalled(), { R, sent } = load({ TL, P: { v, meta: true, duration: 100 }, waitOn: true, sentEndedRev: 7, sentReadyRev: 7 });
    R.rejoined();
    eq('#26: joined resets every latch', [R.waitOn, R.sentEndedRev, R.sentReadyRev], [false, -1, -1]);
    R.rewaitAt = 1; R.tick();
    eq('#26: still stalled after the reset, tl-wait on again', sent, [{ type: 'tl-wait', rev: 7, on: true }]);
    R.tick();
    eq('#26: once', sent.length, 1);
  }
  {
    const v = Object.assign(stalled(), { readyState: 4 }), { R, sent } = load({ TL, P: { v, meta: true, duration: 100 }, waitOn: true });
    R.rejoined(); R.rewaitAt = 1; R.tick();
    eq('#26: recovered meanwhile, nothing to say', sent, []);
  }
  {
    const { R, sent } = load({ TL, P: null });
    R.rejoined();
    eq('#26: no player at the reconnect, nothing to check later', [R.rewaitAt, sent], [0, []]);
  }
  // Keep watching: ▶ / the button release a drop's hold; a buffering wait still pauses
  {
    const held = { item: 'i', phase: 'waiting', why: 'dropped', pos: 5, rev: 3, by: 'bob', byNick: 'Bob' };
    const { R, sent } = load({ TL: held, P: null });
    R.togglePlay();
    eq('togglePlay: a dropped hold sends play', sent, [{ type: 'tl-cmd', op: 'play' }]);
    const b = load({ TL: Object.assign({}, held, { why: 'buffering' }), P: null });
    b.R.togglePlay();
    eq('togglePlay: buffering still pauses', b.sent, [{ type: 'tl-cmd', op: 'pause' }]);
  }
}
{
  eq('#23: host.pause covers a buffering wait', [r.hostPauses({ phase: 'playing' }), r.hostPauses({ phase: 'starting' }), r.hostPauses({ phase: 'waiting' }),
                                                 r.hostPauses({ phase: 'paused' }), r.hostPauses({ phase: 'loading' }), r.hostPauses(null)],
     [true, true, true, false, false, false]);
}

// ---- room settings (party.py's defaults, on the page) ----
{
  eq('dropPauseOn: absent means on', [r.dropPauseOn({}), r.dropPauseOn(null), r.dropPauseOn({ dropPause: true })], [true, true, true]);
  eq('dropPauseOn: stored only as false', r.dropPauseOn({ dropPause: false }), false);
  eq('duckSetting: absent means on at 12 dB', [r.duckSetting({}), r.duckSetting(null)], [{ on: true, db: 12 }, { on: true, db: 12 }]);
  eq('duckSetting: stored', r.duckSetting({ duck: { on: false, db: 20 } }), { on: false, db: 20 });
  eq('duckSetting: clamped to 3..30', [r.duckSetting({ duck: { on: true, db: 1 } }).db, r.duckSetting({ duck: { on: true, db: 99 } }).db], [3, 30]);
  eq('duckSetting: junk', [r.duckSetting({ duck: 'x' }), r.duckSetting({ duck: { db: 'x' } }), r.duckSetting({ duck: { on: 0, db: NaN } })],
     [{ on: true, db: 12 }, { on: true, db: 12 }, { on: true, db: 12 }]);
  eq('settingsEdit: nothing changed sends nothing', r.settingsEdit({}, { dropPause: true, duck: { on: true, db: 12 } }), {});
  eq('settingsEdit: only what the dialog changed', r.settingsEdit({ dropPause: false }, { dropPause: true, duck: { on: true, db: 15 } }),
     { dropPause: true, duck: { on: true, db: 15 } });
  eq('settingsEdit: the duck on its own', r.settingsEdit({ duck: { on: false, db: 20 } }, { dropPause: true, duck: { on: true, db: 20 } }), { duck: { on: true, db: 20 } });
}

// ---- a viewer who dropped ----
{
  const held = { item: 'i', phase: 'waiting', why: 'dropped', by: 'bob', byNick: 'Bob', pos: 61 };
  eq('dropHeld', [r.dropHeld(held), r.dropHeld(Object.assign({}, held, { why: 'buffering' })), r.dropHeld(Object.assign({}, held, { phase: 'starting' })), r.dropHeld(null)],
     [true, false, false, false]);
  eq('statusLine: who the room waits for', r.statusLine(held, 'alice'), 'Waiting for Bob to come back…');
  eq('statusLine: no nick', r.statusLine(Object.assign({}, held, { byNick: '' }), 'alice'), 'Waiting for bob to come back…');
  eq('statusLine: buffering is unchanged', r.statusLine(Object.assign({}, held, { why: 'buffering' }), 'alice'), 'Waiting for Bob (buffering)…');
  eq('timelineNote: a drop has a line', r.timelineNote(held, 'alice', '').text, '📡 Bob dropped');
  eq('timelineNote: yours too', r.timelineNote(held, 'bob', '').text, '📡 You dropped');
}

// ---- the duck: how far down, and the room's setting ----
const rnd4 = (x) => Math.round(x * 1e4) / 1e4;
eq('duckGain: no depth is the movie as it was', r.duckGain(0, 12), 1);
eq('duckGain: all the way down is the amount', [rnd4(r.duckGain(1, 12)), rnd4(r.duckGain(1, 20))], [0.2512, 0.1]);
eq('duckGain: linear in dB', rnd4(r.duckGain(0.5, 12)), rnd4(Math.pow(10, -6 / 20)));
eq('duckGain: NaN gives 1', [r.duckGain(NaN, 12), r.duckGain(1, NaN), r.duckGain(undefined, undefined)], [1, 1, 1]);
eq('duckGain: never above 1', [r.duckGain(-1, 12), r.duckGain(1, -12), r.duckGain(-1, -12)], [1, 1, 1]);
eq('duckGain: a depth past 1 is 1', r.duckGain(5, 12), r.duckGain(1, 12));
eq('duckSetting: absent is on at 12 dB', [r.duckSetting({}), r.duckSetting(null), r.duckSetting(undefined)], [{ on: true, db: 12 }, { on: true, db: 12 }, { on: true, db: 12 }]);
eq('duckSetting: the room\'s', r.duckSetting({ duck: { on: false, db: 20 } }), { on: false, db: 20 });
eq('duckSetting: clamped to 3..30', [r.duckSetting({ duck: { on: true, db: 1 } }).db, r.duckSetting({ duck: { on: true, db: 99 } }).db], [3, 30]);
eq('duckSetting: a bad amount is the default', r.duckSetting({ duck: { on: true, db: 'x' } }), { on: true, db: 12 });

if (failures) { console.error(failures + ' failure(s)'); process.exit(1); }
console.log('all room helper tests passed');
