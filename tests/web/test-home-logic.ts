// What the homepage, the side panel, Settings and New room decide (web/src/home/): which is up and at which part, what
// is asked and sent, and what an answer that comes late does. What only a drawn page shows is in
// tests/harness/render-test-room-home.html. Run: node tests/web/test-home-logic.ts
import assert from 'node:assert';
import { mock } from 'node:test';
import { HttpError, adminOf, apiOf, readRooms, type Api, type Card } from '../../web/src/home/api.ts';
import { createNewRoom } from '../../web/src/home/create.ts';
import { createGuests } from '../../web/src/home/guests.ts';
import { cardLine, heroLines } from '../../web/src/home/lines.ts';
import { createPlacer, cropSquare } from '../../web/src/home/picture.ts';
import { createProfile } from '../../web/src/home/profile.ts';
import { fitOf, pagingOf } from '../../web/src/home/rail.ts';
import { createLobby } from '../../web/src/home/rooms.ts';
import { createSheets, hasList } from '../../web/src/home/sheets.ts';
import { createThisRoom } from '../../web/src/home/this-room.ts';
import { CodedError } from '../../web/src/shared/errors.ts';
import type { Item } from '../../web/src/shared/jellyfin.ts';
import { parseJson } from '../../web/src/shared/json.ts';
import type { Theme } from '../../web/src/shared/protocol.gen.ts';
import { stepTo } from '../../web/src/ui/walk.ts';
import { there } from './typed.ts';

mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
const eq = (name: string, got: unknown, want: unknown) => assert.deepStrictEqual(got, want, name);
const settled = () => new Promise(done => setImmediate(done));
/** Requests that wait for their answers: `api` is what is given to a module, `asked` each one, oldest first. */
function server() {
  const asked: { body?: object; ok: (x: unknown) => void; no: (e: Error) => void; line: unknown[] }[] = [];
  const api: Api = (method, path, body) =>
    new Promise((ok, no) => asked.push({ body, ok, no, line: [method, path, body].filter(Boolean) }));
  return { api, asked, at: (i: number) => there(asked[i]), last: () => there(asked.at(-1)) };
}
const offline = () => new TypeError('Failed to fetch');
const signedOut = () => new CodedError('auth', 'not signed in');

// ---- the side panel and Settings ----
const YOU = { id: 'you', name: 'You', icon: '', group: 'You' },
  ROOM = { id: 'room', name: 'This room', icon: '', group: 'Room' },
  LATE = { id: 'chat', name: 'Chat', icon: '', group: 'You' };
/** `keys`: what has the focus. `history`: the page's entries as the browser keeps them, `i` the one shown. */
interface Entry {
  at: string;
  ours?: boolean;
}
function sheets({ phone = false, history = [{ at: '' }] }: { phone?: boolean; history?: Entry[] } = {}) {
  const told: (string | null)[] = [],
    opened: boolean[] = [];
  let from = '';
  const t = {
    parts: [YOU, ROOM],
    keys: 'page',
    told,
    opened,
    left: 0,
    history,
    i: history.length - 1,
    steps: 0
  };
  const entry = () => there(t.history[t.i]);
  const inside = {
    panel: () => /^panel/.test(t.keys),
    Settings: () => ['Close', 'Back'].includes(t.keys) || /^part/.test(t.keys)
  };
  const its = createSheets({
    phone,
    onOpen: first => opened.push(first),
    page: {
      draw() {},
      parts: () => t.parts,
      downloads: () => true,
      focus: to => (t.keys = typeof to === 'string' ? to : 'part ' + to.part),
      has: what => inside[what](),
      leaveField: () => t.left++,
      remember: () => (from = t.keys),
      goBack: () => (t.keys = from),
      tell: (open, part) => told.push(open ? part : null)
    },
    address: {
      atSettings: () => entry().at === '#settings',
      added: () => !!entry().ours,
      disown: () => delete entry().ours,
      add: () => (t.history.splice(++t.i, Infinity, { at: '#settings', ours: true }), undefined),
      clear: () => (t.history[t.i] = { at: '' }),
      back: () => t.steps++
    }
  });
  /** The browser goes along its history: Back, Forward, or (a moment later) the step the page asked for. */
  const go = (by: number) => ((t.i += by), its.moved());
  its.start(true);
  return Object.assign(t, { sheets: its, go, now: () => its.store.get() });
}
{
  const t = sheets();
  t.sheets.nav();
  eq('the panel opens, and has the keyboard', [t.now().nav, t.keys], [true, 'panel']);
  eq('Escape closes it', [t.sheets.escape(), t.now().nav, t.keys], [true, false, 'menu button']);
  eq('Escape with nothing up is somebody else’s', t.sheets.escape(), false);
  t.sheets.nav(true);
  t.keys = 'page';
  t.sheets.nav(false);
  eq('closed from elsewhere: the keyboard stays where it is', t.keys, 'page');

  t.keys = 'page';
  t.sheets.nav(true);
  t.sheets.open();
  eq(
    'Settings: the panel shut, the first part, the keyboard on Close',
    [t.now().nav, t.now().part, t.keys],
    [false, 'you', 'Close']
  );
  eq('...told to whoever draws one, and it isn’t the page’s first drawing', [t.told, t.opened], [['you'], [false]]);
  const left = t.left;
  t.sheets.pick('room');
  eq('another part: the field typed in is left first', [t.now().part, t.left], ['room', left + 1]);
  t.sheets.pick('room');
  eq('the same one: it isn’t', t.left, left + 1);
  t.sheets.close();
  eq(
    'closed: gone from the address at once, and a step back asked for',
    [t.history, t.steps],
    [[{ at: '' }, { at: '' }], 1]
  );
  t.go(-1);
  t.go(1);
  eq('...so that Forward finds the page without it', t.now().settings, false);
}
{
  const t = sheets();
  t.sheets.open('chat');
  eq('a part that isn’t there yet: the first meanwhile', t.now().part, 'you');
  t.parts = [YOU, ROOM, LATE];
  t.sheets.changed();
  eq('...and it, once it is', t.now().part, 'chat');
  t.sheets.pick('room');
  t.parts = [YOU, LATE];
  t.sheets.changed();
  eq('the part shown goes: the first', t.now().part, 'you');
  t.sheets.open('chat');
  eq('asked for with Settings up: at once', t.now().part, 'chat');

  t.go(-1);
  eq('the browser’s Back closes it', t.now().settings, false);
  t.go(1);
  eq('...and Forward opens it', t.now().settings, true);
  t.sheets.close();
  t.sheets.open('you');
  t.go(-1); // (the step from closing it, only now)
  eq(
    'opened again before that step is done: it stays, at its address',
    [t.now().settings, t.history[t.i]?.at],
    [true, '#settings']
  );
}
{
  const t = sheets({ history: [{ at: '' }, { at: '#settings', ours: true }] });
  eq('a reload at #settings: up with the page', [t.now().settings, t.opened], [true, [true]]);
  t.sheets.close();
  eq('...and closing it steps nowhere: that would load the page again', [t.steps, t.history[t.i]?.at], [0, '']);
}
{
  const t = sheets({ phone: true });
  t.sheets.open();
  eq('a phone: the list first', [t.now().part, hasList(t.now())], [null, false]);
  t.sheets.pick('room');
  eq('...a part, with the way back', [hasList(t.now()), t.keys], [true, 'Back']);
  t.sheets.back();
  eq('...to its line in the list', [t.now().part, t.keys], [null, 'part room']);
  t.sheets.phone(false);
  eq('made wide at the list: a part beside it', t.now().part, 'you');
  t.sheets.back();
  eq(
    'Settings’ arrow from there: the side panel, at Settings',
    [t.now().settings, t.now().nav, t.keys],
    [false, true, 'panel, Settings']
  );
}

// ---- you ----
async function you() {
  const s = server(),
    gifs: object[] = [];
  let out = 0;
  const me = createProfile({ api: s.api, gotGifs: g => gifs.push(g), signedOut: () => out++ }),
    now = () => me.store.get();
  me.start('alice');
  eq('the account’s name until the server answers', now().user, 'alice');
  me.rename('  Al  ');
  eq(
    'a name: cleaned, sent alone, on its way',
    [s.last().line, now().asked],
    [['POST', '/profile', { nick: 'Al' }], 'Al']
  );
  me.rename('Al');
  eq('the same one again: not twice', s.asked.length, 2);
  s.at(1).ok({ user: 'alice', nick: 'Al', color: '#ABCDEF' });
  await settled();
  s.at(0).ok({ user: 'alice', nick: 'before' });
  await settled();
  eq('the answer from before the change is dropped', [now().nick, now().color, now().asked], ['Al', '#abcdef', null]);
  me.recolor('#abcdef');
  eq('the color there is: nothing asked', s.asked.length, 2);
  me.recolor('');
  s.last().no(offline());
  await settled();
  eq(
    'not reached: as it was, and said',
    [now().color, now().note],
    ['#abcdef', "Can't reach the server: your color was not changed."]
  );
  const picture = me.sendPicture(null);
  eq('no picture again', s.last().line, ['DELETE', '/profile/picture']);
  s.last().no(new HttpError('/profile/picture', new Response(null, { status: 507 })));
  eq(
    '...refused',
    [await picture, now().note],
    [false, "The server couldn't save that: your picture was not changed."]
  );
  me.rename('Bo');
  eq('...the note stays until something works', now().note !== '', true);
  s.last().no(signedOut());
  await settled();
  eq('signed out: the sign-in page, no note of its own', out, 1);
  me.load();
  s.last().ok({ nick: '', gifs: [{ name: 'hi', id: 'g', ext: 'gif', w: 1, h: 1, size: 9 }] });
  await settled();
  eq('one’s GIFs go to who draws them', [gifs.length, now().note, now().user], [1, '', 'alice']);

  const n = s.asked.length;
  me.rename('Cy');
  me.recolor('#ff0000');
  s.at(n + 1).ok({ nick: '', color: '#ff0000' });
  await settled();
  eq('two changes at once: the name still on its way stays', now().asked, 'Cy');
  s.at(n).ok({ nick: 'Cy', color: '' });
  await settled();
  eq('...answered the other way round: asked again how it is now', s.asked[n + 2]?.line, ['GET', '/profile']);
  s.at(n + 2).ok({ nick: 'Cy', color: '#ff0000' });
  await settled();
  eq('...and both are there', [now().nick, now().color, now().asked], ['Cy', '#ff0000', null]);
  me.recolor('#00ff00');
  me.load();
  eq('Settings opened meanwhile: the change’s answer says it all', s.asked.length, n + 4);
  s.last().ok({ nick: 'Cy', color: '#00ff00' });
  await settled();
  eq('...and does', now().color, '#00ff00');
}

// ---- a picture being placed ----
async function placing() {
  interface Src {
    width: number;
    height: number;
  }
  const files: { ok: (src: Src) => void; no: (e: Error) => void }[] = [],
    sent: ((ok: boolean) => void)[] = [],
    said: string[] = [],
    file = new Blob();
  const p = createPlacer<Src>({
      open: () => new Promise((ok, no) => files.push({ ok, no })),
      send: () => new Promise(ok => sent.push(ok)),
      say: t => said.push(t)
    }),
    now = () => p.store.get().placing;
  void p.pick(file);
  void p.pick(file);
  there(files[1]).ok({ width: 200, height: 100 });
  await settled();
  there(files[0]).ok({ width: 10, height: 10 });
  await settled();
  eq('the last file picked, whichever opens first; its middle', now(), {
    src: { width: 200, height: 100 },
    zoom: 1,
    x: 50,
    y: 0,
    side: 100
  });
  p.move(1, 0.5);
  eq('moved: never past its edge', [now()?.x, now()?.y], [0, 0]);
  p.zoom(2);
  eq('zoomed about its middle', [now()?.side, now()?.x, now()?.y], [50, 25, 25]);
  p.zoom(99);
  eq('...to 4 at most', now()?.zoom, 4);
  const saving = p.save(file);
  void p.save(file);
  eq('saved once', [sent.length, p.store.get().busy], [1, true]);
  there(sent[0])(false);
  await saving;
  eq('refused: still being placed', [!!now(), p.store.get().busy], [true, false]);
  void p.pick(file);
  there(files[2]).no(new Error());
  await settled();
  eq(
    'no picture: said, and what was there stays',
    [said.at(-1), !!now()],
    ["This browser can't open that file as a picture. Try a JPEG or a PNG.", true]
  );
}

// ---- who can join, and this room ----
async function rooms() {
  const lists: ((names: string[]) => void)[] = [];
  const accounts = () => new Promise<string[]>(ok => lists.push(ok));
  const g = createGuests({ me: 'alice', accounts }),
    now = () => g.store.get();
  g.follow({ access: 'list', allowed: ['carol', 'alice'] });
  g.look();
  there(lists[0])(['dave', 'bob', 'alice']);
  await settled();
  eq(
    'the accounts sorted, whose room it is left out, then who else was let in',
    [now().names, now().dirty],
    [['bob', 'dave', 'carol'], false]
  );
  g.add(' Zed ');
  g.tick('bob', true);
  eq('typed in: ticked, at the end', [now().names, now().dirty], [['bob', 'dave', 'carol', 'Zed'], true]);
  eq('what is saved', g.get(), { access: 'list', allowed: ['Zed', 'bob', 'carol'] });
  g.follow({ access: 'anyone' });
  eq('a change from elsewhere leaves what isn’t saved', now().ticked.has('bob'), true);
  g.keep();
  eq('saved', [now().dirty, now().saved], [false, true]);
  g.follow({ access: 'list', allowed: ['bob', 'carol', 'Zed'] });
  eq('...still, when the room says the same', now().saved, true);
  g.follow({ access: 'anyone' });
  eq('...not once it has something else', [now().only, now().saved], [false, false]);
  g.pickOnly(true);
  g.pickOnly(false);
  eq('picked and back again is no change', now().dirty, false);

  const sent: unknown[] = [];
  let reached = true,
    made = 0,
    sure = false,
    deleted: { ok: () => void; no: (e: Error) => void } | null = null;
  const questions: string[] = [];
  const its = createThisRoom({
      send: m => reached && !!sent.push(parseJson(JSON.stringify(m))),
      guests: () => (made++, createGuests({ me: 'alice', accounts })),
      sure: q => (questions.push(q.title), Promise.resolve(sure)),
      remove: () => new Promise((ok, no) => (deleted = { ok, no }))
    }),
    room = () => its.store.get();
  its.follow({ name: 'Film Night', by: 'bob' }, 'alice', true);
  eq('somebody else’s room: no word on who can join', [room().mine, room().guests, made], [false, null, 0]);
  its.rename('');
  eq('...whose name only bob takes away', sent, []);
  its.rename(' Movie Night ');
  eq('...and anyone changes', [sent, room().name], [[{ type: 'room-meta', name: 'Movie Night' }], 'Movie Night']);
  its.change({ dropPause: false });
  eq('a setting: sent alone', sent.at(-1), { type: 'room-meta', dropPause: false });
  reached = false;
  its.change({ dropPause: true });
  eq('not reached: as it was', room().watching.dropPause, false);
  reached = true;
  its.follow({ name: 'Den', by: 'alice', access: 'list', allowed: ['bob'] }, 'alice', true);
  its.follow({ name: 'Den', by: 'alice', access: 'list', allowed: ['bob'] }, 'alice', true);
  eq('one’s own: made once, and Jellyfin asked once', [room().mine, made, lists.length], [true, 1, 2]);
  its.saveGuests();
  eq('...saved', sent.at(-1), { type: 'room-meta', access: 'list', allowed: ['bob'] });
  its.rename('');
  eq('...its name taken away', sent.at(-1), { type: 'room-meta', name: '' });
  const doomed = () => [room().deleting, room().note];
  await its.remove();
  eq('Delete: asked, and not done', [questions, deleted], [['Delete this room for everyone?'], null]);
  sure = true;
  void its.remove();
  await settled();
  eq('...done once it is sure', [!!deleted, ...doomed()], [true, true, '']);
  await its.remove();
  eq('...and asked no more while it goes', questions.length, 2);
  there<{ no: (e: Error) => void } | null>(deleted).no(offline());
  await settled();
  eq('...or it says why not', doomed(), [false, "Couldn't delete it. Can't reach the server. Try again in a moment."]);
  void its.remove();
  await settled();
  eq('...until the next try', doomed(), [true, '']);
}

// ---- the rooms ----
const card = (id: string, more?: Partial<Card>): Card => ({ id, people: [], active: 1, ...more });
async function lobby() {
  const s = server(),
    jf: { path: string; ok: (x: unknown) => void }[] = [],
    painted: (Theme | null | undefined)[] = [];
  let out = 0,
    admin: boolean | null = null;
  const l = createLobby({
      api: s.api,
      jf: path => new Promise(ok => jf.push({ path, ok })),
      user: () => 'u1',
      admin: on => (admin = on),
      paint: t => painted.push(t),
      signedOut: () => out++
    }),
    now = () => l.store.get();
  const lastAsked = () => there(jf.at(-1));
  const answer = async (i: number, rooms: Card[], more?: object) => (s.at(i).ok({ rooms, ...more }), settled());

  void l.load();
  void l.load();
  await answer(1, [card('a', { theme: { accent: '#ff0000' } }), card('b')], { admin: true });
  await answer(0, [card('old')]);
  eq(
    'the newer answer, whichever comes last',
    [now().rooms.map(c => c.id), now().featured, admin],
    [['a', 'b'], 'a', true]
  );
  eq('the first picture settles in', [now().kind, now().first], ['rooms', true]);
  eq('in the featured room’s colors', painted, [{ accent: '#ff0000' }]);

  l.hover('b');
  mock.timers.tick(100);
  l.hover(null);
  mock.timers.tick(500);
  eq('a mouse on its way over a row: nothing', now().featured, 'a');
  l.hover('b');
  mock.timers.tick(200);
  eq('resting on it: featured, in its colors', [now().featured, painted.at(-1)], ['b', null]);
  l.feature('a');
  l.slid();
  l.hover('b');
  mock.timers.tick(200);
  eq('a row that slid under the mouse isn’t pointed at', now().featured, 'a');

  const drawn = painted.length;
  l.feature('b');
  void l.load();
  await answer(2, [card('b', { item: 'm1' }), card('a')]);
  eq(
    'what is on is asked of Jellyfin before it shows',
    [jf.length, jf[0]?.path, now().rooms[0]?.item],
    [1, '/Items?userId=u1&Ids=m1', undefined]
  );
  there(jf[0]).ok({ Items: [{ Id: 'm1', Name: 'Airplane!', Type: 'Movie' }] });
  await settled();
  eq(
    '...then both, the featured room kept, its colors not set again',
    [now().rooms[0]?.item, now().items.get('m1')?.Name, now().featured, painted.length],
    ['m1', 'Airplane!', 'b', drawn + 1]
  );
  void l.load();
  await answer(3, [card('c', { item: 'm1' })]);
  eq('known already: not asked again; the featured one gone: the first', [jf.length, now().featured], [1, 'c']);

  void l.load();
  s.last().no(offline());
  await settled();
  eq('not reached: said', now().kind, 'failed');
  void l.load();
  s.last().no(signedOut());
  await settled();
  eq('signed out: the sign-in page', [out, now().kind], [1, 'failed']);
  void l.load();
  await answer(6, []);
  eq('no rooms: its picks first', [now().kind, lastAsked().path], ['wait', '/Shows/NextUp?userId=u1&Limit=12']);
  lastAsked().ok({ Items: [] });
  await settled();
  assert.match(lastAsked().path, /SortBy=DateCreated/, 'nothing next up: what is new');
  lastAsked().ok({ Items: [{ Id: 'n1', Name: 'New', Type: 'Series' }] });
  await settled();
  await answer(7, []);
  eq(
    'the invitation, with them; no first picture any more',
    [now().kind, now().suggest, now().first],
    [
      'invite',
      { items: [{ Id: 'n1', Name: 'New', Type: 'Series' }], heading: 'Start one with something new in Jellyfin' },
      false
    ]
  );
  void l.load();
  await answer(8, []);
  eq('asked for once', jf.length, 3);

  void l.load();
  await answer(9, [card('d', { item: 'm9' })]);
  mock.timers.tick(15000);
  void l.load();
  lastAsked().ok({ Items: [{ Id: 'm9', Name: 'Slow', Type: 'Movie' }] });
  await settled();
  eq(
    'Jellyfin slower than the next look: what it said shows all the same',
    [now().rooms[0]?.id, now().items.get('m9')?.Name],
    ['d', 'Slow']
  );
}

// ---- what is said of a room ----
{
  const items = new Map<string, Item>([
      ['m1', { Id: 'm1', Type: 'Movie', Name: 'Airplane!' }],
      ['s1', { Id: 's1', Type: 'Series', Name: 'Frasier' }],
      ['s2', { Id: 's2', Type: 'Series', Name: 'Cheers' }],
      ['s3', { Id: 's3', Type: 'Series', Name: 'Taxi' }]
    ]),
    room = (people: string[], phase?: string, active = 0, item = 'm1', shows?: Card['shows']): Card => ({
      id: 'r',
      people,
      item,
      phase,
      active,
      shows
    });
  const cards: [name: string, o: Card, now: number, want: string][] = [
    ["people and what's on", room(['alice', 'bob'], 'playing'), 100, 'alice, bob here · watching Airplane!'],
    ['paused', room(['alice'], 'paused'), 100, 'alice here · on Airplane!'],
    ['empty', room([], undefined, 1000, ''), 8200, 'Nothing on yet · used 2 h ago'],
    ['empty, left at an item', room([], 'paused', 1000), 8200, 'Airplane! · used 2 h ago'],
    [
      'empty, its shows',
      room([], undefined, 1000, '', [{ series: 's1' }, { movie: 'm1' }]),
      8200,
      'Frasier, Airplane! · used 2 h ago'
    ],
    [
      'empty, many shows',
      room([], undefined, 1000, '', [{ series: 's1' }, { series: 's2' }, { series: 's3' }, { movie: 'm1' }]),
      1000,
      'Frasier, Cheers and 2 more · used just now'
    ],
    ["empty, its shows' names not in yet", room([], undefined, 1000, '', [{ series: 'x9' }]), 1000, 'used just now']
  ];
  for (const [name, o, now, want] of cards) eq('card: ' + name, cardLine(o, items, now), want);
  const heroes: [name: string, o: Card, now: number, live: boolean, who: string, on: string][] = [
    [
      'two here, watching',
      room(['alice', 'bob'], 'playing'),
      100,
      true,
      'alice and bob are here',
      'Watching Airplane!'
    ],
    ['three here, paused', room(['a', 'b', 'c'], 'paused'), 100, true, 'a, b and c are here', 'Paused on Airplane!'],
    ['one here, paused', room(['alice'], 'paused'), 100, true, 'alice is here', 'Paused on Airplane!'],
    ['empty', room([], 'paused', 1000), 8200, false, 'No one here · last used 2 h ago', 'Left off at Airplane!'],
    ['waiting for someone', room(['a'], 'waiting'), 1, true, 'a is here', 'Starting Airplane!'],
    ['nothing on', room([], undefined, 1000, ''), 1000, false, 'No one here · last used just now', 'Nothing on yet'],
    [
      'its shows',
      room([], undefined, 1000, '', [{ series: 's2' }]),
      1000,
      false,
      'No one here · last used just now',
      'Cheers'
    ]
  ];
  for (const [name, o, now, live, who, on] of heroes) eq('hero: ' + name, heroLines(o, items, now), { live, who, on });
}

// ---- the square an account picture is ----
{
  const sq = (...a: Parameters<typeof cropSquare>) => {
    const s = cropSquare(...a);
    return [s.x, s.y, s.side];
  };
  eq('cropSquare: the middle of a wide one', sq(400, 200, 1, 200, 100), [100, 0, 200]);
  eq('cropSquare: the middle of a tall one', sq(200, 400, 1, 100, 200), [0, 100, 200]);
  eq('cropSquare: never past an edge', sq(400, 200, 1, 9999, -50), [200, 0, 200]);
  eq('cropSquare: zoomed in, around the point', sq(400, 200, 4, 300, 150), [275, 125, 50]);
  eq('cropSquare: zoomed in, into the corner', sq(400, 200, 4, 0, 0), [0, 0, 50]);
  eq('cropSquare: never wider than the picture', sq(400, 200, 0.2, 200, 100), [100, 0, 200]);
}

// ---- a row of cards ----
eq(
  'as many as fit, a gap less than cards',
  [fitOf(700, 220, 20, 1).cols, fitOf(699, 220, 20, 1).cols, fitOf(100, 220, 20, 0)],
  [3, 2, { cols: 1, rows: 1 }]
);
eq('the page a card is on', pagingOf(12, { cols: 3, rows: 2 }, 7), { per: 6, pages: 2, page: 1 });
eq('...with fewer cards now: the last', pagingOf(4, { cols: 3, rows: 1 }, 11).page, 1);
eq('...with none: one empty page', pagingOf(0, { cols: 3, rows: 1 }, 0), { per: 3, pages: 1, page: 0 });
const presses: [key: string, i: number, cols?: number][] = [
  ['ArrowRight', 1],
  ['ArrowDown', 1, 3],
  ['ArrowUp', 1, 3],
  ['End', 1],
  ['Home', 1],
  ['a', 1],
  ['ArrowLeft', -1]
];
eq(
  'keys: along, by a row, and no further than the ends',
  presses.map(([key, i, cols]) => stepTo(key, i, 6, cols)),
  [2, 4, 0, 5, 0, undefined, undefined]
);

// ---- New room ----
async function newRoom() {
  const s = server(),
    previews: (Theme | null | undefined)[] = [],
    made: [id: string, kept: readonly (readonly [string, unknown])[]][] = [],
    next: ((episode: string) => void)[] = [];
  const room = createNewRoom({
    api: s.api,
    library: {
      nextUp: () => new Promise(ok => next.push(ok)),
      seasons: () => Promise.resolve([]),
      episodes: () => Promise.resolve([]),
      seasonOf: () => Promise.resolve(undefined),
      find: () => Promise.resolve([])
    },
    where: () => '',
    guests: () => createGuests({ me: 'alice', accounts: () => Promise.resolve([]) }),
    rooms: () => [{ theme: null }], // (one has the colors a page starts with)
    preview: t => previews.push(t),
    made: (...a) => made.push(a)
  });
  room.open();
  const form = there(room.store.get().form);
  room.open();
  eq('open already: the same form', room.store.get().form === form, true);
  const color = previews.at(-1)?.accent;
  assert.match(color ?? '', /^#[0-9a-f]{6}$/, 'the page in a color of the new room’s own');
  form.add({ Id: 's1', Name: 'Frasier', Type: 'Series' });
  form.add({ Id: 's1', Name: 'Frasier', Type: 'Series' });
  form.add({ Id: 'm1', Name: 'Airplane!', Type: 'Movie' });
  next.forEach(ok => ok('e4'));
  await settled();
  const rows = () => form.store.get().rows.map(r => r.id);
  eq('picked twice, listed once', rows(), ['m1', 's1']);
  form.moveUp('s1');
  form.moveUp('s1');
  eq('moved up, and no further', rows(), ['s1', 'm1']);
  form.pickWhole('m1', true);
  form.rename(' Friday ');
  form.watch({ emoteSets: ['x'] });
  void form.save();
  void form.save();
  eq('sent once', [s.asked.length, form.store.get().saving], [1, true]);
  const { body } = s.last(),
    duck: unknown = Reflect.get(there(body), 'duck');
  eq('what is sent: a movie’s download is this browser’s own', body, {
    name: 'Friday',
    shows: [{ series: 's1', next: 'e4' }, { movie: 'm1' }],
    dropPause: true,
    duck,
    emoteSets: ['x'],
    theme: { accent: color },
    access: 'anyone',
    allowed: []
  });
  s.last().no(offline());
  await settled();
  eq(
    'not made: said, and to be sent again',
    [form.store.get().note, made, form.store.get().saving],
    ["Couldn't create the room. Can't reach the server. Try again in a moment.", [], false]
  );
  void form.save();
  eq('...with nothing said of the last try', form.store.get().note, '');
  s.last().ok({ id: 'r9' });
  await settled();
  eq(
    'made: into it, with what this browser keeps',
    [made[0]?.[0], made[0]?.[1].map(([k]) => k)],
    ['r9', ['wp_room_theme', 'wp_lc_whole:m1']]
  );
  const { length } = s.asked;
  void form.save();
  eq('...and no second one while its page loads', [form.store.get().saving, s.asked.length], [true, length]);
  form.takeOff('s1');
  eq('taken off', rows(), ['m1']);
  room.close();
  eq('closed: the page in its own colors', [room.store.get().form, previews.at(-1)], [null, undefined]);
}

// ---- what is asked of the server ----
async function http() {
  const asked: [url: string, init: { body?: unknown; headers?: { 'Content-Type'?: string } }][] = [];
  let answer: () => Response;
  mock.method(
    globalThis,
    'fetch',
    (...[url, init]: (typeof asked)[number]) => (asked.push([url, init]), Promise.resolve(answer()))
  );
  const R = { BASE: '/b', A: { token: 't' } },
    api = apiOf(R);
  answer = () => Response.json({ rooms: [card('a'), { id: 3 }], admin: true });
  eq('a room that makes no sense is left out', readRooms(await api('GET', '/rooms.json')), {
    rooms: [card('a')],
    admin: true
  });
  answer = () => new Response(null, { status: 204 });
  eq('nothing to say', await api('POST', '/x', { a: 1 }), null);
  eq(
    'JSON, with the sign-in',
    [asked[1]?.[0], asked[1]?.[1].body, asked[1]?.[1].headers],
    ['/b/x', '{"a":1}', { 'X-Jellyfin-Token': 't', 'Content-Type': 'application/json' }]
  );
  const jpeg = new Blob(['x'], { type: 'image/jpeg' });
  await api('POST', '/x', jpeg);
  eq(
    'a picture as it is',
    [asked[2]?.[1].body === jpeg, asked[2]?.[1].headers?.['Content-Type']],
    [true, 'image/jpeg']
  );
  answer = () => new Response(null, { status: 401 });
  await assert.rejects(api('GET', '/x'), { code: 'auth' }, 'signed out');
  answer = () => new Response('full', { status: 507 });
  await assert.rejects(
    api('GET', '/x'),
    (e: unknown) => e instanceof HttpError && e.code === 'http' && e.res.status === 507,
    'an answer that says why'
  );
  mock.restoreAll();

  const s = server(),
    isAdmin = adminOf(s.api);
  const first = isAdmin();
  s.last().no(offline());
  eq('an administrator? not reached: no', await first, false);
  const second = isAdmin();
  s.last().ok({ admin: true });
  eq('...asked again, then never', [await second, await isAdmin(), s.asked.length], [true, true, 2]);
}

for (const part of [you, placing, rooms, lobby, newRoom, http]) await part();
console.log('all homepage tests passed');
