// What a list of shows is made of (web/src/shows/), for New room and for Settings, Shows: the search, and the lists a
// show's episode is picked in. Then the room's list (web/src/room/shows/), on a stub of what room.js shares.
// Run: node tests/web/test-shows-logic.ts
import assert from 'node:assert';
import { mock } from 'node:test';
import { createShowList, rowKeys } from '../../web/src/room/shows/list.ts';
import type { Item } from '../../web/src/shared/jellyfin.ts';
import type { CopyUser, ShowWire } from '../../web/src/shared/protocol.gen.ts';
import { number, shape, text } from '../../web/src/shared/shape.ts';
import { createEpisodePicker } from '../../web/src/shows/episode-picker.ts';
import { libraryOf } from '../../web/src/shows/library.ts';
import { createSearch } from '../../web/src/shows/search.ts';
import { sizeText } from '../../web/src/shared/size.ts';
import { resultText, wholeText } from '../../web/src/shows/words.ts';
import { loosely, there } from './typed.ts';

mock.timers.enable({ apis: ['setTimeout', 'Date'] });
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const eq = (name: string, got: unknown, want: unknown) => assert.deepStrictEqual(got, want, name);
/** An answer the test gives when it likes. */
const later = <T>() => {
  let yes: (x: T) => void = () => {},
    no: (e: Error) => void = () => {};
  const answer = new Promise<T>((resolve, reject) => ([yes, no] = [resolve, reject]));
  return { answer, yes, no };
};

// ---- what is asked of Jellyfin ----
{
  const asked: string[] = [],
    say = new Map<string, unknown>();
  const library = libraryOf({
    A: { user: 'u1' },
    jf: path => {
      asked.push(path);
      return Promise.resolve([...say].find(([k]) => path.includes(k))?.[1] ?? {});
    },
    item: id => Promise.resolve({ Id: id, SeasonId: 's1-2' })
  });
  eq('nothing in the answer is nothing found', await library.find('a & b'), []);
  assert.match(asked.pop() ?? '', /userId=u1&searchTerm=a%20%26%20b&IncludeItemTypes=Series,Movie/);
  eq('no Next Up and no episode', await library.nextUp('s1'), null);
  eq('...both were asked for', asked.splice(0).length, 2);
  say.set('/Shows/s1/Episodes', { Items: [{ Id: 'e1' }] });
  eq('no Next Up: the first episode', await library.nextUp('s1'), 'e1');
  say.set('/Shows/NextUp', { Items: [{ Id: 'e5' }] });
  eq('the Next Up', await library.nextUp('s1'), 'e5');
  eq('an episode knows its season', await library.seasonOf('e5'), 's1-2');
}

// ---- the search ----
{
  const asks: (Omit<ReturnType<typeof later<Item[]>>, 'answer'> & { term: string })[] = [];
  const search = createSearch({
    find: term => {
      const l = later<Item[]>();
      asks.push({ term, ...l });
      return l.answer;
    }
  });
  const now = () => {
    const { term, found, none } = search.store.get();
    return [term, found.map(x => x.Id).join(), none];
  };
  search.type('a');
  mock.timers.tick(1000);
  eq('one letter asks nothing', asks.length, 0);
  search.type('龍');
  mock.timers.tick(1000);
  eq('unless it is a whole word', [asks.length, asks.pop()?.term], [1, '龍']);
  search.type('al');
  mock.timers.tick(200);
  search.type('alp ');
  mock.timers.tick(249);
  eq('not while somebody types', asks.length, 0);
  mock.timers.tick(1);
  eq('then once, for what is there', [asks.length, asks[0]?.term], [1, 'alp']);
  search.type('alph');
  mock.timers.tick(250);
  there(asks[1]).yes([{ Id: 'new' }]);
  await settle();
  there(asks[0]).yes([{ Id: 'old' }]);
  await settle();
  eq('a slow older answer never takes the place of a newer one', now(), ['alph', 'new', false]);
  search.type('alpha');
  mock.timers.tick(250);
  eq('what was found stays until the next answer', now(), ['alpha', 'new', false]);
  there(asks[2]).no(new Error('down'));
  await settle();
  eq('...and when there is none', now(), ['alpha', 'new', false]);
  search.type('alphaz');
  mock.timers.tick(250);
  there(asks[3]).yes([]);
  await settle();
  eq('nothing by that name', now(), ['alphaz', '', true]);
  search.type('beta');
  mock.timers.tick(250);
  search.clear();
  there(asks[4]).yes([{ Id: 'late' }]);
  await settle();
  eq('one was picked: an answer that comes after is let go', now(), ['', '', false]);
  search.type('gamma');
  search.clear();
  mock.timers.tick(1000);
  eq('...and nothing more is asked', asks.length, 5);
}

// ---- a show's season and episode ----
const episode = (id: string, n: number, Played: boolean): Item => ({
  Id: id,
  Name: 'Part ' + n,
  IndexNumber: n,
  UserData: { Played }
});
const SEASONS = [{ Id: 's1', Name: 'Season 1' }, { Id: 's2', IndexNumber: 2 }, { Id: 's3' }];
const EPISODES = new Map<string, Item[]>([
  ['s1', [episode('1-1', 1, true), episode('1-2', 2, true)]],
  ['s2', [episode('2-1', 1, true), episode('2-2', 2, false), episode('2-3', 3, false)]],
  ['s3', []]
]);
interface Made {
  picks: (string | null)[];
  asked: string[];
  takes: boolean;
  down: boolean;
  slow?: ReturnType<typeof later<void>>;
}
function made(o?: Partial<Parameters<typeof createEpisodePicker>[0]>) {
  const t: Made = { picks: [], asked: [], takes: true, down: false };
  const say = (what: string) => {
    t.asked.push(what);
    return t.down ? Promise.reject(new Error('down')) : (t.slow?.answer ?? Promise.resolve());
  };
  const picker = createEpisodePicker({
    series: 'show',
    library: {
      seasons: () => say('seasons').then(() => SEASONS),
      episodes: (_, season) => say(season).then(() => there(EPISODES.get(season))),
      seasonOf: id => Promise.resolve('s' + id[0])
    },
    where: e => (e.Id === '2-2' ? ' · at 1:00' : ''),
    onPick: id => {
      t.picks.push(id);
      return t.takes;
    },
    ...o
  });
  const now = () => {
    const { season, episodes, episode } = picker.store.get();
    return [season, episodes?.length ?? null, episode];
  };
  return Object.assign(t, { picker, now });
}
{
  const t = made();
  eq('empty until it is asked for', [t.now(), t.asked], [['', null, ''], []]);
  t.picker.follow('2-2');
  await settle();
  eq("the show's episode, in its season", [t.now(), t.picks], [['s2', 3, '2-2'], []]);
  eq(
    'each says its number, name, whether it was watched and where it was left',
    there(t.picker.store.get().episodes).map(e => e.text),
    ['E1 Part 1 ✓', 'E2 Part 2 · at 1:00', 'E3 Part 3']
  );
  eq(
    'the seasons, one without a name too',
    t.picker.store.get().seasons.map(s => s.text),
    ['Season 1', 'Season 2', 'Season ?']
  );
  t.asked.length = 0;
  t.picker.follow('2-2');
  await settle();
  eq('nothing new: nothing asked', t.asked, []);
  t.picker.follow('2-2', true);
  await settle();
  eq('what they say may be old: the episodes again, not the seasons', t.asked, ['s2']);

  // in use
  t.picker.held(true);
  t.picker.follow('1-2');
  await settle();
  eq('lists in use stay as they are', t.now(), ['s2', 3, '2-2']);
  t.picker.held(false);
  await settle();
  eq('...and follow once they are left', t.now(), ['s1', 2, '1-2']);
  t.asked.length = 0;
  t.picker.held(true);
  t.picker.held(false);
  await settle();
  eq('left with nothing new: nothing asked', t.asked, []);

  // picked
  t.picker.pickEpisode('1-1');
  eq('an episode picked: said once, and shown', [t.picks.splice(0), t.now()], [['1-1'], ['s1', 2, '1-1']]);
  t.picker.pickSeason('s2');
  eq('a season picked: its episodes are on their way', t.now(), ['s2', null, '']);
  t.picker.follow('1-1'); // (the redraw every 2 s, before the answer)
  await settle();
  eq('...then its first one not watched yet', [t.picks.splice(0), t.now()], [['2-2'], ['s2', 3, '2-2']]);
  t.picker.follow('2-2');
  t.picker.pickSeason('s1');
  await settle();
  eq('...all of it watched: its first', t.picks.splice(0), ['1-1']);
  t.picker.follow('1-1');
  t.takes = false;
  t.picker.pickSeason('s3');
  await settle();
  eq('a season with none', [t.picks.splice(0), t.now()], [[null], ['s3', 0, '']]);
  t.picker.follow('1-1');
  await settle();
  eq('...which can not be done: back to what the show has', t.now(), ['s1', 2, '1-1']);
  t.picker.held(true);
  t.picker.pickEpisode('1-2');
  t.picker.follow('1-1');
  await settle();
  eq('one that could not be sent stays while the list is in use', t.now(), ['s1', 2, '1-2']);
  t.picker.held(false);
  await settle();
  eq('...and goes back once it is left', t.now(), ['s1', 2, '1-1']);
  t.picks.length = 0;
  t.takes = true;
  t.picker.held(true);
  t.picker.follow('2-3'); // (the room's: the lists are behind)
  t.picker.pickSeason('s1');
  t.picker.follow('2-3');
  await settle();
  eq('a season picked in lists that are behind', [t.picks.splice(0), t.now()], [['1-1'], ['s1', 2, '1-1']]);
  t.picker.held(false);
  t.picker.follow('2-2');
  t.picker.held(true); // (before the answer)
  await settle();
  eq('lists taken into use while Jellyfin is asked stay as they are', t.now(), ['s1', 2, '1-1']);
}
{
  const t = made();
  t.picker.follow(null);
  await settle();
  eq('a show at no episode: the first season, none chosen', [t.now(), t.picks], [['s1', 2, ''], []]);
  const n = made({ first: true });
  n.picker.follow(null);
  await settle();
  eq('...or its first one not watched yet, where that is asked for', [n.now(), n.picks], [['s1', 2, '1-1'], ['1-1']]);
}
{
  const t = made();
  t.down = true;
  t.picker.follow('2-2');
  await settle();
  for (let i = 0; i < 10; i++) {
    mock.timers.tick(2000);
    t.picker.follow('2-2');
  }
  await settle();
  eq('Jellyfin fails: not asked again at every redraw', t.asked, ['seasons']);
  t.down = false;
  mock.timers.tick(10000);
  t.picker.follow('2-2');
  await settle();
  eq('...but after a while', t.now(), ['s2', 3, '2-2']);
  const slow = later<void>();
  t.slow = slow;
  t.picker.follow('1-1');
  await settle();
  t.slow = undefined;
  t.picker.follow('2-3');
  await settle();
  slow.yes();
  await settle();
  eq('a slow older answer never takes the place of a newer one', t.now(), ['s2', 3, '2-3']);
}

// ---- words ----
eq('sizes, in the units of the storage limit', [0, null, 1500, 5e6, 1073741823, 2147483648, 165e9].map(sizeText), [
  '0 MB',
  '?',
  '1 KB',
  '5 MB',
  '1.0 GB',
  '2.0 GB',
  '154 GB'
]);
eq('all of a movie', [null, { Id: 'm' }, { Id: 'm', RunTimeTicks: 36e9 }].map(wholeText), [
  'Whole movie',
  'Whole movie',
  'Whole movie (up to ~2.3 GB)'
]);
eq(
  'a result says its year, and what is a movie',
  [
    { Id: 'a', Name: 'Alpha', Type: 'Series' },
    { Id: 'g', Name: 'Gamma', Type: 'Movie', ProductionYear: 2019 }
  ].map(resultText),
  ['Alpha', 'Gamma  (2019) — movie']
);
// ---- the room's list, with this viewer's changes in it at once ----
const ids = (l: readonly ShowWire[]) => l.map(x => x.series ?? x.movie).join();
{
  const sent: object[] = [],
    drawn: string[] = [];
  let link = true;
  const list = createShowList({
    send: m => link && !!sent.push(m),
    now: () => 77,
    changed: l => drawn.push(ids(l))
  });
  const a = { series: 'a', next: 'a1', by: 'x' },
    b = { series: 'b', next: null, by: 'x' },
    m = { movie: 'm', by: 'x' };
  const whole = (...all: ShowWire[]) => ({
    type: 'room-meta',
    shows: all.map(x => (x.movie ? { movie: x.movie } : { series: x.series, next: x.next ?? null }))
  });
  list.came([a, b, m]);
  list.came([a, b, m]);
  eq('the same list again is no change', drawn.splice(0), ['a,b,m']);
  eq('one of it', [list.of('b'), list.of('zz')], [b, null]);

  eq('moved up: here at once', [list.moveUp('m'), ids(list.get())], [true, 'a,m,b']);
  list.moveUp('m');
  eq('...and again, before the room has said anything', sent.splice(0), [whole(a, m, b), whole(m, a, b)]);
  eq('the first has nothing to go over', [list.moveUp('m'), sent.length], [false, 0]);
  list.came([a, m, b]);
  eq("the first one's answer takes the second back from nobody", ids(list.get()), 'm,a,b');
  list.came([m, a, b, { movie: 'theirs', by: 'y' }]);
  eq('...and brings what somebody else did', ids(list.get()), 'm,a,b,theirs');
  list.came([a, m, b]);
  eq('once the room had them, it is somebody else who moves one back', ids(list.get()), 'a,m,b');

  eq(
    'an episode',
    [list.pickNext('a', 'a2'), sent.pop()],
    [true, { type: 'shows', op: 'next', series: 'a', next: 'a2' }]
  );
  eq('...picked now, by the clock of the room', list.of('a'), { ...a, next: 'a2', nextAt: 77 });
  eq('the one it is at already: nothing to say', [list.pickNext('a', 'a2'), sent.length], [true, 0]);
  eq('off: with the episode just picked', [list.takeOff('b'), sent.pop()], [true, whole({ ...a, next: 'a2' }, m)]);
  eq(
    'added: an episode or none',
    [list.add(b), sent.pop()],
    [true, { type: 'shows', op: 'add', series: 'b', next: null }]
  );
  eq('...a movie', [list.add({ movie: 'n', by: 'x' }), sent.pop()], [true, { type: 'shows', op: 'add', movie: 'n' }]);
  eq('...one that is on it', [list.add(m), sent.length, ids(list.get())], [true, 0, 'a,m,b,n']);

  drawn.length = 0;
  mock.timers.tick(4999);
  eq('what the room never took is held', ids(list.get()), 'a,m,b,n');
  mock.timers.tick(1);
  eq('...and let go', [ids(list.get()), list.of('a')?.next, drawn.pop()], ['a,m,b', 'a1', 'a,m,b']);
  link = false;
  eq('what could not be sent is no change', [list.takeOff('a'), ids(list.get())], [false, 'a,m,b']);
}
{
  // React moves every row that was after one it has already placed: which of them it puts in again
  const moved = (was: string[], now: string[], held: string) => {
    const keys = rowKeys(
      was.map(id => ({ id, key: id })),
      now,
      held
    );
    let last = -1;
    return now.filter((_, i) => {
      const at = was.indexOf(there(keys[i]));
      if (at < 0 || at < last) return true;
      last = at;
      return false;
    });
  };
  const was = ['a', 'b', 'c', 'd'];
  eq(
    'no row in use: each keeps its key',
    rowKeys(
      was.map(id => ({ id, key: id })),
      ['d', 'a', 'x'],
      null
    ),
    ['d', 'a', 'x']
  );
  for (const now of ['dcba', 'bcda', 'xda', 'cadb', 'dbxac'])
    for (const held of was) {
      const order = [...now];
      if (order.includes(held)) assert(!moved(was, order, held).includes(held), `${held} stays in ${now}`);
    }
  const twice = rowKeys(
    [
      { id: 'a', key: 'a' },
      { id: 'b', key: 'b+' }
    ],
    ['b', 'a'],
    'a'
  );
  eq('a row made again twice is another one each time', twice, ['b++', 'a']);
}

// ---- Settings, Shows, and what is downloaded ahead ----
{
  const sent: unknown[] = [],
    asked: string[] = [],
    say = new Map<string, unknown>(),
    states = new Map<string, string>();
  /** What of R changes here. */
  interface Changing {
    SHOWS: ShowWire[];
    TL: object | null;
    P: object | null;
    pref: (key: string, or: string) => string;
    showOf: (key: string) => ShowWire | null;
    jf: (path: string) => Promise<unknown>;
  }
  const room: Changing = {
    SHOWS: [],
    TL: null,
    P: null,
    pref: (_, or) => or,
    showOf: key => list.of(key),
    jf(path) {
      asked.push(path);
      const answer = [...say].find(([k]) => path.includes(k))?.[1] ?? {};
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    }
  };
  const R = Object.assign(room, {
    A: { user: 'u1' },
    HOLDERS: [],
    sNow: () => 1000,
    curPos: () => 12,
    setPref: (key: string, value: unknown) => sent.push([key, value]),
    send: (m: object) => !!sent.push(m),
    sayHealth: (said: boolean) => (said ? sent.push('said') : 0, { state: 'ok', eta: null }),
    item: (id: string) => Promise.resolve({ Id: id, SeasonId: 'season' })
  });
  const fed: { list: { Id: string; pos?: number }[] } = { list: [] };
  const lc = {
    now: { can: true, why: '' },
    started: 0,
    ahead: () => 2,
    status: (id: string) => ({ state: states.get(id) ?? 'none' }),
    rollStatus: () => null,
    movieHow: (id: string) => (id === 'plain' ? 'original' : 'convert'),
    whole: () => false,
    streamOnly: () => false,
    usedBytes: () => 2147483648,
    budget: () => 5 * 1073741824, // (less than was picked: what the browser gives)
    budgetSet: () => 10,
    nowState: () => lc.now,
    downloadNow: () => Promise.resolve(lc.started++),
    setWhole: (id: string, on: boolean) => sent.push([id, on]),
    setRoomList: (l: typeof fed.list) => (fed.list = l),
    getItem: () => Promise.reject(new Error('no'))
  };
  const win: { __wpLocalCopy?: object } = {};
  Object.assign(globalThis, { window: win });
  // (only now: they read the page as they load)
  const { setRoom } = await import('../../web/src/room/page/core.ts');
  loosely(setRoom, R);
  const { createShowsView } = await import('../../web/src/room/shows/view.ts');
  const { aheadN, advanceShow, episodesOf, lookUp, nameOf } = await import('../../web/src/room/shows/ahead.ts');
  const { feedCopies, sendCopyState } = await import('../../web/src/room/shows/feed.ts');
  const { badgeOf, holdersLine, nowSays } = await import('../../web/src/room/shows/words.ts');
  const list = createShowList({ send: () => true, now: () => 1, changed: l => (R.SHOWS = [...l]) });
  const by = 'x',
    ep = (n: number, more?: Partial<Item>): Item => ({
      Id: 'e' + n,
      Type: 'Episode',
      Name: 'Part ' + n,
      IndexNumber: n,
      ParentIndexNumber: 1,
      ...more
    });

  // how many are kept ahead, before local-copy.js can say
  const keeps: [kept: string, n: number][] = [
    ['', 2],
    ['0', 0],
    ['9', 9],
    ['10', 2],
    ['x', 2],
    ['3.7', 3]
  ];
  for (const [kept, n] of keeps) {
    R.pref = () => kept;
    eq(`ahead, "${kept}" kept`, aheadN(), n);
  }
  R.pref = (_, or) => or;
  win.__wpLocalCopy = lc;

  // what Jellyfin says of the list
  list.came([
    { series: 's', next: 'e1', by },
    { movie: 'mov', by },
    { series: 'none', next: null, by }
  ]);
  say.set('Ids=', new Error('down'));
  say.set('startItemId=e1', { Items: [ep(1), ep(2), ep(3)] });
  await lookUp(list.get());
  eq('a name that is not known yet', nameOf('s'), '…');
  eq(
    '...the episodes are, two of them',
    episodesOf(there(list.of('s'))).map(e => e.Id),
    ['e1', 'e2']
  );
  eq(
    'a show with no episode is not asked about',
    asked.filter(p => /none.Episodes/.test(p)),
    []
  );
  say.set('Ids=', {
    Items: [
      { Id: 's', Type: 'Series', Name: 'Show' },
      { Id: 'mov', Type: 'Movie', Name: 'Film', ProductionYear: 1999 },
      { Id: 'none', Name: 'None' }
    ]
  });
  asked.length = 0;
  await lookUp(list.get());
  eq(
    '...asked for again the next time, and only that',
    [nameOf('s'), nameOf('mov'), asked.length],
    ['Show', 'Film (1999)', 1]
  );
  mock.timers.tick(600000);
  await lookUp(list.get());
  eq('episodes ten minutes old are looked up again', asked.length, 2);

  // the show moves on while its episodes are asked for, and the older answer comes last
  {
    const { jf } = R,
      slow = later<unknown>();
    R.jf = path => (path.includes('startItemId=e1') ? slow.answer : jf(path));
    say.set('startItemId=e2', { Items: [ep(2), ep(3)] });
    mock.timers.tick(600000);
    const first = lookUp(list.get());
    R.showOf = key => ({ ...there(list.of(key)), next: 'e2' });
    await lookUp([{ series: 's', next: 'e2', by }]);
    slow.yes({ Items: [ep(1), ep(2)] });
    await first;
    eq(
      'the episodes are those from where the show is now',
      episodesOf({ series: 's', next: 'e2', by }).map(e => e.Id),
      ['e2', 'e3']
    );
    Object.assign(R, { jf, showOf: (key: string) => list.of(key) });
    await lookUp(list.get());
  }

  const readNext = shape({ next: text }, {}),
    readState = shape({ mode: text, ahead: number, held: number, budget: number }, {});
  // what every browser downloads ahead, whether or not anybody looks at the list
  R.TL = { item: 'mov', queue: ['q'] };
  feedCopies();
  eq(
    'fed: the movies, from where the room is, then the episodes',
    fed.list.map(x => [x.Id, x.pos]),
    [
      ['mov', 12],
      ['e1', undefined],
      ['e2', undefined]
    ]
  );

  // the show's next was watched since: on to the first one that wasn't, said once
  say.set('startItemId=e1', {
    Items: [ep(1, { UserData: { Played: true, LastPlayedDate: '2026-01-01T00:00:00Z' } }), ep(2)]
  });
  mock.timers.tick(600000);
  await lookUp(list.get());
  mock.timers.tick(600000);
  await lookUp(list.get());
  eq('healed once', sent.splice(0), [{ type: 'shows', op: 'next', series: 's', next: 'e2' }]);
  await advanceShow('s', 'e1', 1);
  await advanceShow('s', 'e1', 0);
  await advanceShow('other', 'e1', 0);
  eq(
    'moved on: to the one after it, not to the one it is at',
    sent.splice(0).map(m => there(readNext(m)).next),
    ['e2']
  );

  eq('at another episode, nothing is known yet', episodesOf({ series: 's', next: 'e3', by }), []);

  // what this page says it holds
  sendCopyState();
  R.P = { item: 'before' };
  sendCopyState();
  eq('nothing without a player of what is on', sent.length, 0);
  const video = (...spans: [start: number, end: number][]) => ({
    currentTime: 10,
    duration: 100,
    buffered: { length: spans.length, start: (i: number) => there(spans[i])[0], end: (i: number) => there(spans[i])[1] }
  });
  const holds = (P: object) => {
    R.P = { item: 'mov', ...P };
    sendCopyState();
    const { mode, ahead, held, budget } = there(readState(sent.shift()));
    eq('...and it is marked as said', sent.shift(), 'said');
    return [mode, ahead, held, budget / 1073741824];
  };
  eq('no video yet', holds({}), ['stream', 0, 0, 5]);
  eq('a stream: what is buffered where it plays', holds({ v: video([0, 5], [10.2, 40]) }), ['stream', 30, 0, 5]);
  eq('a whole copy', holds({ v: video(), copy: true, duration: 90 }), ['copy', 80, 0, 5]);
  eq('in pieces', holds({ v: video(), copy: true, roll: { info: () => ({ aheadS: 7, held: 3 }) } }), [
    'pieces',
    7,
    3,
    5
  ]);

  // the view: at rest, then up
  const view = createShowsView(list),
    rows = () => view.store.get().rows;
  view.draw();
  eq('out of sight nothing is drawn', rows(), []);
  asked.length = 0;
  view.show(true);
  await settle();
  eq(
    'up: a row for each',
    rows().map(r => [r.id, r.says.name, r.says.first, r.says.canPlay, !!r.picker]),
    [
      ['s', 'Show', true, true, true],
      ['mov', 'Film (1999)', false, true, false],
      ['none', 'None', false, false, true]
    ]
  );
  eq(
    '...a badge for each episode ahead',
    there(rows()[0]).says.badges.map(b => b.text),
    ['E1 ·', 'E2 ·']
  );
  eq('...and its lists are asked for', asked.filter(p => /\/s\/Seasons/.test(p)).length, 1);
  eq('what is used', view.store.get().used, '2.0 GB of 5.0 GB used');
  const before = view.store.get();
  states.set('e2', 'done');
  view.draw();
  eq(
    'one is here now: its row alone is new',
    rows().map((r, i) => r === before.rows[i]),
    [false, true, true]
  );
  eq('...and says so', rows()[0]?.says.badges[1], {
    id: 'e2',
    text: 'E2 ✓',
    title: 'S1E2 Part 2: downloaded here',
    done: true
  });

  view.held('mov');
  list.came([
    { series: 'none', next: null, by },
    { movie: 'mov', by }
  ]);
  view.draw();
  eq(
    'the row in use keeps its key, another is made again',
    rows().map(r => r.key),
    ['none+', 'mov']
  );

  // a movie of the list
  list.came([
    { movie: 'plain', by },
    { movie: 'mov', by }
  ]);
  view.draw();
  eq(
    'one that plays as it is has no parts to pick',
    rows().map(r => r.says.movie?.noParts),
    [true, false]
  );
  view.pickWhole('mov', true);
  delete win.__wpLocalCopy;
  view.pickWhole('mov', true);
  eq('all of it: kept by local-copy.js, or before it is there', sent.splice(0), [
    ['mov', true],
    ['wp_lc_whole:mov', 'on']
  ]);
  eq('Download now, without it', view.store.get().now, {
    can: false,
    text: 'Download now',
    title: "Party copies aren't ready here"
  });
  win.__wpLocalCopy = lc;

  // Download now with Streaming only on: the first click says what the second does
  lc.now = { can: true, why: 'streamonly' };
  view.downloadNow();
  eq('asked first', [lc.started, view.store.get().now.text], [0, 'Turn off Streaming only and download?']);
  mock.timers.tick(4100);
  eq('...for four seconds', view.store.get().now.text, 'Download now');
  view.downloadNow();
  eq('...then it asks again', lc.started, 0);
  view.downloadNow();
  eq('the second click goes ahead', [lc.started, view.store.get().now.text], [1, 'Download now']);
  lc.now = { can: true, why: '' };
  view.downloadNow();
  eq('without it, the first does', lc.started, 2);
  view.show(false);
  list.came([]);
  view.draw();
  eq('out of sight again it rests', rows().length, 2);

  // the buttons, on the part's own list
  const said: unknown[] = [];
  Object.assign(globalThis, { document: { getElementById: () => ({ textContent: '' }) } });
  Object.assign(R, {
    me: 'me',
    sendChange: (m: object) => !!sent.push(m),
    notice: (text: string) => said.push(text),
    renderInfo: () => {},
    closeSettings: () => said.push('closed'),
    openSettings: (at: string) => said.push(at),
    startItem: (id: string, resume: boolean) => said.push([id, resume])
  });
  const { acts, parts, view: its } = await import('../../web/src/room/shows/part.ts');
  R.showOf = parts.showOf;
  sent.length = 0;
  say.set('NextUp', new Error('down'));
  await parts.addToList('s', false);
  eq(
    'a show that can not be looked up is not added',
    [said.splice(0), sent.length],
    [["Couldn't look that show up."], 0]
  );
  say.set('NextUp', { Items: [{ Id: 'e1' }] });
  await parts.addToList('s', false);
  eq(
    'added at its Next Up, and seen in the list',
    [said.splice(0), sent.splice(0)],
    [['shows'], [{ type: 'shows', op: 'add', series: 's', next: 'e1' }]]
  );
  await parts.addToList('mov', true);
  await parts.addToList('mov', true);
  eq('one that is on it is not sent again', [said.splice(0), sent.splice(0).length], [['shows', 'shows'], 1]);
  acts.moveUp('mov');
  acts.play('mov');
  acts.play('s');
  eq(
    'up, and played: an episode from where it was left',
    [its.store.get().said, said.splice(0)],
    ['Film (1999) is number 1 of 2', ['closed', ['mov', false], 'closed', ['e1', true]]]
  );
  parts.onShows(Array.from({ length: 30 }, (_, i) => ({ movie: 'm' + i, by })));
  mock.timers.tick(5000);
  sent.length = 0;
  await acts.add({ Id: 'one more', Type: 'Movie', Name: 'One more' });
  eq(
    '30 is all the server takes',
    [said.splice(0), sent.length],
    [['The list is full (30): take something off it first.'], 0]
  );

  // words
  const u = (mode: CopyUser['mode'], more?: Partial<CopyUser>): CopyUser => ({
    user: 'al',
    name: 'Al',
    item: 'i',
    mode,
    ahead: 65,
    held: 2147483648,
    budget: 4294967296,
    state: 'ok',
    eta: null,
    ...more
  });
  eq(
    'who holds what',
    holdersLine([u('pieces'), u('copy', { name: '' }), u('stream'), u('copy', { item: 'j' })], 'i'),
    'Now playing — Al: 1:05 downloaded ahead (2.0 GB of 4.0 GB) · al: the whole thing downloaded · Al: streaming (1:05 buffered)'
  );
  eq('...of what is on', [holdersLine([u('copy')], 'j'), holdersLine([u('copy', { item: null })], null)], ['', '']);
  eq('a badge', badgeOf(ep(4), { state: 'partial', pct: 40 }), {
    id: 'e4',
    text: 'E4 40%',
    title: 'S1E4 Part 4: partly downloaded',
    done: false
  });
  eq(
    'downloading, and what a click adds',
    [false, true].map(can => nowSays({ can, why: 'downloading' }, false).title),
    ['Downloading now', 'Downloading ahead already: keep it going even while you stream']
  );
}
console.log('all shows tests passed');
