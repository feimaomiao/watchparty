// The chat without a page: its list as data (web/src/overlay/rows.ts), and what the socket's frames, sending, typing,
// commands and the pop-ups make of it (web/src/overlay/page/), with a stand-in for the page they reach for. How it is
// drawn: tests/harness/run-chat.js and the render-*.html beside it. Run: node tests/web/test-chat-logic.js
'use strict';
const assert = require('assert');
const { beforeEach, mock, test } = require('node:test');

// ---- the page, as much of it as these modules touch ----
const classes = new Set(['wp-chat-off']);
const prefs = new Map();
let videos = []; // the movie, when there is one
globalThis.window = globalThis;
globalThis.location = { origin: 'https://wp.example', href: 'https://wp.example/room/r1' };
globalThis.document = {
  hidden: false,
  readyState: 'complete',
  activeElement: null,
  querySelector: () => null,
  getElementsByTagName: () => videos,
  body: {
    classList: {
      contains: c => classes.has(c),
      add: c => classes.add(c),
      remove: c => classes.delete(c)
    }
  }
};
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: k => prefs.get(k) ?? null, setItem: (k, v) => prefs.set(k, v), removeItem: k => prefs.delete(k) }
});
globalThis.HTMLMediaElement = class {};
globalThis.fetch = () => new Promise(() => {}); // (/emotes.json: each test gives its map)
globalThis.dispatchEvent = () => true;
let playing = null;
globalThis.__wpHost = {
  config: () => new Promise(() => {}),
  group: () => 'room:r1',
  user: () => 'alice',
  nowItem: () => playing,
  deviceId: () => 'dev',
  streamOnly: () => undefined,
  infoUp: () => false,
  picture: () => null
};

const src = '../../web/src/overlay/';
const { setDoers } = require(src + 'page/asks.ts'),
  { chat, show, together } = require(src + 'page/chat.ts'),
  { refreshNowPlaying, sendGif, submit } = require(src + 'page/compose.ts'),
  { state } = require(src + 'page/core.ts'),
  { onFrame } = require(src + 'page/heard.ts'),
  { clearDivider } = require(src + 'page/lines.ts'),
  { notice, notices } = require(src + 'page/notices.ts'),
  { startReply } = require(src + 'page/reply.ts'),
  { redrawEmotes } = require(src + 'page/rows.ts'),
  { hideAc, moveAc, suggestFor, takeAc } = require(src + 'page/suggest.ts'),
  { stopTyping, typedNow } = require(src + 'page/wire.ts'),
  { withLine, withMessage } = require(src + 'rows.ts'),
  { toasts } = require('../../web/src/stickers/state.ts');

setDoers({ relayout() {}, redrawNames: redrawEmotes }); // (chat-overlay.ts)

const T0 = 1770000000;
const msg = (id, text, more) => ({ type: 'msg', id, user: 'bob', nick: 'Bob', text, ts: T0 + Number(id), ...more });
const joined = more => ({
  ...{ type: 'joined', you: 'alice', room: 'room:r1', present: ['alice', 'bob'], history: [], reactionSet: ['👍'] },
  ...{ emoteRev: 0, stickers: [], call: { members: [] } },
  ...more
});
const rows = () => chat.get().rows,
  messages = () => rows().filter(r => r.kind === 'message'),
  last = () => rows().at(-1),
  said = row => row.said.tokens.map(t => t.value ?? `<${t.name}>`).join('');
let sent = [];

beforeEach(() => {
  sent = [];
  prefs.clear();
  Object.assign(state, { user: 'alice', nick: '', color: '', open: true, unread: 0, build: '', authFail: null });
  Object.assign(state, { emoteMap: {}, emotes7: {}, nowPlaying: null });
  state.ws = { readyState: 1, send: s => sent.push(JSON.parse(s)) };
  hideAc();
  stopTyping();
  onFrame(joined());
  sent = [];
});

// ---- the list ----
test('a message is a row, in a block with the ones before it', () => {
  onFrame(msg('1', 'hello'));
  onFrame(msg('2', 'again'));
  onFrame(msg('3', 'much later', { ts: T0 + 900 }));
  onFrame(msg('4', 'hi', { user: 'carol', nick: '', ts: T0 + 901 }));
  assert.deepStrictEqual(
    rows().map(r => [r.id, r.named, r.meta.name, said(r)]),
    [
      ['1', true, 'Bob', 'hello'],
      ['2', false, 'Bob', 'again'],
      ['3', true, 'Bob', 'much later'],
      ['4', true, 'carol', 'hi']
    ]
  );
});
test('a line of the chat’s own ends a block', () => {
  onFrame(msg('1', 'one'));
  submit('/color nocolor');
  onFrame(msg('2', 'two'));
  assert.deepStrictEqual(
    rows().map(r => r.text ?? r.named),
    [true, 'unknown color', true]
  );
});
test('one message changes one row: the others are the same objects', () => {
  onFrame(joined({ history: [msg('1', 'one'), msg('2', 'two KEKW'), msg('3', 'three', { user: 'carol' })] }));
  const before = [...rows()];
  onFrame(msg('4', 'four'));
  assert.deepStrictEqual(
    before.map((r, i) => r === rows()[i]),
    [true, true, true]
  );
  // an emote map that comes after the history: only the row with an emote in it
  state.emoteMap = { KEKW: { url: 'https://cdn.example/1.webp' } };
  redrawEmotes();
  assert.deepStrictEqual(
    before.map((r, i) => r === rows()[i]),
    [true, false, true]
  );
  assert.strictEqual(said(rows()[1]), 'two <KEKW>');
  assert.strictEqual(rows()[1].key, before[1].key); // (the same row: what is open in it stays)
  const list = rows();
  redrawEmotes();
  assert.strictEqual(rows(), list);
  // a reaction, and somebody's picture
  onFrame({ type: 'react', id: '1', emoji: '👍', users: ['alice', 'bob'] });
  assert.deepStrictEqual(rows()[0].chips, [{ emoji: '👍', count: 2, mine: true }]);
  assert.strictEqual(rows()[2], list[2]);
  onFrame({ type: 'react', id: '1', emoji: '👍', users: [] });
  assert.deepStrictEqual(rows()[0].chips, []);
  const now = rows(),
    pic = 'c'.repeat(32);
  onFrame({ type: 'present', users: ['alice'], who: [{ user: 'carol', name: 'carol', pic }] });
  assert.strictEqual(rows()[2].pic, 'https://wp.example/pictures/' + pic + '.jpg');
  assert.deepStrictEqual([rows()[0], rows()[1]], [now[0], now[1]]);
  assert.ok(rows()[0] === now[0]);
});
test('a reaction to a message that is not there, or is called like a part of every object', () => {
  onFrame(msg('1', 'one'));
  const was = rows();
  onFrame({ type: 'react', id: '9', emoji: '👍', users: ['bob'] });
  assert.strictEqual(rows(), was);
  onFrame({ type: 'react', id: '1', emoji: 'constructor', users: ['bob'] });
  onFrame({ type: 'react', id: '1', emoji: '__proto__', users: ['bob'] });
  assert.deepStrictEqual(
    rows()[0].chips.map(c => c.emoji),
    ['constructor', '__proto__']
  );
});
test('400 messages and lines at most, the oldest go', () => {
  const look = { user: 'alice', names: [], emotes: {}, gone: new Set(), pics: {}, base: '' };
  let list = [];
  for (let i = 1; i <= 399; i++) list = withMessage(list, msg(String(i), 'x'), look);
  list = withMessage(withLine(list, 'a line'), msg('400', 'y'), look, true);
  assert.strictEqual(list.filter(r => r.kind !== 'divider').length, 400);
  assert.strictEqual(list[0].id, '2');
  assert.strictEqual(list.filter(r => r.kind === 'divider').length, 1); // (it isn't counted)
});
test('a mention, a reply to the viewer, their own words', () => {
  state.nick = 'Ally';
  onFrame(msg('1', 'hey ally!'));
  onFrame(msg('2', 'so', { replyTo: { id: '0', user: 'alice', nick: '', color: '', text: 'KEKW' } }));
  onFrame(msg('3', 'alice says', { user: 'alice' }));
  onFrame(msg('4', 'nobody'));
  assert.deepStrictEqual(
    rows().map(r => r.mention),
    [true, true, false, false]
  );
  assert.deepStrictEqual(rows()[0].said.names, ['alice', 'Ally']);
  assert.strictEqual(rows()[1].named, true); // (a reply says whose it is)
});
test('a nickname set later: when the messages are read again, the line and its words agree', () => {
  onFrame(msg('1', 'hey ally!'));
  assert.deepStrictEqual([rows()[0].mention, rows()[0].said.names], [false, ['alice']]);
  state.nick = 'Ally';
  redrawEmotes();
  assert.deepStrictEqual([rows()[0].mention, rows()[0].said.names], [true, ['alice', 'Ally']]);
});
test('one GIF is large, emotes alone larger; a GIF whose picture is gone is its name', () => {
  const w = 'https://static.klipy.com/ii/a.webp';
  const gif = { kind: 'klipy', id: 'g', url: w, w: 90, h: 90, name: 'a cat https://evil.example' };
  state.emoteMap = { KEKW: { url: 'x' } };
  onFrame(msg('1', 'KEKW KEKW'));
  onFrame(msg('2', 'KEKW well'));
  onFrame(msg('3', gif.name, { gif }));
  assert.deepStrictEqual(
    rows().map(r => r.said.look),
    ['jumbo', '', 'gif']
  );
  onFrame({ type: 'gif-gone', id: rows()[2].said.attached });
  assert.deepStrictEqual([rows()[2].said.look, said(rows()[2])], ['', gif.name]);
  // quoted: the name as it is, which nothing in it changes
  onFrame(msg('4', 'ha', { replyTo: { id: '3', user: 'bob', nick: '', color: '', text: 'KEKW', gif: true } }));
  assert.strictEqual(last().quote.said, 'KEKW');
});

// ---- joined, unread ----
test('joined empties and fills the list, also after every reconnect', () => {
  onFrame(msg('1', 'old'));
  startReply(rows()[0]);
  onFrame({ type: 'typing', users: [{ user: 'bob', name: 'Bob' }] });
  assert.strictEqual(chat.get().typing, 'Bob is typing…');
  onFrame(joined({ history: [msg('1', 'one'), msg('2', 'two')], present: ['alice', 'bob', 'carol'] }));
  assert.deepStrictEqual(messages().map(said), ['one', 'two']);
  const { reply, typing, status, fresh } = chat.get();
  assert.deepStrictEqual([reply, state.replyTo, typing, fresh, state.unread], [null, null, '', 0, 0]);
  assert.deepStrictEqual(status, { text: '3 here', tip: 'alice\nbob\ncarol', live: true });
});
test('closed, a message pops up over the picture, and nothing of the history does', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  videos = [{ closest: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 360 }) }];
  try {
    state.open = false;
    onFrame(joined({ history: [msg('1', 'one'), msg('2', 'two')] }));
    assert.deepStrictEqual(toasts.get().toasts, []);
    onFrame(msg('3', 'three'));
    assert.deepStrictEqual(
      toasts.get().toasts.map(t => [t.who, t.tokens[0].value]),
      [['Bob', 'three']]
    );
    mock.timers.tick(20000); // it goes,
    mock.timers.tick(1000); // and is gone
    assert.deepStrictEqual(toasts.get().toasts, []);
  } finally {
    videos = [];
    mock.timers.reset();
  }
});
test('closed: the first unread one gets a rule and its author’s name, and each is counted', () => {
  onFrame(joined({ history: [msg('1', 'one')] }));
  state.open = false;
  onFrame(msg('2', 'two'));
  onFrame(msg('3', 'three'));
  assert.deepStrictEqual(
    rows().map(r => (r.kind === 'divider' ? '-' : [said(r), r.named])),
    [['one', true], '-', ['two', true], ['three', false]]
  );
  assert.strictEqual(state.unread, 2);
  assert.strictEqual(chat.get().fresh, 0);
  clearDivider();
  onFrame(msg('4', 'four'));
  assert.deepStrictEqual(
    rows().map(r => (r.kind === 'divider' ? '-' : said(r))),
    ['one', 'two', 'three', '-', 'four']
  );
  submit('back');
  assert.ok(!rows().some(r => r.kind === 'divider'));
});
test('open: nothing is unread', () => {
  onFrame(msg('1', 'one'));
  assert.deepStrictEqual([state.unread, chat.get().fresh, rows().length], [0, 0, 1]);
});
test('another build of the server: one line that offers the reload, again after a reconnect', () => {
  onFrame(joined({ build: 'a' }));
  assert.strictEqual(rows().length, 0);
  onFrame(joined({ build: 'b' }));
  onFrame(joined({ build: 'b' }));
  assert.deepStrictEqual(
    rows().map(r => r.more),
    ['reload']
  );
});
test('a refused sign-in is said once an episode', () => {
  onFrame({ type: 'error', reason: 'auth' });
  onFrame({ type: 'error', reason: 'auth' });
  assert.strictEqual(rows().length, 1);
  assert.match(rows()[0].text, /^Couldn't confirm your Jellyfin sign-in\..*\)\.$/);
});

// ---- what is sent ----
test('a message, as the reply that is pending, with what is playing', () => {
  playing = { ParentIndexNumber: 2, IndexNumber: 5, Name: 'Local' };
  refreshNowPlaying();
  onFrame(msg('7', 'who?'));
  startReply(last());
  assert.deepStrictEqual([state.replyTo.id, state.replyTo.name, state.replyTo.text], ['7', 'Bob', 'who?']);
  assert.strictEqual(submit('  me \n'), true);
  assert.deepStrictEqual(sent, [{ text: 'me', type: 'msg', item: 'S02E05 · Local', replyTo: '7' }]);
  assert.strictEqual(state.replyTo, null);
});
test('not connected: it is said, and the words and the reply stay', () => {
  onFrame(msg('7', 'who?'));
  startReply(last());
  state.ws.readyState = 3;
  assert.strictEqual(submit('me'), false);
  assert.strictEqual(last().text, 'not connected; message not sent');
  assert.strictEqual(state.replyTo.id, '7');
  sendGif({ name: 'cat' });
  assert.strictEqual(last().text, 'not connected; GIF not sent');
  submit('/nickname x');
  assert.strictEqual(last().text, 'not connected; nickname not changed');
  assert.deepStrictEqual(sent, []);
});
test('the commands ask the server, whose answer is said', () => {
  for (const line of ['/nickname  Allie ', '/color purple', '/color', '   ', '/help']) submit(line);
  assert.deepStrictEqual(sent, [
    { type: 'nick', nick: 'Allie' },
    { type: 'color', color: '#b07cff' },
    { type: 'color', color: '' }
  ]);
  assert.deepStrictEqual(
    rows().map(r => r.more),
    ['help']
  );
  onFrame({ type: 'profile', nick: 'Allie', color: '#b07cff' });
  onFrame({ type: 'profile', nick: '', color: '#b07cff' });
  assert.deepStrictEqual(
    rows()
      .slice(1)
      .map(r => r.text),
    ["you're now Allie", 'color set', 'nickname reset']
  );
});
test('typing: said at most every 2 s, over 3 s after the last key, when it is sent and when the box is empty', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 });
  try {
    const states = () => sent.filter(m => m.type === 'typing').map(m => m.state);
    typedNow('h');
    mock.timers.tick(500);
    typedNow('he');
    assert.deepStrictEqual(states(), [true]);
    mock.timers.tick(1600);
    typedNow('hel');
    assert.deepStrictEqual(states(), [true, true]);
    mock.timers.tick(2999);
    assert.deepStrictEqual(states(), [true, true]);
    mock.timers.tick(1);
    assert.deepStrictEqual(states(), [true, true, false]);
    typedNow('x');
    submit('x');
    typedNow('y');
    typedNow(' ');
    assert.deepStrictEqual(states(), [true, true, false, true, false, true, false]);
    mock.timers.tick(5000);
    assert.strictEqual(states().length, 7);
  } finally {
    mock.timers.reset();
  }
});
test('suggestions for the word being typed', () => {
  state.emoteMap = { KEKW: { url: 'k' }, KEKL: { url: 'l' }, catJAM: { url: 'c' } };
  show({ picker: true });
  suggestFor('so ke end', 5);
  const { suggested, picker } = chat.get();
  assert.deepStrictEqual([suggested.items.map(i => i.name).sort(), suggested.at, picker], [['KEKL', 'KEKW'], 0, false]);
  moveAc(-1);
  assert.strictEqual(chat.get().suggested.at, 1);
  moveAc(1);
  const name = chat.get().suggested.items[0].name;
  assert.deepStrictEqual(takeAc('so ke end', 5), { text: `so ${name}  end`, caret: 8 });
  assert.deepStrictEqual(chat.get().suggested.items, []);
  assert.strictEqual(state.recentEmotes[0], name);
  suggestFor('nothing like it', 15);
  assert.deepStrictEqual(chat.get().suggested.items, []);
  assert.deepStrictEqual(takeAc('as it was', 3), { text: 'as it was', caret: 3 });
});

// ---- drawn once ----
test('what one frame changes is one batch, and one in another is part of it', () => {
  const order = [];
  together(() => {
    order.push('a');
    together(() => order.push('b'));
    order.push('c');
  });
  assert.deepStrictEqual(order, ['a', 'b', 'c']);
  assert.throws(() =>
    together(() => {
      throw new Error('x');
    })
  );
  together(() => order.push('d')); // (an error leaves no batch open)
  assert.strictEqual(order.length, 4);
});

// ---- the pop-ups ----
test('pop-ups: 5 s each, four at most, a key takes the last one’s place, the tests’ record', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    globalThis.__WATCHPARTY_TEST__ = {};
    const all = () => notices.get().all.map(n => (n.out ? '(' + n.text + ')' : n.text));
    assert.strictEqual(notice(''), null);
    assert.strictEqual(notice(null), null);
    assert.match(notice('— one —'), /^n\d+$/);
    assert.strictEqual(notice('paused', 'play', 'pause'), 'play');
    mock.timers.tick(3000);
    assert.strictEqual(notice('playing', 'play', 'play_arrow'), 'play');
    assert.deepStrictEqual(all(), ['one', 'playing']);
    mock.timers.tick(2000);
    assert.deepStrictEqual(all(), ['(one)', 'playing']);
    mock.timers.tick(400);
    assert.deepStrictEqual(all(), ['playing']); // (5 s from its last change)
    for (const n of ['2', '3', '4', '5']) notice(n);
    assert.deepStrictEqual(all(), ['2', '3', '4', '5']);
    mock.timers.tick(5000);
    notice('again', 'k');
    assert.deepStrictEqual(all(), ['(3)', '(4)', '(5)', 'again']);
    mock.timers.tick(400);
    assert.deepStrictEqual(all(), ['again']);
    mock.timers.tick(4600);
    notice('back', 'k'); // one that was fading is there again
    mock.timers.tick(400);
    assert.deepStrictEqual(all(), ['back']);
    assert.deepStrictEqual(globalThis.__WATCHPARTY_TEST__.notices.slice(0, 2), [
      { key: globalThis.__WATCHPARTY_TEST__.notices[0].key, text: 'one', icon: '' },
      { key: 'play', text: 'playing', icon: 'play_arrow' }
    ]);
    mock.timers.tick(4600);
    assert.deepStrictEqual(all(), ['(back)']);
    mock.timers.tick(400);
    assert.deepStrictEqual(all(), []);
  } finally {
    mock.timers.reset();
    delete globalThis.__WATCHPARTY_TEST__;
  }
});
