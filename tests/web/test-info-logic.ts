// The room's info view (web/src/room/info/): which of its pages is up, what each one says, and who has the right half
// of the stage. R (web/src/room/page/core.ts) has here only what the view asks of it, and the page a few elements.
// Run: node tests/web/test-info-logic.ts
import assert from 'node:assert';
import { mock } from 'node:test';
import type { Item } from '../../web/src/shared/jellyfin.ts';
import { loosely, there } from './typed.ts';

mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e6 });
const eq = (name: string, got: unknown, want: unknown) => assert.deepStrictEqual(got, want, name);
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

// ---- a page with nothing but what the view asks of it ----
const events: string[] = [],
  focused: string[] = [],
  done: string[] = [],
  asked: string[] = [];
const element = (id: string) => ({ id, focus: () => focused.push(id) });
class HTMLElement {}
Object.assign(globalThis, {
  HTMLElement,
  document: { getElementById: element },
  Event: class {
    readonly type: string;
    constructor(type: string) {
      this.type = type;
    }
  }
});
const ep = (id: string, n: number, more?: Partial<Item>): Item => ({
  Id: id,
  Type: 'Episode',
  Name: 'Episode ' + n,
  SeriesId: id.split('-')[0],
  SeriesName: 'Show ' + id.split('-')[0],
  ParentIndexNumber: 1,
  IndexNumber: n,
  Overview: 'About ' + id,
  ...more
});
const ITEMS = new Map<string, Item>();
for (const x of [
  {
    Id: 'a',
    Type: 'Series',
    Name: 'Show a',
    Overview: 'About a',
    BackdropImageTags: ['b'],
    ImageTags: { Logo: 'l' }
  },
  { Id: 'b', Type: 'Series', Name: 'Show b', Overview: 'About b', ProductionYear: 2019 },
  { Id: 'film', Type: 'Movie', Name: 'A Film', ProductionYear: 2021, RunTimeTicks: 6e10, Overview: 'About film' },
  ep('a-1', 1),
  ep('a-2', 2, { UserData: { PlaybackPositionTicks: 754e7 } }),
  ep('b-5', 5, { Overview: undefined })
])
  ITEMS.set(x.Id, x);
const known = (id: string): Promise<Item> => {
  const x = ITEMS.get(id);
  return x ? Promise.resolve(x) : Promise.reject(new Error('gone'));
};
let answers = known;
const does =
  (op: string) =>
  (...args: unknown[]) =>
    void done.push([op, ...args].join(' '));
/** What of R changes here. */
interface Changing {
  A: { user: string } | null;
  joined: boolean;
  present: string[];
  who: object[];
  fresh: boolean;
  roomMeta: { name?: string };
  SHOWS: object[];
  TL: object | null;
  P: object | null;
  statusText: () => string;
}
const room: Changing = {
  A: { user: 'u1' },
  joined: true,
  present: ['Alice'],
  who: [{ user: 'alice', name: 'Alice', pic: '' }],
  fresh: false,
  roomMeta: {},
  SHOWS: [],
  TL: null,
  P: null,
  statusText: () => ''
};
const R = Object.assign(room, {
  BASE: '/wp',
  JF: 'http://jf',
  me: 'alice',
  myName: 'Alice',
  sNow: () => Date.now(),
  item(id: string) {
    asked.push(id);
    return answers(id);
  },
  startItem: does('start'),
  togglePlay: does('toggle'),
  playNext: does('next'),
  playAgain: does('again'),
  openSettings: does('settings')
});
const win: Record<'innerWidth' | 'devicePixelRatio', number> & { __wpOverlay?: object } = {
  innerWidth: 1280,
  devicePixelRatio: 1
};
Object.assign(globalThis, {
  window: Object.assign(win, {
    dispatchEvent: (e: { type: string }) => events.push(e.type),
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms)
  })
});

// (only now: they read the page as they load)
const { setRoom } = await import('../../web/src/room/page/core.ts');
loosely(setRoom, R);
const { createInfoView } = await import('../../web/src/room/info/view.ts');
const { wheelBy } = await import('../../web/src/room/info/reel.ts');

/** A view of its own on a stage that writes down what it was told. */
function make() {
  const stage: {
    mode: string | null;
    linger: number;
    short: boolean;
    art?: string | null;
    small: boolean;
    on: boolean;
    shut: boolean;
  } = { mode: null, linger: 0, short: false, small: false, on: false, shut: false };
  const view = createInfoView({
    show: (mode, linger) => Object.assign(stage, { mode, linger }),
    look: (_, short) => Object.assign(stage, { short }),
    backdrop: art => (stage.art = art),
    shut: () => (stage.shut = true),
    picture: (small, on) => Object.assign(stage, { small, on })
  });
  const says = () => view.store.get().says,
    words = () => there(says());
  return {
    view,
    stage,
    says,
    words,
    acts: () => words().acts.map(x => (x.primary ? '*' : '') + x.k + ': ' + x.label),
    press: (k: string) => view.press(there(words().acts.find(x => x.k === k))),
    tiles() {
      const { strip } = words();
      return strip?.tiles.map(x => (x.id === strip.at ? '*' : '') + x.name + ': ' + x.next) ?? null;
    }
  };
}
const tl = (o: object) => ({ item: 'a-1', phase: 'paused', pos: 0, at: 0, why: '', queue: [], ...o });
function fresh(o: Partial<Changing>) {
  const anew: Partial<Changing> = {
    SHOWS: [],
    TL: null,
    P: null,
    roomMeta: {},
    fresh: false,
    joined: true,
    statusText: () => ''
  };
  Object.assign(R, anew, o);
  mock.timers.tick(10000); // (what the views before this one were waiting for)
  for (const list of [events, focused, done, asked]) list.length = 0;
}
const SHOW_A = { series: 'a', next: 'a-2' },
  FILM = { movie: 'film' },
  SHOW_B = { series: 'b', next: null };
const LIST = [SHOW_A, FILM, SHOW_B];

// ---- nothing on, nothing listed ----
{
  fresh({ joined: false });
  const v = make();
  v.view.draw();
  eq('not before the room has answered', [v.view.shown(), v.stage.mode], [false, null]);
  R.joined = true;
  v.view.draw();
  eq(
    'then the lobby, and the call may have its half',
    [v.stage.mode, events],
    ['lobby', ['wp-callslot', 'wp-infoview']]
  );
  eq('how to start', v.acts(), ['*find: Find something to play', 'shows: Choose shows']);
  eq('no name: it says what is up', [v.words().title.name, v.stage.art], ['Nothing on yet', null]);
  R.fresh = true;
  v.view.draw();
  eq(
    'a link that led to no room: said, with the same to do',
    [v.words().title.name, /^No room has this link/.test(v.words().over), v.acts().length],
    ['A new room', true, 2]
  );
  R.roomMeta = { name: 'Friday' };
  v.view.draw();
  eq('a name takes the title', [v.words().title.name, v.words().over.slice(0, 16)], ['Friday', 'Nothing on yet. ']);
  v.press('find');
  v.press('shows');
  eq('what they do', [focused, done], [['wp-search'], ['settings shows']]);
  eq('alone', v.words().here, {
    faces: [{ user: 'alice', name: 'Alice', color: 'hsl(0, 70%, 66%)', pic: '' }],
    more: 0,
    text: 'Just you here so far',
    live: false
  });
}

// ---- the lobby, one of the room's shows ----
{
  fresh({ SHOWS: LIST });
  const v = make();
  v.view.draw();
  eq(
    'nothing is said before Jellyfin has',
    [v.says(), v.stage.art, asked],
    [null, undefined, ['a', 'a-2', 'film', 'b']]
  );
  await settle();
  eq('each is asked for once', asked.length, 4);
  eq('the first of them, with its next episode', v.words().episode, {
    name: 'Episode 2',
    where: 'Up next: season 1, episode 2 · at 12:34'
  });
  eq('the words are the episode’s', [v.words().title.name, v.words().over], ['Show a', 'About a-2']);
  eq(
    'its pictures',
    [v.stage.art, v.words().title.logo],
    [
      'http://jf/Items/a/Images/Backdrop/0?tag=b&maxWidth=1440&quality=85',
      'http://jf/Items/a/Images/Logo?tag=l&maxWidth=800&quality=85'
    ]
  );
  eq('Play', v.acts(), ['*play: Play for the room']);
  eq('the strip', v.tiles(), ['*Show a: S1E2 Episode 2 · at 12:34', 'A Film: Movie · 2021', 'Show b: All watched']);
  v.press('play');
  eq('an episode goes on where it was left', done.splice(0), ['start a-2 true']);
  eq('once, until the room has answered', v.view.store.get().starting, 'a-2');
  mock.timers.tick(4000);
  eq('...or for four seconds', v.view.store.get().starting, null);
  v.view.lookAt('film');
  eq('another one', [v.words().title.name, v.words().episode, v.words().strip?.at], ['A Film', null, 'film']);
  v.press('play');
  eq('a movie starts anew', done.splice(0), ['start film false']);
  v.view.lookAt('b');
  eq('all watched', [v.words().allWatched, v.words().over, v.acts()], [true, 'About b', ['*shows: Choose an episode']]);
  // the list changes under the one looked at
  R.SHOWS = [SHOW_B, SHOW_A, FILM];
  v.view.draw();
  eq('it stays the one looked at, wherever it is in the list', v.words().title.name, 'Show b');
  R.SHOWS = [SHOW_A];
  v.view.draw();
  eq('one that went: the first; a list of one has no strip', [v.words().title.name, v.tiles()], ['Show a', null]);
}

// ---- the overlay's call, chat and stickers ----
{
  fresh({ SHOWS: LIST });
  const v = make();
  v.view.draw();
  await settle();
  let overlay = { chat: false, unread: 2, inCall: false, members: ['Bob'], canCall: true };
  win.__wpOverlay = { view: () => ({ ...overlay }) };
  v.view.draw();
  const now = v.words();
  eq('the overlay', [now.together?.who, now.together?.unread], ['Bob is in a call', 2]);
  overlay = { ...overlay, inCall: true };
  v.view.draw();
  eq('in the call oneself: nobody to join', v.words().together?.who, '');
  delete win.__wpOverlay;
  v.view.draw();
  eq('no overlay, no buttons for it', v.words().together, null);
}

// ---- an item comes on by itself ----
{
  fresh({ SHOWS: LIST });
  const v = make();
  R.TL = tl({ phase: 'waiting' });
  R.statusText = () => 'Waiting for Bob';
  v.view.draw();
  eq('its card, blank until it is known', [v.stage.mode, v.stage.short, v.says()], ['card', true, null]);
  await settle();
  eq(
    'words alone',
    [v.words().title.name, v.words().episode, v.words().doing, v.words().acts, v.words().here],
    ['Show a', { name: 'Episode 1', where: 'Season 1, episode 1' }, 'alone', [], null]
  );
  eq('what the room is doing', v.view.store.get().doing, 'Waiting for Bob');
  R.statusText = () => '';
  v.view.drawDoing();
  eq('...as it changes', v.view.store.get().doing, 'Starting…');
  eq('the call never has the half for it', [v.view.slotTaken(), events.includes('wp-callslot')], [false, false]);
  mock.timers.tick(600);
  v.view.played();
  eq('another item’s picture is not its picture', v.stage.mode, 'card');
  R.P = { item: 'a-1' };
  v.view.played();
  eq(
    'the picture is up, the words stay a while over it',
    [v.stage.mode, v.stage.linger, v.view.shown()],
    [null, 2000, false]
  );
  R.statusText = () => 'Playing';
  v.view.drawDoing();
  eq('...as they were', v.view.store.get().doing, 'Starting…');
  v.view.draw();
  eq('it does not come back', v.stage.mode, null);
  R.TL = tl({ item: 'b-5', phase: 'playing', pos: 3.5, at: Date.now() });
  v.view.draw();
  eq('well into it: no card', v.stage.mode, null);
  R.TL = tl({ item: 'a-2', phase: 'playing', pos: 2.5, at: Date.now() });
  v.view.draw();
  eq('at its start: one', v.stage.mode, 'card');
}

// ---- paused on the card ----
{
  fresh({ SHOWS: LIST, TL: tl({}) });
  const v = make();
  v.view.draw();
  await settle();
  eq(
    'the whole card',
    [v.stage.short, v.acts(), v.words().over, v.words().doing],
    [false, ['*play: Play for the room'], 'About a-1', 'beside']
  );
  eq('nobody has pressed play', v.view.store.get().doing, "Press play when everyone's here.");
  eq('what is on, and the others', v.tiles(), [
    '*Show a: On now · S1E2 Episode 2',
    'A Film: Movie · 2021',
    'Show b: All watched'
  ]);
  v.press('play');
  eq('Play goes on with it', done.splice(0), ['toggle button']);
  R.TL = tl({ pos: 90 });
  v.view.draw();
  eq('well into it', v.acts(), ['*play: Resume for the room']);
  R.TL = tl({ pos: 90, why: 'ended' });
  v.view.draw();
  eq('at its end', v.acts(), ['*play: Play again']);
  R.TL = tl({ pos: 90, why: 'ended', queue: ['a-2'] });
  v.view.draw();
  eq('...with one queued', v.acts(), ['*next: Play next', 'again: Play again']);
  v.press('next');
  v.press('again');
  eq('what they do', done.splice(0), ['next', 'again']);

  // another show, looked at from it
  R.TL = tl({ pos: 90 });
  v.view.lookAt('film');
  eq(
    'another show',
    [v.words().title.name, v.acts()],
    ['A Film', ['*play: Switch the room to this', 'back: Back to Show a']]
  );
  v.press('back');
  eq('and back', [v.words().title.name, v.acts()], ['Show a', ['*play: Resume for the room']]);
  v.view.lookAt('film');
  v.press('play');
  eq('a movie left part way goes on there', done.splice(0), ['start film true']);
  v.view.lookAt('a');
  eq('the tile of what is on is the card', v.acts(), ['*play: Resume for the room']);
  v.view.lookAt('film');
  R.TL = tl({ phase: 'waiting', pos: 90 });
  v.view.draw();
  eq('the room goes on: its card again', [v.words().title.name, v.tiles(), v.acts()], ['Show a', null, []]);
  R.SHOWS = [SHOW_A];
  R.TL = tl({ pos: 90 });
  v.view.draw();
  eq('only the show that is on: no strip', v.tiles(), null);
  R.SHOWS = [FILM];
  v.view.draw();
  eq('...one that is not: a strip', v.tiles(), ['A Film: Movie · 2021']);
}

// ---- the call's half of a card: only once the room has sat paused on it ----
{
  fresh({ TL: tl({}) });
  const v = make();
  v.view.draw();
  mock.timers.tick(2000);
  eq('not yet said', events.includes('wp-callslot'), false);
  mock.timers.tick(20);
  eq('after two seconds', [v.view.slotTaken(), events.filter(x => x === 'wp-callslot').length], [true, 1]);
  R.TL = tl({ phase: 'waiting' });
  v.view.draw();
  eq(
    'it keeps the half while the card is up',
    [v.view.slotTaken(), events.filter(x => x === 'wp-callslot').length],
    [true, 1]
  );
  R.P = { item: 'a-1' };
  v.view.played();
  eq('and gives it back with it', [v.view.slotTaken(), events.filter(x => x === 'wp-callslot').length], [false, 2]);
  R.TL = tl({ item: 'b-5' });
  v.view.draw();
  mock.timers.tick(1000);
  R.TL = tl({ item: 'b-5', phase: 'waiting' });
  v.view.draw();
  mock.timers.tick(5000);
  eq(
    'a short stop never moves the cameras',
    [v.view.slotTaken(), events.filter(x => x === 'wp-callslot').length],
    [false, 2]
  );
  R.TL = tl({ item: 'b-5' });
  v.view.draw();
  mock.timers.tick(2020);
  eq(
    'a longer one on the same card does',
    [v.view.slotTaken(), events.filter(x => x === 'wp-callslot').length],
    [true, 3]
  );
  R.P = { item: 'b-5' };
  v.view.played();
  mock.timers.tick(60000);
  R.TL = tl({ item: 'a-2' });
  v.view.draw();
  eq('the time paused on the picture is not the next card’s', v.view.slotTaken(), false);
}

// ---- the room's home, with an item on ----
{
  fresh({ SHOWS: LIST });
  const v = make();
  v.view.draw();
  eq('nothing on: the link leads out', v.view.goHome(), false);
  R.TL = tl({ phase: 'playing', pos: 600, at: Date.now() });
  v.view.draw();
  eq('a picture, and a way to the room’s home', [v.stage.mode, v.stage.small, v.stage.on], [null, false, true]);
  await settle();
  v.view.lookAt('film'); // (as it was left the last time)
  eq('there', [v.view.goHome(), v.view.goHome(), v.stage.mode, v.stage.small], [true, false, 'lobby', true]);
  await settle();
  eq(
    'what is on, with the episode on',
    [v.words().title.name, v.words().episode, v.acts()],
    ['Show a', { name: 'Episode 1', where: 'Season 1, episode 1' }, ['*back: Back to Show a']]
  );
  v.view.lookAt('b');
  eq('one with nothing to play: Back is as quiet as it', v.acts(), [
    'shows: Choose an episode',
    'back: Back to Show a'
  ]);
  v.press('back');
  eq('back to the picture', [v.stage.mode, v.stage.small, v.view.leaveHome()], [null, false, false]);
  v.view.goHome();
  v.view.lookAt('film');
  v.press('play');
  R.TL = tl({ item: 'film', phase: 'waiting' });
  v.view.draw();
  eq(
    'switched: its card, not the home',
    [done.splice(0), v.stage.mode, v.stage.small],
    [['start film true'], 'card', false]
  );
  R.TL = null;
  v.view.draw();
  R.TL = tl({ item: 'film', phase: 'playing', pos: 600, at: Date.now() });
  v.view.draw();
  eq('a room that stopped has left its home', v.stage.mode, null);
  R.SHOWS = [];
  v.view.goHome();
  await settle();
  eq('home without a list', v.acts(), ['*back: Back to A Film', 'find: Find something to play', 'shows: Choose shows']);
}

// ---- what is asked of Jellyfin ----
{
  fresh({ SHOWS: [SHOW_A] });
  const v = make();
  v.view.draw();
  await settle();
  ITEMS.set('a-2', ep('a-2', 2, { UserData: { PlaybackPositionTicks: 900e7 } }));
  asked.length = 0;
  R.TL = tl({});
  v.view.draw();
  eq('something else was on: where the next was left is asked again', asked, ['a-1', 'a-2']);
  R.TL = null;
  v.view.draw();
  eq('...and what is known is said until then', v.words().episode?.where, 'Up next: season 1, episode 2 · at 12:34');
  await settle();
  eq('then the new', v.words().episode?.where, 'Up next: season 1, episode 2 · at 15:00');
  // one that Jellyfin can't say now
  answers = () => Promise.reject(new Error('away'));
  v.view.ask('b-5');
  await settle();
  eq('nothing', v.view.item('b-5'), null);
  answers = known;
  v.view.ask('b-5');
  await settle();
  eq('asked again', v.view.item('b-5')?.Id, 'b-5');
  R.A = null;
  v.view.ask('film');
  eq('nobody signed in: nothing is asked', asked.at(-1), 'b-5');
  R.A = { user: 'u1' };
}

// ---- the people ----
{
  fresh({});
  const all = ['Alice', 'Bob', 'Carol', 'Dan', 'Eve', 'Fay'];
  R.present = all;
  R.who = all.map(name => ({ user: name.toLowerCase(), name, pic: name === 'Bob' ? 'a'.repeat(32) : '' }));
  const v = make();
  v.view.draw();
  const { faces, more, live } = there(v.words().here);
  eq('four faces, and how many more', [faces.map(x => x.name), more, live], [all.slice(0, 4), 2, true]);
  eq('a picture is this server’s', faces[1]?.pic, `/wp/pictures/${'a'.repeat(32)}.jpg`);
}

// ---- in between ----
{
  // the item on is known by the list alone, and the list's first is another one
  fresh({ SHOWS: [FILM, SHOW_A], TL: tl({ item: 'a-2', phase: 'playing', pos: 600, at: Date.now() }) });
  let late: (x: Item) => void = () => {};
  answers = id => (id === 'a-2' ? new Promise(yes => (late = yes)) : known(id));
  const v = make();
  v.view.goHome();
  await settle();
  eq('the show without its episode: its picture, no words', [!!v.stage.art, v.says()], [true, null]);
  late(there(ITEMS.get('a-2')));
  await settle();
  eq('then both', [v.words().title.name, v.acts()], ['Show a', ['*back: Back to Show a']]);
  answers = known;
  eq('from the picture to the lobby', events, ['wp-callslot', 'wp-infoview']);

  R.SHOWS = [SHOW_B];
  R.TL = tl({ item: 'b-5', phase: 'playing', pos: 600, at: Date.now() });
  v.view.draw();
  await settle();
  eq('the last episode is on: not watched yet', [v.words().allWatched, v.acts()], [false, ['*back: Back to Show b']]);
  eq('still up', events.length, 2);

  R.SHOWS = [];
  R.roomMeta = { name: 'Friday' };
  v.view.draw();
  eq('something is on', v.words().over.slice(0, 7), 'Search ');
  R.TL = null;
  v.view.draw();
  R.TL = tl({ item: 'b-5', phase: 'playing', pos: 600, at: Date.now() });
  v.view.draw();
  eq('the room stopped: its next item is not left for the home', v.stage.mode, null);
}
{
  fresh({ SHOWS: LIST, TL: tl({ pos: 90, queue: ['a-2'] }) });
  const v = make();
  v.view.draw();
  await settle();
  eq('one queued, and not at the end', v.acts(), ['*play: Resume for the room']);
  v.view.lookAt('film');
  v.view.goHome();
  v.view.leaveHome();
  eq('home and back: the card of what is on', v.acts(), ['*play: Resume for the room']);
  eq('one page of the view after another: it has been up', events.filter(x => x === 'wp-infoview').length, 1);
  v.view.lookAt('film');
  R.TL = tl({ item: 'b-5', pos: 90 });
  v.view.draw();
  await settle();
  eq('another item: its own card', v.words().title.name, 'Show b');
  R.TL = tl({ item: 'b-5', why: 'ended' });
  R.statusText = () => 'The end';
  v.view.draw();
  eq('over, at 0', v.view.store.get().doing, 'The end');
}

// ---- the strip's wheel ----
const turn = (deltaY: number, at: number, o?: object) => wheelBy({ deltaX: 0, deltaY, deltaMode: 0, ...o }, at, 500);
eq('the wheel turns it', [turn(100, 0), turn(-100, 500), turn(3, 0, { deltaMode: 1 })], [100, -100, 120]);
eq('at its ends the page has it', [turn(-100, 0), turn(100, 499.5)], [0, 0]);
eq('sideways is the browser’s own', turn(5, 100, { deltaX: 50 }), 0);
eq('all of it is in sight', wheelBy({ deltaX: 0, deltaY: 100, deltaMode: 0 }, 0, 0), 0);
console.log('ok: info view');
