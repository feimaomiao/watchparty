// room.js as it is served, on a page of its own (fake-room.ts): what its controls do.
// Run: node tests/web/test-room-page.ts
import assert from 'node:assert';
import { parseJson } from '../../web/src/shared/json.ts';
import { number, recordOf, shape, text } from '../../web/src/shared/shape.ts';
import { fake, quiet, roomPage, standIns } from './fake-room.ts';
import { there } from './typed.ts';

type Page = ReturnType<typeof roomPage>;

// what the page calls of its parts as it starts, and here has no use for
const NO_PARTS = quiet(
  'tick applyVolume applyOffset wireShows sendCopyState startRoomNav resetTheme togglePlay playNext pressSkip cancelNext toggleFullscreen'
);

async function quality() {
  const open = async (kept?: Map<string, string>) => {
    const page = roomPage({ kept });
    const loads: [string, number | null][] = [];
    await page.start({ ...NO_PARTS, loadAgain: p => loads.push([p.item, page.R.bitrate]) });
    page.stub({ P: { item: 'i1' } });
    return Object.assign(page, { loads });
  };
  const readKept = shape({ v: recordOf(text) }, {});
  const kept = (page: Page) => ({ ...there(readKept(parseJson(page.kept.get('wp_room_set:abcdefgh23')))).v });
  const shown = (page: Page) => {
    page.R.qualityMenu(); // (asked again as it is opened)
    return page.R.shown.bar.get().quality.value;
  };

  let page = await open();
  assert.strictEqual(shown(page), '0', 'Auto to begin with');
  page.R.bitrate = 9e6;
  page.R.pickQuality('4000000');
  assert.deepStrictEqual(kept(page), { wp_room_bitrate: '4000000' }, 'the level picked is kept, for this room');
  assert.strictEqual(shown(page), '4000000', 'and shown');
  assert.deepStrictEqual(page.loads, [['i1', null]], 'the stream is loaded again, at the new level');
  page.R.search.type('ab'); // (a search under way counts its requests)
  await page.pass(300);
  page.R.pickQuality('3000000');
  assert.strictEqual(kept(page).wp_room_bitrate, '3000000', 'a search changes nothing about that');

  page = await open(page.kept);
  assert.strictEqual(shown(page), '3000000', 'a reload keeps the pick');
  page.R.pickQuality('0');
  assert.deepStrictEqual([kept(page), shown(page)], [{}, '0'], 'Auto forgets it');

  // what a pick left in browsers until 2026-12-24
  page.R.setPref('wp_room_bitrate', 'undefined');
  assert.strictEqual(shown(await open(page.kept)), '0', '"undefined" is Auto');
}

/** The player's keys, and the bars over the picture in full screen: what is open or held is asked of what they show. */
async function keysAndBars() {
  const page = roomPage({}),
    did: unknown[] = [];
  await page.start({
    ...NO_PARTS,
    ...standIns(
      'leaveHome setVolume togglePlay',
      name =>
        (...a) =>
          void did.push([name, ...a])
    )
  });
  const { bar, clock } = page.R.shown,
    { document } = page;
  const press = (key: string) => {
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
  const uses: [busy: () => void, free: () => void, what: string][] = [
    [() => bar.set({ open: true }), () => bar.set({ open: false }), 'open'],
    [() => clock.set({ held: 500 }), () => clock.set({ held: null }), 'held']
  ];
  for (const [busy, free, what] of uses) {
    busy();
    assert.strictEqual(await idle(), false, 'not while in use: ' + what);
    free();
    await page.pass(3100);
    assert.strictEqual(classList.contains('wp-idle'), true, 'and after that they do');
  }
}

/** A page left open while its server was updated, or put back to an older build. */
async function otherServer() {
  // (the page's objects are of a realm of its own)
  const same = (x: unknown, y: unknown, why?: string) => assert.deepStrictEqual(parseJson(JSON.stringify(x)), y, why);
  const calls: [string, ...unknown[]][] = [];
  const page = roomPage({});
  const heard =
    'onTimeline onWaiting onShows heardStates rejoined notice renderShows renderInfo renderGifs renderMyGifs';
  await page.start({
    ...NO_PARTS,
    ...standIns(
      heard + ' setSub renderSubStyle renderRoomName renderRoomSet showTheme',
      name =>
        (...a) =>
          void calls.push([name, ...a])
    ),
    keptColors: theme => (theme ? JSON.stringify(theme) : null)
  });
  const called = (name: string) => calls.filter(c => c[0] === name).map(c => c.slice(1));
  const overlay: (string | undefined)[] = [];
  const readFrame = shape({}, { type: text });
  const channel = there(page.window.__wpHost).socket();
  Object.assign(channel, {
    onopen: () => channel.send('{"type":"hello"}'),
    onmessage: (e: { data: unknown }) => overlay.push(readFrame(parseJson(e.data))?.type)
  });

  const ws = there(page.sockets[0]);
  ws.open();
  const timeline = { rev: 3, item: 'i1', phase: 'paused', pos: 12 };
  const joined = { type: 'joined', you: 'alice', now: page.now, shows: [], timeline };
  ws.say({ ...joined, meta: { name: 7, allowed: 'bob', created: 'x', duck: 3, subStyle: [], theme: { accent: 1 } } });
  await page.pass(0);
  same(called('onTimeline'), [[timeline, true]], 'settings of another kind: the room goes on');
  const noTheme: object = {};
  same([page.R.joined, page.R.roomMeta], [true, { theme: noTheme }]);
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
  page.stub({ P: { item: 'i1', subNow: 2 } });
  const setSubs = () => called('setSub').length;
  const subfiles = { i1: { sub: 2, key: 'k1', fmt: 'srt' } };
  const rejoins: [files: object, more: number][] = [
    [{}, 0],
    [subfiles, 1],
    [subfiles, 0],
    [{ i1: { ...subfiles.i1, key: 'k2' } }, 1],
    [{}, 1]
  ];
  for (const [files, more] of rejoins) {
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
    const answers = (url: string) => {
      if (url.includes('Initiate')) return { Code: '123456', Secret: 's' };
      if (url.includes('AuthenticateWith')) return { AccessToken: 'new', User: { Id: 'u1', Name: 'alice' } };
      return url.includes('Connect?') ? { Authenticated: true } : { Id: 'u1', Name: 'alice' };
    };
    const page = roomPage({ answers });
    await page.start({ ...NO_PARTS, ...quiet(noop) });
    const ws = there(page.sockets[0]);
    ws.open();
    const gone = there(ws.onclose); // (a browser says so a moment after close(), or a good while)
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
    const again = there(open[0]);
    again.open();
    assert.strictEqual(again.sent[0]?.token, 'new', 'with the new sign-in');
  }
}

/** Signed out before the first socket is open: it says nothing to the room, whose others would see a "guest". */
async function signedOutConnecting() {
  const page = roomPage({});
  await page.start(NO_PARTS);
  const ws = there(page.sockets[0]);
  page.R.A = null;
  ws.open();
  assert.deepStrictEqual([ws.sent, ws.readyState], [[], 3]);
}

/** A player that gave up counts for the room's start again however it is brought back. */
async function playerBack() {
  const noop =
    'applyVolume applyOffset wireShows sendCopyState startRoomNav resetTheme toggleFullscreen duckLease renderBar ' +
    'renderInfo renderShows renderGifs renderMyGifs renderSubStyle renderRoomName renderRoomSet showTheme feedCopies ' +
    'askItem onShows infoState';
  const on = (item: string, rev: number) => ({ type: 'timeline', rev, item, phase: 'paused', pos: 12 });
  const film = (id?: string) => ({ Id: id, Name: id, Type: 'Movie' });
  const retry = (p: Page) => {
    const action = p.R.shown.stage.get().said?.action;
    if (!action || !('fn' in action)) throw new Error('no Retry');
    action.fn();
  };
  // how, and what the room hears and the player does then
  const ways: [string, (p: Page) => void, string[], string[]][] = [
    ['Retry', retry, ['tl-player true'], ['load i1']],
    ["the room's next item", p => there(p.sockets[0]).say(on('i2', 4)), ['tl-player true'], ['load i2']],
    ['something put on', p => p.R.startItem('i3'), ['tl-player true', 'tl-load i3'], ['stop']]
  ];
  for (const [way, go, heard, does] of ways) {
    const done: string[] = [];
    const page = roomPage({
      answers: url => (url.includes('/Items/') ? film(url.split('/').pop()) : { Id: 'u1', Name: 'alice' })
    });
    await page.start({
      ...quiet(noop),
      keptColors: () => null,
      infoShown: () => false,
      loadItem: id => done.push('load ' + id),
      stopItem: () => done.push('stop')
    });
    const ws = there(page.sockets[0]);
    ws.open();
    ws.say({ type: 'joined', you: 'alice', now: page.now, shows: [], timeline: on('i1', 3) });
    assert.deepStrictEqual(done.splice(0), ['load i1']);
    there(page.window.__wpRoom)._debug.fail('No.');
    assert.match(page.R.shown.stage.get().said?.text ?? '', /^No\./);
    ws.sent.length = 0;
    go(page);
    await page.settle();
    const said = ws.sent.filter(m => m.type.startsWith('tl-')).map(m => m.type + ' ' + String(m.on ?? m.item));
    assert.deepStrictEqual([said, done], [heard, does], way);
    assert.deepStrictEqual([page.R.failed, page.R.shown.stage.get().said], [false, null], way);
  }
}

/** The subtitles' timing, changed by the room or while this page was away, reaches what draws them. */
async function subtitleTiming() {
  const page = roomPage({});
  const noop =
    'tick wireShows sendCopyState startRoomNav resetTheme renderSubStyle renderGifs renderMyGifs ' +
    'renderRoomName renderRoomSet showTheme rejoined onShows onTimeline notice';
  await page.start({ ...quiet(noop), keptColors: () => null });
  const ass = { timeOffset: 0 };
  page.stub({ P: { item: 'i1', octo: ass } });
  const joined = (suboffsets: object) => ({
    type: 'joined',
    you: 'alice',
    now: page.now,
    shows: [],
    timeline: null,
    suboffsets
  });
  const ws = there(page.sockets[0]);
  ws.open();
  ws.say(joined({ i1: 1 }));
  assert.strictEqual(ass.timeOffset, 1, 'as the page came in');
  ws.say({ type: 'suboffset', item: 'i1', s: 1.5, user: 'bob' });
  assert.strictEqual(ass.timeOffset, 1.5, 'a change');
  ws.say(joined({}));
  assert.strictEqual(ass.timeOffset, 0, 'put back while the socket was gone');
}

/** Another sound, another quality: the item loaded again as it was, but for the pick. */
async function loadedAgain() {
  const readAsk = shape({ AudioStreamIndex: number, SubtitleStreamIndex: number }, {});
  const asked: [audio: number, sub: number][] = []; // what Jellyfin was asked, how it would play the item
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
    answers: (url, { body }) => {
      if (!url.includes('/PlaybackInfo')) return { Id: 'i1', Name: 'Film', Type: 'Movie', MediaSources: [source] };
      const ask = there(readAsk(parseJson(body)));
      asked.push([ask.AudioStreamIndex, ask.SubtitleStreamIndex]);
      return { MediaSources: [source], PlaySessionId: 'ps' };
    }
  });
  const make = page.document.createElement;
  page.document.createElement = (tag?: string) =>
    Object.assign(make(tag), { canPlayType: () => '', remove() {}, removeAttribute() {}, load() {} });
  const { R } = page;
  const noop = 'tick wireShows sendCopyState startRoomNav resetTheme togglePlay playNext infoPlayed apply checkReady';
  await page.start({
    ...quiet(noop),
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
  const pick = async (does: () => void) => {
    asked.length = 0;
    does();
    const { audioPick, subPick, startAt, h264, noDirect, noCopy, why, trigger, tries } = there(R.P);
    await page.settle();
    fake(R.P?.v).fire('loadedmetadata'); // (its subtitle goes on)
    await page.settle();
    return {
      asked: [...asked],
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

/** A link nobody knew made a room: "A new room" until something was on or listed, not again once that is gone. */
async function newRoom() {
  for (const [what, first, then] of [
    [
      'played, then stopped',
      { type: 'timeline', item: 'i1', phase: 'paused', pos: 0, at: 0, rev: 1, queue: [], waitingFor: [] },
      { type: 'timeline', item: null, phase: 'idle', pos: 0, at: 0, rev: 2, queue: [], waitingFor: [] }
    ],
    ['listed, then taken off', { type: 'shows', shows: [{ movie: 'f1' }] }, { type: 'shows', shows: [] }]
  ] as const) {
    const page = roomPage({ answers: () => ({}) });
    await page.start({
      ...NO_PARTS,
      ...quiet('showTheme renderSubStyle renderInfo loadItem stopItem'),
      keptColors: () => null,
      infoShown: () => true
    });
    const ws = there(page.sockets[0]);
    ws.open();
    ws.say({ type: 'joined', you: 'alice', now: page.now, shows: [], timeline: null, fresh: true });
    assert.strictEqual(page.R.fresh, true, what);
    ws.say(first);
    ws.say(then);
    assert.strictEqual(page.R.fresh, false, what);
  }
}

/** A player at the very end of its film counts for the room's start, though Firefox has nothing after it: readyState 2. */
async function readyAtTheEnd() {
  const page = roomPage({});
  await page.start(NO_PARTS);
  const ws = there(page.sockets[0]),
    { R } = page;
  ws.open();
  const told = () => ws.sent.filter(m => m.type === 'tl-ready').length;
  const v = { duration: 120, currentTime: 120, readyState: 2, ended: false, buffered: { length: 0 } };
  page.stub({
    TL: { item: 'i1', phase: 'loading', pos: 300, at: 0, rev: 4, waitingFor: [] }, // (longer, as Jellyfin has it)
    P: { item: 'i1', kind: 'file', meta: true, v }
  });
  R.checkReady();
  assert.strictEqual(told(), 0, 'not while it still loads');
  v.ended = true;
  R.checkReady();
  assert.strictEqual(told(), 1);
}

await quality();
await keysAndBars();
await loadedAgain();
await subtitleTiming();
await otherServer();
await signedOut();
await signedOutConnecting();
await playerBack();
await newRoom();
await readyAtTheEnd();
console.log('all room page tests passed');
