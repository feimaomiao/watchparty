import assert from 'node:assert';
import { beforeEach, mock, test } from 'node:test';
import type { Token } from '../../web/src/overlay/app.ts';
import { withLine, withMessage } from '../../web/src/overlay/rows.ts';
import type { Look, MessageRow, Row, Rows, SystemRow } from '../../web/src/overlay/rows.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { parseJson } from '../../web/src/shared/json.ts';
import type { Attached, JoinedOut, MsgOut } from '../../web/src/shared/protocol.gen.ts';
import { there } from './typed.ts';

const classes = new Set(['wp-chat-off']);
const prefs = new Map<string, string>();
let videos: object[] = [];
let playing: object | null = null;
Object.assign(globalThis, {
  window: globalThis,
  location: { origin: 'https://wp.example', href: 'https://wp.example/room/r1' },
  document: {
    hidden: false,
    readyState: 'complete',
    activeElement: null,
    querySelector: () => null,
    getElementsByTagName: () => videos,
    body: {
      classList: {
        contains: (c: string) => classes.has(c),
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c)
      }
    }
  },
  HTMLMediaElement: class {},
  fetch: () => new Promise(() => {}),
  dispatchEvent: () => true,
  __wpHost: {
    config: () => new Promise(() => {}),
    group: () => 'room:r1',
    user: () => 'alice',
    nowItem: () => playing,
    deviceId: () => 'dev',
    streamOnly: () => undefined,
    infoUp: () => false,
    picture: () => null
  }
});
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => prefs.get(k) ?? null,
    setItem: (k: string, v: string) => prefs.set(k, v),
    removeItem: (k: string) => prefs.delete(k)
  }
});

const { setDoers } = await import('../../web/src/overlay/page/asks.ts'),
  { chat, show, together } = await import('../../web/src/overlay/page/chat.ts'),
  { refreshNowPlaying, sendGif, submit } = await import('../../web/src/overlay/page/compose.ts'),
  { state } = await import('../../web/src/overlay/page/core.ts'),
  { onFrame } = await import('../../web/src/overlay/page/heard.ts'),
  { clearDivider } = await import('../../web/src/overlay/page/lines.ts'),
  { notice, notices } = await import('../../web/src/overlay/page/notices.ts'),
  { startReply } = await import('../../web/src/overlay/page/reply.ts'),
  { redrawEmotes } = await import('../../web/src/overlay/page/rows.ts'),
  { hideAc, moveAc, suggestFor, takeAc } = await import('../../web/src/overlay/page/suggest.ts'),
  { stopTyping, typedNow } = await import('../../web/src/overlay/page/wire.ts'),
  { toasts } = await import('../../web/src/stickers/state.ts');

setDoers({ relayout() {}, redrawNames: redrawEmotes });

const T0 = 1770000000;
const msg = (id: string, text: string, more?: Partial<MsgOut>): MsgOut => ({
  ...{ type: 'msg', id, user: 'bob', nick: 'Bob', text, ts: T0 + Number(id) },
  ...{ item: '', color: '', replyTo: null, reactions: dict() },
  ...more
});
const IDLE: JoinedOut['timeline'] = {
  ...{ item: null, pos: 0, at: 0, phase: 'idle', rev: 0, posRev: 0, by: '', byNick: '', why: '' },
  ...{ audio: null, sub: null, queue: [], nextAt: null, stay: '', waitingFor: [] }
};
const joined = (more?: Partial<JoinedOut>): JoinedOut => ({
  ...{ type: 'joined', you: 'alice', room: 'room:r1', present: ['alice', 'bob'], history: [], reactionSet: ['👍'] },
  ...{ emoteRev: 0, stickers: [], call: { members: [], pure: false, pureBy: '', purePaused: false } },
  ...{ nick: '', color: '', who: [], pics: dict(), build: '', suboffsets: dict(), subfiles: dict(), timeline: IDLE },
  ...{
    meta: {},
    shows: [],
    gifs: [],
    myGifs: [],
    goneGifs: [],
    gifSearch: null,
    streamOnly: false,
    fresh: false,
    now: T0
  },
  ...more
});
const rows = () => chat.get().rows,
  messages = () => rows().filter(r => r.kind === 'message'),
  last = () => rows().at(-1);
function message(row: Row | undefined): MessageRow {
  if (row?.kind !== 'message') throw new Error('no message: ' + JSON.stringify(row));
  return row;
}
function line(row: Row | undefined): SystemRow {
  if (row?.kind !== 'system') throw new Error('no line: ' + JSON.stringify(row));
  return row;
}
const words = (tokens: Token[]) => tokens.map(t => (t.type === 'text' ? t.value : `<${t.name}>`)).join(''),
  said = (row: Row | undefined) => words(message(row).said.tokens);
let sent: unknown[] = [];

beforeEach(() => {
  sent = [];
  prefs.clear();
  Object.assign(state, { user: 'alice', nick: '', color: '', open: true, unread: 0, build: '', authFail: null });
  Object.assign(state, { emoteMap: dict(), emotes7: dict(), nowPlaying: null });
  state.ws = {
    ...{ readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null },
    send: s => sent.push(parseJson(s)),
    close() {}
  };
  hideAc();
  stopTyping();
  onFrame(joined());
  sent = [];
});

test('a message is a row, in a block with the ones before it', () => {
  onFrame(msg('1', 'hello'));
  onFrame(msg('2', 'again'));
  onFrame(msg('3', 'much later', { ts: T0 + 900 }));
  onFrame(msg('4', 'hi', { user: 'carol', nick: '', ts: T0 + 901 }));
  assert.deepStrictEqual(
    rows()
      .map(r => message(r))
      .map(r => [r.id, r.named, r.meta.name, said(r)]),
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
    rows().map(r => (r.kind === 'system' ? r.text : message(r).named)),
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
  state.emoteMap = { KEKW: { url: 'https://cdn.example/1.webp' } };
  redrawEmotes();
  assert.deepStrictEqual(
    before.map((r, i) => r === rows()[i]),
    [true, false, true]
  );
  assert.strictEqual(said(rows()[1]), 'two <KEKW>');
  assert.strictEqual(message(rows()[1]).key, message(before[1]).key);
  const list = rows();
  redrawEmotes();
  assert.strictEqual(rows(), list);
  onFrame({ type: 'react', id: '1', emoji: '👍', users: ['alice', 'bob'] });
  assert.deepStrictEqual(message(rows()[0]).chips, [{ emoji: '👍', count: 2, mine: true }]);
  assert.strictEqual(rows()[2], list[2]);
  onFrame({ type: 'react', id: '1', emoji: '👍', users: [] });
  assert.deepStrictEqual(message(rows()[0]).chips, []);
  const now = rows(),
    pic = 'c'.repeat(32);
  onFrame({ type: 'present', users: ['alice'], who: [{ user: 'carol', name: 'carol', pic }] });
  assert.strictEqual(message(rows()[2]).pic, 'https://wp.example/pictures/' + pic + '.jpg');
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
    message(rows()[0]).chips.map(c => c.emoji),
    ['constructor', '__proto__']
  );
});
test('400 messages and lines at most, the oldest go', () => {
  const look: Look = { user: 'alice', names: [], emotes: dict(), gone: new Set(), pics: dict(), base: '' };
  let list: Rows = [];
  for (let i = 1; i <= 399; i++) list = withMessage(list, msg(String(i), 'x'), look);
  list = withMessage(withLine(list, 'a line'), msg('400', 'y'), look, true);
  assert.strictEqual(list.filter(r => r.kind !== 'divider').length, 400);
  assert.strictEqual(message(list[0]).id, '2');
  assert.strictEqual(list.filter(r => r.kind === 'divider').length, 1);
});
test('a mention, a reply to the viewer, their own words', () => {
  state.nick = 'Ally';
  onFrame(msg('1', 'hey ally!'));
  onFrame(msg('2', 'so', { replyTo: { id: '0', user: 'alice', nick: '', color: '', text: 'KEKW' } }));
  onFrame(msg('3', 'alice says', { user: 'alice' }));
  onFrame(msg('4', 'nobody'));
  assert.deepStrictEqual(
    rows().map(r => message(r).mention),
    [true, true, false, false]
  );
  assert.deepStrictEqual(message(rows()[0]).said.names, ['alice', 'Ally']);
  assert.strictEqual(message(rows()[1]).named, true);
});
test('a nickname set later: when the messages are read again, the line and its words agree', () => {
  onFrame(msg('1', 'hey ally!'));
  assert.deepStrictEqual([message(rows()[0]).mention, message(rows()[0]).said.names], [false, ['alice']]);
  state.nick = 'Ally';
  redrawEmotes();
  assert.deepStrictEqual([message(rows()[0]).mention, message(rows()[0]).said.names], [true, ['alice', 'Ally']]);
});
test('one GIF is large, emotes alone larger; a GIF whose picture is gone is its name', () => {
  const w = 'https://static.klipy.com/ii/a.webp';
  const gif: Attached = { kind: 'klipy', id: 'g', url: w, w: 90, h: 90, name: 'a cat https://evil.example' };
  state.emoteMap = { KEKW: { url: 'x' } };
  onFrame(msg('1', 'KEKW KEKW'));
  onFrame(msg('2', 'KEKW well'));
  onFrame(msg('3', gif.name, { gif }));
  assert.deepStrictEqual(
    rows().map(r => message(r).said.look),
    ['jumbo', '', 'gif']
  );
  onFrame({ type: 'gif-gone', id: message(rows()[2]).said.attached });
  assert.deepStrictEqual([message(rows()[2]).said.look, said(rows()[2])], ['', gif.name]);
  onFrame(msg('4', 'ha', { replyTo: { id: '3', user: 'bob', nick: '', color: '', text: 'KEKW', gif: true } }));
  assert.strictEqual(message(last()).quote?.said, 'KEKW');
});

test('joined empties and fills the list, also after every reconnect', () => {
  onFrame(msg('1', 'old'));
  startReply(message(rows()[0]));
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
      toasts.get().toasts.map(t => [t.who, words(t.tokens)]),
      [['Bob', 'three']]
    );
    mock.timers.tick(20000);
    mock.timers.tick(1000);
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
    rows().map(r => (r.kind === 'divider' ? '-' : [said(r), message(r).named])),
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
    rows().map(r => line(r).more),
    ['reload']
  );
});
test('a refused sign-in is said once an episode', () => {
  onFrame({ type: 'error', reason: 'auth' });
  onFrame({ type: 'error', reason: 'auth' });
  assert.strictEqual(rows().length, 1);
  assert.match(line(rows()[0]).text, /^Couldn't confirm your Jellyfin sign-in\..*\)\.$/);
});

test('a message, as the reply that is pending, with what is playing', () => {
  playing = { ParentIndexNumber: 2, IndexNumber: 5, Name: 'Local' };
  refreshNowPlaying();
  onFrame(msg('7', 'who?'));
  startReply(message(last()));
  assert.deepStrictEqual([state.replyTo?.id, state.replyTo?.name, state.replyTo?.text], ['7', 'Bob', 'who?']);
  assert.strictEqual(submit('  me \n'), true);
  assert.deepStrictEqual(sent, [{ text: 'me', type: 'msg', item: 'S02E05 · Local', replyTo: '7' }]);
  assert.strictEqual(state.replyTo, null);
});
test('not connected: it is said, and the words and the reply stay', () => {
  onFrame(msg('7', 'who?'));
  startReply(message(last()));
  there(state.ws).readyState = 3;
  assert.strictEqual(submit('me'), false);
  assert.strictEqual(line(last()).text, 'not connected; message not sent');
  assert.strictEqual(state.replyTo?.id, '7');
  sendGif({ name: 'cat', id: 'c', ext: 'webp', w: 9, h: 9, size: 1, by: 'bob' });
  assert.strictEqual(line(last()).text, 'not connected; GIF not sent');
  submit('/nickname x');
  assert.strictEqual(line(last()).text, 'not connected; nickname not changed');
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
    rows().map(r => line(r).more),
    ['help']
  );
  onFrame({ type: 'profile', nick: 'Allie', color: '#b07cff' });
  onFrame({ type: 'profile', nick: '', color: '#b07cff' });
  assert.deepStrictEqual(
    rows()
      .slice(1)
      .map(r => line(r).text),
    ["you're now Allie", 'color set', 'nickname reset']
  );
});
test('typing: said at most every 2 s, over 3 s after the last key, when it is sent and when the box is empty', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 });
  try {
    const states = () =>
      sent.flatMap(m =>
        typeof m === 'object' && m && 'type' in m && m.type === 'typing' ? ['state' in m ? m.state : undefined] : []
      );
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
  const name = there(chat.get().suggested.items[0]).name;
  assert.deepStrictEqual(takeAc('so ke end', 5), { text: `so ${name}  end`, caret: 8 });
  assert.deepStrictEqual(chat.get().suggested.items, []);
  assert.strictEqual(state.recentEmotes[0], name);
  suggestFor('nothing like it', 15);
  assert.deepStrictEqual(chat.get().suggested.items, []);
  assert.deepStrictEqual(takeAc('as it was', 3), { text: 'as it was', caret: 3 });
});

test('what one frame changes is one batch, and one in another is part of it', () => {
  const order: string[] = [];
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
  together(() => order.push('d'));
  assert.strictEqual(order.length, 4);
});

test('pop-ups: 5 s each, four at most, a key takes the last one’s place, the tests’ record', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const hook: NonNullable<Window['__WATCHPARTY_TEST__']> = {};
    Object.assign(globalThis, { __WATCHPARTY_TEST__: hook });
    const all = () => notices.get().all.map(n => (n.out ? '(' + n.text + ')' : n.text));
    assert.strictEqual(notice(''), null);
    assert.strictEqual(notice(null), null);
    assert.match(there(notice('one')), /^n\d+$/);
    assert.strictEqual(notice('paused', 'play', 'pause'), 'play');
    mock.timers.tick(3000);
    assert.strictEqual(notice('playing', 'play', 'play_arrow'), 'play');
    assert.deepStrictEqual(all(), ['one', 'playing']);
    mock.timers.tick(2000);
    assert.deepStrictEqual(all(), ['(one)', 'playing']);
    mock.timers.tick(400);
    assert.deepStrictEqual(all(), ['playing']);
    for (const n of ['2', '3', '4', '5']) notice(n);
    assert.deepStrictEqual(all(), ['2', '3', '4', '5']);
    mock.timers.tick(5000);
    notice('again', 'k');
    assert.deepStrictEqual(all(), ['(3)', '(4)', '(5)', 'again']);
    mock.timers.tick(400);
    assert.deepStrictEqual(all(), ['again']);
    mock.timers.tick(4600);
    notice('back', 'k');
    mock.timers.tick(400);
    assert.deepStrictEqual(all(), ['back']);
    assert.deepStrictEqual(hook.notices?.slice(0, 2), [
      { key: hook.notices?.[0]?.key, text: 'one', icon: '' },
      { key: 'play', text: 'playing', icon: 'play_arrow' }
    ]);
    mock.timers.tick(4600);
    assert.deepStrictEqual(all(), ['(back)']);
    mock.timers.tick(400);
    assert.deepStrictEqual(all(), []);
  } finally {
    mock.timers.reset();
    Reflect.deleteProperty(globalThis, '__WATCHPARTY_TEST__');
  }
});

test('emotes: one fetch at a time, one more for what came meanwhile, and the first map is no news', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const real = globalThis.fetch,
    asked: ((r: Response) => void)[] = [];
  Object.assign(globalThis, { fetch: () => new Promise<Response>(answer => asked.push(answer)), Image: class {} });
  const answer = async (i: number, rev: number, names: string[]) => {
    const emotes = dict<{ url: string }>();
    for (const name of names) emotes[name] = { url: name };
    there(asked[i])(new Response(JSON.stringify({ rev, emotes })));
    for (let n = 0; n < 5; n++) await new Promise(done => setImmediate(done));
  };
  const said = () => notices.get().all.map(n => n.text);
  try {
    for (const rev of [1, 2, 3]) onFrame({ type: 'emotes', rev });
    assert.strictEqual(asked.length, 1);
    await answer(0, 1, ['KEKW']);
    assert.deepStrictEqual([asked.length, state.emoteRev, said()], [2, 1, []]);
    await answer(1, 3, ['KEKW', 'catJAM']);
    assert.deepStrictEqual([asked.length, state.emoteRev, said()], [2, 3, ['emotes added: catJAM']]);
    mock.timers.tick(6000);
  } finally {
    globalThis.fetch = real;
    state.emoteRev = 0;
    mock.timers.reset();
  }
});
