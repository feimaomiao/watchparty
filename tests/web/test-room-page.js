// room.js as it is served, on a page of its own (fake-room.js): what its controls do.
// Run: node tests/web/test-room-page.js
'use strict';
const assert = require('assert'),
  path = require('path');
const { WEB_DIST } = require('../toolchain');
const { roomPage } = require('./fake-room.js');

// what the page calls of its parts as it starts, and here has no use for
const NO_PARTS = Object.fromEntries(
  'tick applyVolume applyOffset wireShows sendCopyState startRoomNav resetTheme togglePlay playNext pressSkip cancelNext toggleFullscreen'
    .split(' ')
    .map(name => [name, () => {}])
);

async function quality() {
  const open = async kept => {
    const page = roomPage({ files: [path.join(WEB_DIST, 'room.js')], kept });
    const loads = [];
    await page.start({ ...NO_PARTS, loadAgain: p => loads.push([p.item, page.R.bitrate]) });
    page.R.P = { item: 'i1' };
    return Object.assign(page, { loads });
  };
  const pick = (page, level) => {
    page.R.pickQuality(level);
  };
  const kept = page => JSON.parse(page.kept.get('wp_room_set:abcdefgh23')).v;
  const shown = page => {
    page.R.qualityMenu(); // (asked again as it is opened)
    return page.R.shown.bar.get().quality.value;
  };

  let page = await open();
  assert.strictEqual(shown(page), '0', 'Auto to begin with');
  page.R.bitrate = 9e6;
  pick(page, '4000000');
  assert.deepStrictEqual(kept(page), { wp_room_bitrate: '4000000' }, 'the level picked is kept, for this room');
  assert.strictEqual(shown(page), '4000000', 'and shown');
  assert.deepStrictEqual(page.loads, [['i1', null]], 'the stream is loaded again, at the new level');
  page.R.search.type('ab'); // (a search under way counts its requests)
  await page.pass(300);
  pick(page, '3000000');
  assert.strictEqual(kept(page).wp_room_bitrate, '3000000', 'a search changes nothing about that');

  page = await open(page.kept);
  assert.strictEqual(shown(page), '3000000', 'a reload keeps the pick');
  pick(page, '0');
  assert.deepStrictEqual([kept(page), shown(page)], [{}, '0'], 'Auto forgets it');

  // what a pick left in browsers until 2026-12-24
  page.R.setPref('wp_room_bitrate', 'undefined');
  assert.strictEqual(shown(await open(page.kept)), '0', '"undefined" is Auto');
}

/** The player's keys, and the bars over the picture in full screen: what is open or held is asked of what they show. */
async function keysAndBars() {
  const page = roomPage({ files: [path.join(WEB_DIST, 'room.js')] }),
    did = [];
  const note = name => [name, (...a) => void did.push([name, ...a])];
  await page.start({ ...NO_PARTS, ...Object.fromEntries('leaveHome setVolume togglePlay'.split(' ').map(note)) });
  const { bar, clock } = page.R.shown,
    { document } = page;
  const press = key => {
    document.fire('keydown', { key, target: document.body, preventDefault() {} });
    return JSON.stringify(did.splice(0));
  };
  bar.set({ open: true });
  assert.deepStrictEqual([press('Escape'), bar.get().open], ['[]', false], 'Escape shuts what is open');
  assert.strictEqual(press('Escape'), '[["leaveHome"]]', 'and leaves with nothing open');
  bar.set({ volume: 80 });
  assert.strictEqual(press('ArrowUp'), '[["setVolume",0.85]]');
  assert.strictEqual(press('k'), '[["togglePlay","key"]]');

  const { classList } = document.body;
  classList.add('wp-fs');
  const idle = async () => {
    document.fire('mousemove');
    await page.pass(3100);
    return classList.contains('wp-idle');
  };
  assert.strictEqual(await idle(), true, 'the bars go');
  for (const [store, busy, free] of [
    [bar, { open: true }, { open: false }],
    [clock, { held: 500 }, { held: null }]
  ]) {
    store.set(busy);
    assert.strictEqual(await idle(), false, 'not while in use: ' + JSON.stringify(busy));
    store.set(free);
    await page.pass(3100);
    assert.strictEqual(classList.contains('wp-idle'), true, 'and after that they do');
  }
}

/** A page left open while its server was updated, or put back to an older build. */
async function otherServer() {
  // (the page's objects are of a realm of its own)
  const same = (x, y, ...why) => assert.deepStrictEqual(JSON.parse(JSON.stringify(x)), y, ...why);
  const calls = [];
  const note = name => [name, (...a) => void calls.push([name, ...a])];
  const page = roomPage({ files: [path.join(WEB_DIST, 'room.js')] });
  const heard =
    'onTimeline onWaiting onShows heardStates rejoined notice renderShows renderInfo renderGifs renderMyGifs';
  await page.start({
    ...NO_PARTS,
    ...Object.fromEntries(
      (heard + ' setSub renderSubStyle renderRoomName renderRoomSet showTheme').split(' ').map(note)
    ),
    keptColors: theme => (theme ? JSON.stringify(theme) : null)
  });
  const called = name => calls.filter(c => c[0] === name).map(c => c.slice(1));
  const overlay = [];
  const channel = page.window.__wpHost.socket();
  Object.assign(channel, {
    onopen: () => channel.send('{"type":"hello"}'),
    onmessage: e => overlay.push(JSON.parse(e.data).type)
  });

  const [ws] = page.sockets;
  ws.open();
  const timeline = { rev: 3, item: 'i1', phase: 'paused', pos: 12 };
  const joined = { type: 'joined', you: 'alice', now: page.now, shows: [], timeline };
  ws.say({ ...joined, meta: { name: 7, allowed: 'bob', created: 'x', duck: 3, subStyle: [], theme: { accent: 1 } } });
  await page.pass(0);
  same(called('onTimeline'), [[timeline, true]], 'settings of another kind: the room goes on');
  same([page.R.joined, page.R.roomMeta], [true, { theme: {} }]);
  same([page.R.present, page.R.HOLDERS], [[], []], 'and so it does without what came later');

  ws.say({
    type: 'room-meta',
    user: 'bob',
    meta: { name: 'Friday', theme: { bg: '#101014', glow: 2 }, lights: 'low' }
  });
  same(page.R.roomMeta, { name: 'Friday', theme: { bg: '#101014', glow: 2 }, lights: 'low' });
  same(called('notice'), [['bob named the room "Friday"', 'edit']]);
  ws.say({ type: 'room-meta', user: 'bob', meta: null });
  same(page.R.roomMeta, {}, 'no settings at all');

  const subfile = { type: 'subfile', item: 'i1', user: 'bob', key: 'k1', sub: 2, fmt: 'srt' };
  for (const none of [
    { key: null, sub: null, fmt: null },
    { key: undefined, sub: undefined, fmt: undefined }
  ]) {
    ws.say(subfile);
    same(page.R.subfiles, { i1: { sub: 2, key: 'k1', fmt: 'srt' } });
    ws.say({ ...subfile, ...none });
    same(page.R.subfiles, {}, "Jellyfin's own subtitle again, said with null or by leaving the fields out");
  }

  // the socket was away: the film stays on, and somebody synced its subtitles, or put them back
  page.R.P = { item: 'i1', subNow: 2 };
  const setSubs = () => called('setSub').length;
  const subfiles = { i1: { sub: 2, key: 'k1', fmt: 'srt' } };
  for (const [files, more] of [
    [{}, 0],
    [subfiles, 1],
    [subfiles, 0],
    [{ i1: { ...subfiles.i1, key: 'k2' } }, 1],
    [{}, 1]
  ]) {
    const before = setSubs();
    ws.say({ ...joined, subfiles: files });
    assert.strictEqual(setSubs() - before, more, 'joined again: the subtitle is put on again if its file is another');
  }
  same(called('setSub').at(-1), [2]);
  const timelines = called('onTimeline').length;

  for (const junk of ['{', '7', 'null', '[]', { type: 'fireworks', at: 1 }, { kind: 'x' }]) ws.say(junk);
  ws.say({ type: 'timeline', ...timeline, rev: 4 });
  assert.strictEqual(called('onTimeline').length, timelines + 1, "frames it doesn't know are passed over");
  assert.ok(overlay.includes('fireworks'), 'by the room: the overlay hears them all the same');
  assert.deepStrictEqual([overlay[0], overlay.at(-1)], ['joined', 'timeline']);
}

/** Signed out by Jellyfin while the page is up: one socket after signing in again, however soon that is. */
async function signedOut() {
  const noop =
    'stopItem dropFrame infoState infoShown onTimeline onShows renderShows renderInfo renderGifs renderMyGifs';
  for (const closed of ['before', 'while signing in', 'after']) {
    const answers = url => {
      if (url.includes('Initiate')) return { Code: '123456', Secret: 's' };
      if (url.includes('AuthenticateWith')) return { AccessToken: 'new', User: { Id: 'u1', Name: 'alice' } };
      return url.includes('Connect?') ? { Authenticated: true } : { Id: 'u1', Name: 'alice' };
    };
    const page = roomPage({ files: [path.join(WEB_DIST, 'room.js')], answers });
    await page.start({ ...NO_PARTS, ...Object.fromEntries(noop.split(' ').map(name => [name, () => {}])) });
    const [ws] = page.sockets;
    ws.open();
    const gone = ws.onclose; // (a browser says so a moment after close(), or a good while)
    ws.say({ type: 'error', reason: 'auth' });
    assert.deepStrictEqual([ws.readyState, page.$('wp-signin').hidden], [3, false], 'the sign-in is up');
    if (closed === 'before') gone({ code: 1000, wasClean: true });
    await page.pass(closed === 'while signing in' ? 0 : 1);
    if (closed === 'while signing in') gone({ code: 1000, wasClean: true });
    await page.pass(100);
    assert.strictEqual(page.$('wp-signin').hidden, true, 'and gone again');
    if (closed === 'after') gone({ code: 1000, wasClean: true });
    await page.pass(3000);
    const open = page.sockets.filter(s => s.readyState !== 3);
    assert.strictEqual(open.length, 1, 'one socket, its close heard ' + closed);
    open[0].open();
    assert.strictEqual(open[0].sent[0].token, 'new', 'with the new sign-in');
  }
}

/** Signed out before the first socket is open: it says nothing to the room, whose others would see a "guest". */
async function signedOutConnecting() {
  const page = roomPage({ files: [path.join(WEB_DIST, 'room.js')] });
  await page.start(NO_PARTS);
  const [ws] = page.sockets;
  page.R.A = null;
  ws.open();
  assert.deepStrictEqual([ws.sent, ws.readyState], [[], 3]);
}

/** A player that gave up counts for the room's start again however it is brought back (with the real room-sync.js). */
async function playerBack() {
  const noop =
    'applyVolume applyOffset wireShows sendCopyState startRoomNav resetTheme toggleFullscreen duckLease renderBar ' +
    'renderInfo renderShows renderGifs renderMyGifs renderSubStyle renderRoomName renderRoomSet showTheme feedCopies ' +
    'askItem onShows infoState';
  const on = (item, rev) => ({ type: 'timeline', rev, item, phase: 'paused', pos: 12 });
  const film = id => ({ Id: id, Name: id, Type: 'Movie' });
  // how, and what the room hears and the player does then
  const ways = [
    ['Retry', p => p.R.shown.stage.get().said.action.fn(), ['tl-player true'], ['load i1']],
    ["the room's next item", p => p.sockets[0].say(on('i2', 4)), ['tl-player true'], ['load i2']],
    ['something put on', p => p.R.startItem('i3'), ['tl-player true', 'tl-load i3'], ['stop']]
  ];
  for (const [way, go, heard, does] of ways) {
    const done = [];
    const page = roomPage({
      files: [path.join(WEB_DIST, 'room.js'), path.join(WEB_DIST, 'room-sync.js')],
      answers: url => (url.includes('/Items/') ? film(url.split('/').pop()) : { Id: 'u1', Name: 'alice' })
    });
    await page.start({
      ...Object.fromEntries(noop.split(' ').map(name => [name, () => {}])),
      keptColors: () => null,
      infoShown: () => false,
      loadItem: id => done.push('load ' + id),
      stopItem: () => done.push('stop')
    });
    const [ws] = page.sockets;
    ws.open();
    ws.say({ type: 'joined', you: 'alice', now: page.now, shows: [], timeline: on('i1', 3) });
    assert.deepStrictEqual(done.splice(0), ['load i1']);
    page.R.playerFailed('No.');
    assert.match(page.R.shown.stage.get().said.text, /^No\./);
    ws.sent.length = 0;
    go(page);
    await page.settle();
    const said = ws.sent.filter(m => m.type.startsWith('tl-')).map(m => `${m.type} ${m.on ?? m.item}`);
    assert.deepStrictEqual([said, done], [heard, does], way);
    assert.deepStrictEqual([page.R.failed, page.R.shown.stage.get().said], [false, null], way);
  }
}

/** The subtitles' timing, changed by the room or while this page was away, reaches what draws them. */
async function subtitleTiming() {
  const page = roomPage({ files: [path.join(WEB_DIST, 'room.js'), path.join(WEB_DIST, 'room-player.js')] });
  const noop =
    'tick wireShows sendCopyState startRoomNav resetTheme renderSubStyle renderGifs renderMyGifs ' +
    'renderRoomName renderRoomSet showTheme rejoined onShows onTimeline notice';
  await page.start({ ...Object.fromEntries(noop.split(' ').map(name => [name, () => {}])), keptColors: () => null });
  const ass = { timeOffset: 0 };
  page.R.P = { item: 'i1', octo: ass };
  const joined = suboffsets => ({ type: 'joined', you: 'alice', now: page.now, shows: [], timeline: null, suboffsets });
  const [ws] = page.sockets;
  ws.open();
  ws.say(joined({ i1: 1 }));
  assert.strictEqual(ass.timeOffset, 1, 'as the page came in');
  ws.say({ type: 'suboffset', item: 'i1', s: 1.5, user: 'bob' });
  assert.strictEqual(ass.timeOffset, 1.5, 'a change');
  ws.say(joined({}));
  assert.strictEqual(ass.timeOffset, 0, 'put back while the socket was gone');
}

/** Another sound, another quality (with the real room-player.js): the item loaded again as it was, but for the pick. */
async function loadedAgain() {
  const asked = []; // what Jellyfin was asked, how it would play the item
  const source = {
    Id: 'm1',
    SupportsDirectPlay: false,
    TranscodingUrl: '/hls/main.m3u8',
    MediaStreams: [
      { Index: 1, Type: 'Audio', Codec: 'aac', Language: 'jpn' },
      { Index: 2, Type: 'Audio', Codec: 'aac', Language: 'eng' },
      { Index: 4, Type: 'Subtitle', Codec: 'dvdsub', Language: 'eng' }
    ]
  };
  const page = roomPage({
    files: [path.join(WEB_DIST, 'room.js'), path.join(WEB_DIST, 'room-player.js')],
    answers: (url, { body }) => {
      if (!url.includes('/PlaybackInfo')) return { Id: 'i1', Name: 'Film', Type: 'Movie', MediaSources: [source] };
      asked.push(JSON.parse(body));
      return { MediaSources: [source], PlaySessionId: 'ps' };
    }
  });
  const make = page.document.createElement;
  page.document.createElement = tag =>
    Object.assign(make(tag), { canPlayType: () => '', remove() {}, removeAttribute() {}, load() {} });
  const { R } = page;
  const noop = 'tick wireShows sendCopyState startRoomNav resetTheme togglePlay playNext infoPlayed apply checkReady';
  await page.start({
    ...Object.fromEntries(noop.split(' ').map(name => [name, () => {}])),
    curPos: () => 61,
    infoShown: () => false,
    bitrate: 8e6
  });
  R.loadItem('i1', {
    audio: 1,
    sub: 4,
    burn: 4,
    h264: true,
    noDirect: true,
    noCopy: true,
    why: 'copy-failed',
    tries: 1
  });
  await page.settle();
  const pick = async does => {
    asked.length = 0;
    does();
    const { audioPick, subPick, startAt, h264, noDirect, noCopy, why, trigger, tries } = R.P;
    await page.settle();
    R.P.v.fire('loadedmetadata'); // (its subtitle goes on)
    await page.settle();
    return {
      asked: asked.map(b => [b.AudioStreamIndex, b.SubtitleStreamIndex]),
      load: [audioPick, subPick, startAt, h264, noDirect, noCopy, why, trigger, tries]
    };
  };
  const afresh = [61, true, false, false, '', 'track', 0]; // (from the room's place; what failed before may work now)
  assert.deepStrictEqual(
    await pick(() => R.pickSound(2)),
    { asked: [[2, 4]], load: [2, 4, ...afresh] },
    'another sound: one load, with the burned-in subtitle that is on'
  );
  R.loadItem('i1', {
    audio: 1,
    sub: 4,
    burn: 4,
    h264: true,
    noDirect: true,
    noCopy: true,
    why: 'copy-failed',
    tries: 1
  });
  await page.settle();
  assert.deepStrictEqual(
    await pick(() => R.pickQuality('4000000')),
    { asked: [[1, 4]], load: [1, 4, ...afresh] },
    'another quality: the same'
  );
}

(async () => {
  await quality();
  await keysAndBars();
  await loadedAgain();
  await subtitleTiming();
  await otherServer();
  await signedOut();
  await signedOutConnecting();
  await playerBack();
})().then(
  () => console.log('all room page tests passed'),
  e => {
    console.error(e);
    process.exitCode = 1;
  }
);
