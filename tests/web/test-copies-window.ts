// The window of the party copies and the download settings (web/src/copies/window/) without a page: what the rows say,
// and what the two stores do with the copies' engine, which is a made-up one here. What they look like, and the focus:
// tests/harness/render-test-downloads.html. Run: node tests/web/test-copies-window.ts
import assert from 'node:assert';
import { test } from 'node:test';
import type { CopyRecord, RollRecord } from '../../web/src/copies/index-file.ts';
import type { Engine } from '../../web/src/copies/window/engine.ts';
import { createList } from '../../web/src/copies/window/list.ts';
import { copyRows, rollRows, totalText, watchedNote } from '../../web/src/copies/window/rows.ts';
import type { Now, Row } from '../../web/src/copies/window/rows.ts';
import { createDownloads } from '../../web/src/copies/window/settings.ts';
import { explain } from '../../web/src/copies/words.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { there } from './typed.ts';

// (asked for as the engine loads)
Object.assign(globalThis, {
  window: { __wpHost: { roomSetting: () => true, pref: (_: string, otherwise: string) => otherwise } }
});
const GB = 1073741824;
const { engine: real } = await import('../../web/src/copies/window/engine.ts');

const MIN = 60000,
  DAY = 86400000,
  T0 = 1e12;
const movie = (id: string, more?: Partial<CopyRecord>): CopyRecord => ({
  ...{ itemId: id, dir: id, parts: [], type: 'Movie', name: id, bytes: GB, complete: true },
  ...more
});
const episode = (season: number, n: number, more?: Partial<CopyRecord>) =>
  movie(`s${season}e${n}`, {
    type: 'Episode',
    name: `Show — Part ${n}`,
    title: `Part ${n}`,
    series: 'Show',
    seriesId: 'show',
    season,
    episode: n,
    ...more
  });
const now = (more?: Partial<Now>): Now => ({
  at: T0,
  downloading: null,
  onScreen: () => false,
  episodeMs: 10 * MIN,
  movieMs: 0,
  ...more
});

interface Prefs {
  streamOnly?: boolean;
  wp_lc_ahead?: string;
  wp_lc_budget_gb?: string;
  wp_lc_clean?: string;
  wp_lc_play?: string;
  wp_lc_quality?: string;
  wp_lc_store?: 'browser' | 'folder';
  wp_lc_stream_share?: string;
}
/** The engine with all of it made up, and what was called on it. */
function engine(over: Partial<Engine> = {}) {
  const heard = new Set<() => void>(),
    prefs: Prefs = {},
    calls: unknown[][] = [];
  const note =
      (name: string) =>
      (...args: unknown[]) =>
        void calls.push([name, ...args]),
    noted = (name: string) => {
      const call = note(name);
      return (...args: unknown[]) => Promise.resolve(call(...args));
    };
  const made: Omit<Engine, 'host' | 'idbDo'> = {
    st: { ...real.st, idx: { copies: dict(), rolls: dict(), done: dict() }, urls: dict() },
    share: { ...real.share, retryAt: 5 },
    GRACE_MS: 10 * MIN,
    onChange(f: () => void) {
      heard.add(f);
      return () => heard.delete(f);
    },
    emit: () => heard.forEach(f => f()),
    explain,
    streamOnly: () => prefs.streamOnly === true,
    setStreamOnly: on => void (prefs.streamOnly = on),
    pref(k, d) {
      const v: unknown = Reflect.get(prefs, k);
      return typeof v === 'string' ? v : d;
    },
    setPref: (k, v) => void Reflect.set(prefs, k, v),
    onScreen: () => false,
    cleanOn: () => prefs.wp_lc_clean !== 'off',
    movieMs: () => 0,
    usedBytes: () => 3 * GB,
    budget: () => 10 * GB,
    budgetSet: () => +(prefs.wp_lc_budget_gb ?? 10),
    budgetChanged: note('budgetChanged'),
    freeSpace: () => Promise.resolve(4 * GB),
    levelPick: () => (prefs.wp_lc_quality === undefined ? 'auto' : +prefs.wp_lc_quality),
    autoLevel: () => 5e6,
    link: () => null,
    playCopies: () => prefs.wp_lc_play !== 'stream',
    ahead: () => +(prefs.wp_lc_ahead ?? 2),
    shareOn: () => prefs.wp_lc_stream_share !== 'off',
    storeKind: () => prefs.wp_lc_store ?? 'browser',
    supports: () => true,
    folderHandle: () => Promise.resolve(null),
    loadIndex: noted('loadIndex'),
    stop: note('stop'),
    revoke: note('revoke'),
    remove: noted('remove'),
    removeMany: noted('removeMany'),
    removeRoll: noted('removeRoll'),
    markWatched: note('markWatched'),
    toast: note('toast'),
    ...over
  };
  const LC = Object.assign({ ...real }, made, {
    host: () => ({ levels: () => [8e6, 3e6] }),
    idbDo: (_: unknown, put: (s: { put: (...args: unknown[]) => void }) => void) =>
      Promise.resolve(put({ put: note('idb') }))
  });
  return { LC, prefs, calls, heard };
}
const copyRow = (row: Row | undefined) => {
  if (row?.kind !== 'copy') throw new Error('no copy: ' + row?.key);
  return row;
};
const idsOf = (row: Row | undefined) => (row?.kind === 'group' ? [row.ids, row.seriesId] : row);
const settled = () => new Promise(r => setImmediate(r));

test('the rows: movies, then a series with its seasons and episodes', () => {
  const rows = copyRows([episode(2, 1), movie('b'), episode(1, 2), movie('A'), episode(1, 1)], now());
  assert.deepStrictEqual(
    rows.map(r => [r.key, r.label, r.about, r.inGroup]),
    [
      ['copy:A', 'A', '1.0 GB', false],
      ['copy:b', 'b', '1.0 GB', false],
      ['series:show', 'Show', '3 episodes · 3.0 GB', false],
      ['season:show:1', 'Season 1', '2 · 2.0 GB', true],
      ['copy:s1e1', 'S01E01 · Part 1', '1.0 GB', true],
      ['copy:s1e2', 'S01E02 · Part 2', '1.0 GB', true],
      ['season:show:2', 'Season 2', '1 · 1.0 GB', true],
      ['copy:s2e1', 'S02E01 · Part 1', '1.0 GB', true]
    ]
  );
  const [, , series, season] = rows;
  assert.deepStrictEqual(idsOf(series), [['s1e1', 's1e2', 's2e1'], 'show']);
  assert.deepStrictEqual(idsOf(season), [['s1e1', 's1e2'], null]);
  assert.strictEqual(copyRow(rows[4]).title, 'Show — Part 1');
  // one season has no row of its own
  assert.deepStrictEqual(
    copyRows([episode(3, 4)], now()).map(r => [r.key, r.about]),
    [
      ['series:show', '1 episode · 1.0 GB'],
      ['copy:s3e4', '1.0 GB']
    ]
  );
});

test('a copy says how it is, and has the button that fits', () => {
  const say = (more: Partial<CopyRecord>, at?: Partial<Now>) => {
    const row = copyRow(copyRows([movie('m', more)], now(at))[0]);
    return [row.about, row.mark];
  };
  assert.deepStrictEqual(say({}), ['1.0 GB', 'watched']);
  assert.deepStrictEqual(say({ watched: T0 }), ['1.0 GB · watched', 'unwatched']);
  assert.deepStrictEqual(say({ stale: true }), ['outdated', '']);
  assert.deepStrictEqual(say({ complete: false }), ['stopped at 1.0 GB', '']);
  assert.deepStrictEqual(say({ complete: false }, { downloading: 'm' }), ['downloading', '']);
});

test('a watched copy says when it goes', () => {
  const left = (rec: CopyRecord, more?: Partial<Now>) => watchedNote(rec, now(more)).replace(' · watched', '');
  const seen = (ms: number) => ({ watched: T0 - 2 * DAY, seen: T0 - ms });
  assert.strictEqual(watchedNote(movie('m'), now()), '');
  assert.strictEqual(left(episode(1, 1, seen(0))), ', deleted in 10 min');
  assert.strictEqual(left(episode(1, 1, seen(9.8 * MIN))), ', deleted in 1 min');
  assert.strictEqual(left(episode(1, 1, seen(DAY))), ', deleted in 1 min'); // (due, and not gone yet)
  assert.strictEqual(left(episode(1, 1, seen(0)), { episodeMs: 0 }), ''); // kept
  assert.strictEqual(left(episode(1, 1, seen(0)), { onScreen: id => id === 's1e1' }), '');
  assert.strictEqual(left(movie('m', seen(0)), { movieMs: DAY }), ', deleted in 24 h');
  assert.strictEqual(left(movie('m', seen(DAY)), { movieMs: 7 * DAY }), ', deleted in 6 days');
});

test('movies in pieces, and the last line', () => {
  const rolls: RollRecord[] = [
    { itemId: 'r', dir: 'r', name: 'R', init: 1048576, parts: { 0: 30 * 1048576, 4: 30 * 1048576 } },
    { itemId: 'q', dir: 'q', parts: dict() }
  ];
  assert.deepStrictEqual(rollRows(rolls), [
    { key: 'roll:r', id: 'r', name: 'R', about: 'in pieces: 61 MB' },
    { key: 'roll:q', id: 'q', name: '', about: 'in pieces: 0 MB' }
  ]);
  assert.strictEqual(totalText(1, [], GB, 10 * GB), '1 copy, 1.0 GB (party copies may use 10.0 GB).');
  assert.strictEqual(
    totalText(2, rolls, 2 * GB + 61 * 1048576, 10 * GB),
    '2 copies, 2.0 GB; 2 movies in pieces, 61 MB (party copies may use 10.0 GB).'
  );
});

test('the window follows the engine while it is open, and no longer', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: T0 });
  const { LC, calls, heard } = engine(),
    list = createList(LC),
    shown = () => list.store.get();
  const film = movie('m');
  Object.assign(there(LC.st.idx).copies, { s1e1: episode(1, 1, { watched: T0, seen: T0 }), m: film });
  assert.deepStrictEqual([shown().open, heard.size], [false, 0]);
  list.open();
  list.open();
  assert.deepStrictEqual([shown().open, heard.size, shown().rows.length, calls], [true, 1, 3, []]);

  // the engine changes its records in place: the row that changed is a new object, the others are the same
  const { rows } = shown(),
    [first, , part] = rows;
  LC.emit();
  assert.strictEqual(shown().rows, rows);
  film.bytes = 2 * GB;
  LC.emit();
  assert.ok(shown().rows[0] !== first && shown().rows[0]?.about === '2.0 GB' && shown().rows[2] === part);

  // nothing says that time goes by
  t.mock.timers.tick(5 * MIN);
  assert.match(there(shown().rows[2]).about, /deleted in 5 min/);

  list.close();
  assert.deepStrictEqual([shown().open, heard.size], [false, 0]);
  const last = shown().rows;
  t.mock.timers.tick(MIN);
  assert.strictEqual(shown().rows, last);
});

test('why there are none', t => {
  t.mock.timers.enable({ apis: ['setInterval'] }); // (one left behind keeps the run from ending)
  const { LC, prefs, calls } = engine(),
    list = createList(LC),
    none = () => (LC.emit(), list.store.get().none);
  list.open();
  assert.match(none(), /^None yet\. /);
  prefs.streamOnly = true;
  assert.strictEqual(none(), 'None.');
  LC.st.idx = null;
  assert.strictEqual(none(), 'Loading…');
  LC.st.idxErr = 'permission';
  assert.strictEqual(none(), "Can't read the copies: no permission for the copies folder.");
  assert.strictEqual(list.store.get().locked, true);
  // no code of ours is what a viewer reads, and one whose list can't be read hears that all is still there
  for (const code of ['badrecord', 'badindex', 'error']) {
    LC.st.idxErr = code;
    assert.match(none(), /Nothing was deleted/);
    assert.ok(!none().includes(code), none());
  }
  for (const code of ['noindex', 'badanswer']) assert.ok(!explain({ code }).includes(code));
  assert.deepStrictEqual([list.store.get().locked, calls], [false, []]);
  // opened with no list it is read, unless it can't be
  list.close();
  list.open();
  assert.deepStrictEqual(calls.splice(0), [['loadIndex', false]]);
  list.close();
  LC.st.idxErr = 'unsupported';
  list.open();
  assert.deepStrictEqual(calls, []);
  list.close();
});

test('a group is deleted at a second click, within four seconds', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { LC, calls } = engine(),
    list = createList(LC),
    sure = () => list.store.get().sure;
  list.open();
  list.removeGroup('a', ['1', '2'], 's');
  assert.deepStrictEqual([sure(), calls], ['a', []]);
  list.removeGroup('b', ['3'], null); // (another one: asked for that one)
  assert.deepStrictEqual([sure(), calls], ['b', []]);
  t.mock.timers.tick(3999);
  assert.strictEqual(sure(), 'b');
  t.mock.timers.tick(1);
  assert.strictEqual(sure(), null);
  list.removeGroup('a', ['1', '2'], 's');
  list.removeGroup('a', ['1', '2'], 's');
  assert.deepStrictEqual([sure(), calls.splice(0)], [null, [['removeMany', ['1', '2'], 's']]]);
  list.removeGroup('a', ['1'], null);
  list.close();
  assert.strictEqual(sure(), null);
});

test('the settings: what each says', () => {
  const { LC, prefs } = engine(),
    { store, show } = createDownloads(LC),
    s = () => (show(true), store.get());
  assert.deepStrictEqual(
    s().quality.options.map(o => o.label),
    ['Auto: 5 Mbps', 'Original', '8 Mbps', '3 Mbps']
  );
  assert.strictEqual(s().link, "Your connection hasn't been measured yet.");
  LC.link = () => ({ usual: 6e6, now: 0, fits: 5e6, n: 9, auto: 5e6 });
  assert.strictEqual(s().link, 'Your connection usually carries 6 Mbps.');
  LC.link = () => ({ usual: 6e6, now: 4e6, fits: 5e6, n: 9, auto: 5e6 });
  assert.deepStrictEqual([s().link, s().over], ['Your connection usually carries 6 Mbps (4 Mbps right now).', false]);
  prefs.wp_lc_quality = '8000000';
  assert.deepStrictEqual([/^More than .*\(5 Mbps fits\)/.test(s().link), s().over], [true, true]);
  prefs.wp_lc_quality = '0';
  assert.ok(s().over);
  LC.link = () => null;
  assert.deepStrictEqual([/^Exactly as on the server/.test(s().link), s().over], [true, false]);

  // a value that is no option is one more, a size at its place
  prefs.wp_lc_budget_gb = '25';
  prefs.wp_lc_ahead = '9';
  assert.deepStrictEqual(
    s().limit.options.map(o => o.value),
    ['2', '5', '10', '20', '25', '40', '80', '160']
  );
  assert.deepStrictEqual([s().limit.value, s().ahead.value, s().ahead.options.at(-1)?.value], ['25', '9', '9']);
  assert.strictEqual(s().where, '');
  prefs.wp_lc_store = 'folder';
  LC.st.folderName = 'Films';
  assert.strictEqual(s().where, '“Films”. The browser may ask for access again after a restart.');
  LC.supports = kind => kind === 'browser';
  assert.deepStrictEqual([s().where, s().inFolder], ['A folder needs desktop Chrome or Edge.', false]);
});

test('the free space: asked for every five seconds at most, and none for a folder', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  let asked = 0;
  const { LC, prefs } = engine({ freeSpace: () => (asked++, Promise.resolve(prefs.wp_lc_store ? null : 4 * GB)) }),
    { store, show } = createDownloads(LC),
    look = () => show(true);
  assert.strictEqual(store.get().used, '3.0 GB used.');
  await settled();
  assert.deepStrictEqual([store.get().used, asked], ['3.0 GB used, 4.0 GB free in this browser.', 1]);
  look();
  assert.strictEqual(asked, 1);
  t.mock.timers.tick(5000);
  look();
  assert.strictEqual(asked, 2);
  prefs.wp_lc_store = 'folder';
  look();
  await settled();
  assert.strictEqual(store.get().used, '3.0 GB used.');
});

test('the settings follow the engine while they are up, and no longer', () => {
  const { LC, prefs, heard } = engine(),
    { store, show } = createDownloads(LC);
  prefs.wp_lc_play = 'stream';
  assert.deepStrictEqual([heard.size, store.get().play], [0, true]);
  show(true);
  show(true);
  assert.deepStrictEqual([heard.size, store.get().play], [1, false]);
  prefs.wp_lc_play = 'copy';
  LC.emit();
  assert.strictEqual(store.get().play, true);
  show(false);
  show(false);
  prefs.wp_lc_play = 'stream';
  LC.emit();
  assert.deepStrictEqual([heard.size, store.get().play], [0, true]);
});

test('the settings: what each sets', () => {
  const { LC, prefs, calls } = engine(),
    downloads = createDownloads(LC),
    s = () => downloads.store.get();
  let told = 0;
  LC.onChange(() => told++);
  downloads.quality('0');
  downloads.ahead('5');
  downloads.play(false);
  downloads.episodes('off');
  downloads.movies('7');
  downloads.share(false);
  assert.deepStrictEqual(
    { ...prefs },
    {
      wp_lc_quality: '0',
      wp_lc_ahead: '5',
      wp_lc_play: 'stream',
      wp_lc_clean: 'off',
      wp_lc_movie_days: '7',
      wp_lc_stream_share: 'off'
    }
  );
  assert.deepStrictEqual([told, LC.share.retryAt], [6, 0]); // (sharing is looked at again at once)
  assert.deepStrictEqual(
    [s().quality.value, s().ahead.value, s().play, s().episodes.value, s().movies.value, s().share],
    ['0', '5', false, 'off', '7', false]
  );
  downloads.limit('40');
  assert.deepStrictEqual([prefs.wp_lc_budget_gb, s().limit.value, calls], ['40', '40', [['budgetChanged']]]);
  LC.st.note = 'It failed';
  downloads.download(false);
  assert.deepStrictEqual([prefs.streamOnly, LC.st.note, s().on], [true, '', false]);
});

test('where copies are kept: the folder picked before, else one that is asked for', async () => {
  const { LC, prefs, calls } = engine(),
    downloads = createDownloads(LC);
  let picker = () => Promise.resolve({ name: 'Films' });
  const showDirectoryPicker = (how: { mode: string }) => (calls.push(['picker', how.mode]), picker());
  Object.assign(globalThis, { window: { showDirectoryPicker } });
  downloads.keepIn('browser'); // (it is)
  assert.deepStrictEqual(calls, []);

  Object.assign(LC.st, { job: 'one', urls: { a: 'blob:a', b: 'blob:b' } });
  downloads.keepIn('folder');
  await settled();
  // the download under way stops, no copy plays from the old place, and the new one is read, asking for access
  assert.deepStrictEqual(calls.splice(0), [
    ['picker', 'readwrite'],
    ['idb', { name: 'Films' }, 'folder'],
    ['stop', 'store'],
    ['revoke', 'a'],
    ['revoke', 'b'],
    ['loadIndex', true]
  ]);
  assert.deepStrictEqual([prefs.wp_lc_store, LC.st.idx, downloads.store.get().kind], ['folder', null, 'folder']);
  assert.match(downloads.store.get().where, /^“Films”/);

  LC.st.job = null;
  LC.st.urls = dict();
  downloads.keepIn('browser');
  Object.assign(LC, { folderHandle: () => Promise.resolve({ name: 'Films' }) });
  downloads.keepIn('folder');
  await settled();
  assert.deepStrictEqual(calls.splice(0), [
    ['loadIndex', false],
    ['loadIndex', false]
  ]);

  // none picked: all as it was
  picker = () => Promise.reject(new Error('AbortError'));
  downloads.pickFolder();
  await settled();
  assert.deepStrictEqual([calls.splice(0), prefs.wp_lc_store], [[['picker', 'readwrite']], 'folder']);

  // one was, and the browser can't keep it: that is said
  picker = () => Promise.resolve({ name: 'Other' });
  LC.idbDo = () => Promise.reject(new Error('no database'));
  downloads.pickFolder();
  await settled();
  assert.deepStrictEqual(calls, [
    ['picker', 'readwrite'],
    ['toast', "Can't keep copies in that folder: no database"]
  ]);
  assert.strictEqual(LC.st.folderName, 'Films');
});
