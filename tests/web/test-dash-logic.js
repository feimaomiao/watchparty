// Pure-helper tests for dash-live.js (+ the two helpers it shares with its neighbours).
// Run: node tests/web/test-dash-logic.js
'use strict';
const d = require('../../web/dash-live.js');
const tel = require('../../web/stall-telemetry.js');
const ov = require('../../web/chat-overlay.js');
let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}

// formatting
eq('secs: under a minute', d.fmtSecs(12.4), '12 s');
eq('secs: minutes', d.fmtSecs(308), '5m08s');
eq('secs: null', d.fmtSecs(null), '–');
eq('mbps: mega', d.fmtMbps(5200000), '5.2 Mbps');
eq('mbps: kilo', d.fmtMbps(640000), '640 kbps');
eq('ms', d.fmtMs(97.6), '98 ms');
eq('rate: banking', d.fmtRate(21.87, 308), '21.9×');
eq('rate: full buffer is not starvation', d.fmtRate(0, 300), 'full');
eq('rate: zero with a thin buffer is a stall', d.fmtRate(0, 3), '0.0×');
eq('rate: negative is a flush', d.fmtRate(-105.64, 321), 'flush -105.6×');
eq('rate: null', d.fmtRate(null, 10), '–');

// path
eq('path: none', d.pathLabel(null), 'not a tailnet peer');
eq('path: direct LAN', d.pathLabel({ direct: true, curAddr: '192.0.2.10:41641' }), 'direct · LAN');
eq('path: direct WAN', d.pathLabel({ direct: true, curAddr: '73.1.2.3:41641' }), 'direct');
eq('path: relay', d.pathLabel({ direct: false, active: true, relay: 'nyc' }), 'relay nyc');
eq('path: idle', d.pathLabel({ direct: false, active: false, online: true }), 'idle');
eq('path: offline', d.pathLabel({ direct: false, active: false, online: false }), 'offline');

// play method mirrors jellyfin-web
const item = { Name: 'Red Listed', RunTimeTicks: 25860000000 };
eq(
  'method: transcode',
  d.methodLabel({
    NowPlayingItem: item,
    PlayState: { PlayMethod: 'Transcode' },
    TranscodingInfo: { VideoCodec: 'h264', IsVideoDirect: false, IsAudioDirect: false }
  }),
  'Transcode'
);
eq(
  'method: remux',
  d.methodLabel({
    NowPlayingItem: item,
    PlayState: { PlayMethod: 'DirectStream' },
    TranscodingInfo: { VideoCodec: 'h264', IsVideoDirect: true, IsAudioDirect: true }
  }),
  'Remux'
);
eq(
  'method: direct stream',
  d.methodLabel({
    NowPlayingItem: item,
    PlayState: { PlayMethod: 'Transcode' },
    TranscodingInfo: { VideoCodec: 'h264', IsVideoDirect: true, IsAudioDirect: false }
  }),
  'DirectStream'
);
eq(
  'method: direct play',
  d.methodLabel({ NowPlayingItem: item, PlayState: { PlayMethod: 'DirectPlay' } }),
  'DirectPlay'
);
eq('method: idle', d.methodLabel({ PlayState: { PlayMethod: 'DirectPlay' } }), '');

// bitrate precedence
eq(
  'bitrate: transcode wins',
  d.streamBitrate({ TranscodingInfo: { Bitrate: 3288730 }, NowPlayingItem: { MediaSources: [{ Bitrate: 9e6 }] } }),
  3288730
);
eq('bitrate: media source', d.streamBitrate({ NowPlayingItem: { MediaSources: [{ Bitrate: 9e6 }] } }), 9e6);
eq(
  'bitrate: stream sum',
  d.streamBitrate({ NowPlayingItem: { MediaStreams: [{ BitRate: 2e6 }, { BitRate: 192000 }, {}] } }),
  2192000
);
eq('bitrate: unknown', d.streamBitrate({ NowPlayingItem: {} }), null);

// item label (shared with stall-telemetry.js)
const ep = { Name: 'Pilot', SeriesName: 'The Mentalist', ParentIndexNumber: 5, IndexNumber: 1 };
eq('item: episode', d.itemLabel(ep), 'The Mentalist S05E01 Pilot');
eq('item: telemetry copy agrees', tel.itemLabel(ep), 'The Mentalist S05E01 Pilot');
eq('item: movie', d.itemLabel({ Name: 'Red Listed' }), 'Red Listed');
eq('item: null', d.itemLabel(null), '');

// route (shared with chat-overlay.js)
for (const [hash, want] of [
  ['#/dashboard', true],
  ['#/dashboard/', true],
  ['#/dashboard?x=1', true],
  ['#/dashboard/devices', false],
  ['#/home', false],
  ['', false],
  ['#/dashboardx', false]
]) {
  eq(`route ${JSON.stringify(hash)}`, d.isDashboardRoute(hash), want);
  eq(`overlay route ${JSON.stringify(hash)}`, ov.isDashboardRoute(hash), want);
}

// join: deviceId exact, user+ip fallback, unique-user fallback only when unambiguous
const sessA = {
  Id: 'a',
  DeviceId: 'dev-a',
  UserName: 'alice',
  RemoteEndPoint: '100.64.0.9',
  DeviceName: 'Chrome',
  Client: 'Jellyfin Web',
  NowPlayingItem: item,
  PlayState: { PlayMethod: 'Transcode', PositionTicks: 17828000000 },
  TranscodingInfo: { Bitrate: 3288730, VideoCodec: 'h264', IsVideoDirect: false, IsAudioDirect: false }
};
const sessB = {
  Id: 'b',
  DeviceId: 'dev-b',
  UserName: 'alice',
  RemoteEndPoint: 'fd7a::2',
  DeviceName: 'Chrome',
  Client: 'Jellyfin Web',
  NowPlayingItem: item,
  PlayState: { PlayMethod: 'DirectPlay' }
};
const sessIdle = { Id: 'c', DeviceId: 'dev-c', UserName: 'guest', RemoteEndPoint: '10.0.0.5', DeviceName: 'TV' };
const rowA = {
  key: 'd:dev-a',
  deviceId: 'dev-a',
  user: 'alice',
  ip: '100.64.0.9',
  ahead: 308.21,
  rate: 21.87,
  pos: 1782.8,
  paused: false,
  srcKind: 'mse-hls',
  probeMs: 98,
  stalls: 0,
  droppedFrames: 24,
  totalFrames: 8449,
  ageS: 4.2
};
const rowOld = {
  key: 'u:alice|fd7a::2',
  deviceId: '',
  user: 'alice',
  ip: 'fd7a::2',
  ahead: 2.1,
  rate: 0.6,
  paused: false,
  srcKind: 'progressive',
  stalls: 4,
  ageS: 12,
  lastStall: { hint: 'network-starved', ageS: 30 }
};
const live = {
  clients: [rowA, rowOld],
  peers: {
    '100.64.0.9': {
      host: 'laptop',
      txBps: 650000,
      rxBps: 3500,
      direct: true,
      curAddr: '192.0.2.10:41641',
      relay: 'sfo',
      online: true,
      active: true,
      ageS: 8
    },
    'fd7a::2': {
      host: 'peer-a',
      txBps: 40000,
      rxBps: 100,
      direct: false,
      curAddr: '',
      relay: 'sfo',
      online: true,
      active: true,
      ageS: 8
    }
  }
};

const rows = d.joinRows([sessA, sessB, sessIdle], live);
eq(
  'join: three rows in session order',
  rows.map(r => r.session.Id),
  ['a', 'b', 'c']
);
eq('join: deviceId match', rows[0].client && rows[0].client.key, 'd:dev-a');
eq('join: user+ip fallback for pre-deviceId client', rows[1].client && rows[1].client.key, 'u:alice|fd7a::2');
eq('join: idle session has no client', rows[2].client, null);
eq('join: peer by RemoteEndPoint', rows[0].peer && rows[0].peer.host, 'laptop');
eq('join: ingest bits/s = rate × bitrate', Math.round(rows[0].ingestBps), Math.round(21.87 * 3288730));
eq(
  'status: ok / bad / idle',
  rows.map(r => r.status),
  ['ok', 'bad', 'idle']
);

// ambiguity guard: two playing sessions for one user, one telemetry row without ids -> no guess
const amb = d.joinRows([Object.assign({}, sessA, { DeviceId: 'dev-x' }), sessB], {
  clients: [Object.assign({}, rowOld, { ip: '9.9.9.9', key: 'u:alice|9.9.9.9' })],
  peers: {}
});
eq(
  'join: ambiguous user never guesses',
  amb.map(r => r.client),
  [null, null]
);
const uniq = d.joinRows([Object.assign({}, sessA, { DeviceId: 'dev-x' })], {
  clients: [Object.assign({}, rowOld, { ip: '9.9.9.9', key: 'u:alice|9.9.9.9' })],
  peers: {}
});
eq('join: single playing session + single row does join', uniq[0].client && uniq[0].client.key, 'u:alice|9.9.9.9');
// a row that names its device belongs to THAT device: the TV app (no telemetry) playing while the
// same user's web tab has a row must not borrow the tab's numbers (review 2026-10-10)
const tv = d.joinRows(
  [Object.assign({}, sessA, { DeviceId: 'dev-tv', DeviceName: 'TV', Client: 'Jellyfin Android TV' })],
  { clients: [Object.assign({}, rowA, { deviceId: 'dev-web', key: 'd:dev-web' })], peers: {} }
);
eq('join: a device-named row never pairs with another device', tv[0].client, null);

// status ladder
eq('status: stale', d.rowStatus(sessA, Object.assign({}, rowA, { ageS: 120 })), 'stale');
eq('status: paused', d.rowStatus(sessA, Object.assign({}, rowA, { paused: true })), 'paused');
eq(
  'status: warn on thin draining buffer',
  d.rowStatus(sessA, Object.assign({}, rowA, { ahead: 30, rate: 0.8 })),
  'warn'
);
eq('status: warn on a stall', d.rowStatus(sessA, Object.assign({}, rowA, { stalls: 1 })), 'warn');
eq('status: none without telemetry', d.rowStatus(sessA, null), 'none');

// cells: the strings the admin reads
const cells = rows.map(d.rowCells);
eq('cell: device', cells[0].device, 'Chrome · Jellyfin Web');
eq('cell: playing with position', cells[0].playing, 'Red Listed · 29m43s / 43m06s');
eq('cell: method + bitrate', cells[0].method, 'Transcode · 3.3 Mbps');
eq('cell: buffer', cells[0].buffer, '5m08s');
eq('cell: ingest rate + Mbps', cells[0].ingest, '21.9× · 71.9 Mbps');
eq('cell: wire Mbps from bytes/s', cells[0].wire, '5.2 Mbps');
eq('cell: rtt from probe', cells[0].rtt, '98 ms');
eq('cell: path', cells[0].path, 'direct · LAN · 100.64.0.9');
eq('cell: stalls', cells[0].stalls, '0');
eq('cell: dropped', cells[0].dropped, '24 / 8449');
eq('cell: age', cells[0].age, '4 s ago');
eq('cell: browser-managed buffer flagged', cells[1].buffer, '2 s (browser-managed)');
eq('cell: relay path', cells[1].path, 'relay sfo · fd7a::2');
eq('cell: stalls with last', cells[1].stalls, '4 · last network-starved 30 s ago');
eq('cell: no probe -> dash', cells[1].rtt, '–');
eq(
  'cell: idle row',
  [cells[2].playing, cells[2].buffer, cells[2].ingest, cells[2].wire, cells[2].path],
  ['idle', '–', '–', '–', 'not a tailnet peer · 10.0.0.5']
);
eq(
  'cell: playing without telemetry says so',
  d.rowCells(d.joinRows([sessA], { clients: [], peers: {} })[0]).buffer,
  'no telemetry'
);

// chat-socket round trip + sampler-off layout
const chatA = { user: 'alice', ip: '100.64.0.9', rttMs: 41.2, jitterMs: 3.6, lastMs: 40, n: 6 };
const chatOther = { user: 'alice', ip: '9.9.9.9', rttMs: 90, jitterMs: null, n: 1 };
eq('chat: user + endpoint match', d.findChat({ chat: [chatOther, chatA] }, sessA), chatA);
eq(
  'chat: two sockets, no endpoint match -> no guess',
  d.findChat({ chat: [chatOther, Object.assign({}, chatA, { ip: '8.8.8.8' })] }, sessA),
  null
);
eq('chat: only socket for the user joins', d.findChat({ chat: [chatOther] }, sessA), chatOther);
eq('chat: other user never joins', d.findChat({ chat: [Object.assign({}, chatA, { user: 'guest' })] }, sessA), null);
eq('rtt: probe + chat', d.rttLabel(rowA, chatA), '98 ms · chat 41 ms ±4');
eq('rtt: chat only, no jitter yet', d.rttLabel(null, chatOther), 'chat 90 ms');
eq('rtt: nothing', d.rttLabel(null, null), '–');
eq(
  'wireOff: only an explicit false',
  [d.wireOff({ wireSampler: false }), d.wireOff({ wireSampler: true }), d.wireOff({}), d.wireOff(null)],
  [true, false, false, false]
);
eq(
  'cols: sampler on keeps wire + path',
  d
    .visibleCols({ wireSampler: true })
    .map(c => c[1])
    .filter(h => /Wire|Path|Endpoint/.test(h)),
  ['Wire, server to viewer', 'Path']
);
eq(
  'cols: sampler off drops wire, path becomes endpoint',
  d
    .visibleCols({ wireSampler: false })
    .map(c => c[1])
    .filter(h => /Wire|Path|Endpoint/.test(h)),
  ['Endpoint']
);
const offLive = Object.assign({}, live, { wireSampler: false, peers: {}, chat: [chatA] });
const offCells = d.joinRows([sessA, sessIdle], offLive).map(d.rowCells);
eq(
  'cells off: endpoint only, never "not a tailnet peer"',
  [offCells[0].path, offCells[1].path],
  ['100.64.0.9', '10.0.0.5']
);
eq('cells off: rtt carries the chat ping', offCells[0].rtt, '98 ms · chat 41 ms ±4');

// abrLabel — the Quality (auto) cell
eq(
  'abr: step-down',
  d.abrLabel({ action: 'down', toKbps: 1500, reason: 'thin', pipeKbps: 1980, ageS: 180 }),
  '↓ 1.5 Mbps · thin · pipe 2.0 Mbps · 3m00s ago'
);
eq(
  'abr: recommendation pending',
  d.abrLabel({ action: 'recommend', toKbps: 120000, ageS: 5 }),
  '→ 120.0 Mbps recommended · 5 s ago'
);
eq(
  'abr: upgrade applied',
  d.abrLabel({ action: 'up', toKbps: 3000, reason: 'up-paused', ageS: 60 }),
  '↑ 3.0 Mbps · up-paused · 1m00s ago'
);
eq('abr: none', d.abrLabel(null), '–');
eq(
  'cells: quality from client abr',
  d
    .rowCells({ session: { DeviceName: 'x' }, client: { abr: { action: 'down', toKbps: 720, reason: 'tte' } } })
    .quality.indexOf('↓ 720 kbps · tte'),
  0
);
eq('cells: quality dash without abr', d.rowCells({ session: { DeviceName: 'x' }, client: {} }).quality, '–');

if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('all dash-live helper tests passed');
