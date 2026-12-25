// The picker of emotes and GIFs (web/src/picker/) without a page: its sections, what a search finds, what stays the same
// object, and where an arrow key goes. What it looks like, and the focus: tests/harness/render-test-picker.html,
// render-test-gifs.html and render-test-gif-search.html. Run: node tests/web/test-picker-logic.ts
import assert from 'node:assert';
import { test, type TestContext } from 'node:test';
import type { SearchShown } from '../../web/src/gif-search/search.ts';
import type { Emote } from '../../web/src/overlay/app.ts';
import { createPicker } from '../../web/src/picker/model.ts';
import {
  allCells,
  fewCells,
  firstFound,
  gifCells,
  howMany,
  type Cell,
  type ToPick,
  type What
} from '../../web/src/picker/sections.ts';
import { cellAt } from '../../web/src/picker/walk-cells.ts';
import { dict } from '../../web/src/shared/dict.ts';
import type { Gif, MineAttached } from '../../web/src/shared/protocol.gen.ts';
import { createStore } from '../../web/src/ui/store.ts';
import { there } from './typed.ts';

const gif = (n: number, name: string): Gif => ({
  id: String(n).repeat(32),
  name,
  ext: 'gif',
  w: 10,
  h: 10,
  size: 1,
  by: 'bob'
});
const ofMine = (n: number, name: string): MineAttached => ({ ...gif(n, name), kind: 'mine' });
const emotes = (...names: string[]) => {
  const map = dict<Emote>();
  for (const n of names) map[n] = { url: 'https://e.test/' + n + '.webp' };
  return map;
};
const all = (more?: Partial<ToPick>): ToPick => ({
  map: emotes('CatJAM', 'Kappa', 'catKiss'),
  gifs: [gif(1, 'party_cat'), gif(2, 'dog')],
  mine: [ofMine(3, 'my_cat')],
  recent: [],
  reactions: [],
  base: '/wp',
  ...more
});
const titles = (cells: readonly Cell[]) => cells.map(c => c.title);
/** The name of the GIF it is. */
const gifOf = (what: What | null | undefined) => what && 'gif' in what && what.gif.name;

test('a GIF of the room is a cell, one with no real id is none', () => {
  const [cat, ...more] = gifCells([gif(1, 'cat'), { ...gif(1, 'bad'), id: '../x' }], '/wp');
  assert.deepStrictEqual(more, []);
  assert.deepStrictEqual([cat?.src, gifOf(cat?.what)], ['/wp/gifs/' + '1'.repeat(32) + '.gif', 'cat']);
});

test('all the emotes: none of the GIFs, which the map has too', () => {
  const map = { ...emotes('Kappa'), dog: { url: 'https://e.test/dog.webp', gif: true } };
  assert.deepStrictEqual(titles(allCells(map)), ['Kappa']);
  assert.strictEqual(howMany(allCells(emotes('CatJAM', 'Kappa', 'catKiss')), 'CAT'), 2);
});

test('Recent: the emotes there still are; nothing of it, and no reaction, in a search', () => {
  const now = all({ recent: ['Kappa', 'gone', '🔥', '__proto__', 'constructor'], reactions: ['🔥', '😂'] });
  const few = fewCells(now, '', false);
  assert.deepStrictEqual(titles(few.recent), ['Kappa']);
  assert.deepStrictEqual(titles(few.reactions), ['🔥', '😂']);
  assert.ok(few.emoticons.length > 5);
  const found = fewCells(now, 'a', false);
  assert.deepStrictEqual([found.recent, found.reactions], [[], []]);
});

test('the tray has nothing twice, the chat has its emoticons whole', () => {
  const now = all({ recent: ['Kappa'], reactions: ['🙂', '😂', '🙂'] });
  const tray = fewCells(now, '', true),
    chars = [...tray.recent, ...tray.reactions, ...tray.emoticons].flatMap(c => c.char ?? []);
  assert.deepStrictEqual(titles(tray.reactions), ['🙂', '😂']);
  assert.strictEqual(new Set(chars).size, chars.length);
  assert.ok(fewCells(now, '', false).emoticons.some(c => c.char === '🙂'));
});

test('Enter takes the first that shows, and no GIF unless one was searched for', () => {
  const from = all(),
    cells = { room: gifCells(from.gifs, ''), mine: gifCells(from.mine, ''), all: allCells(from.map) };
  assert.strictEqual(gifOf(firstFound(cells, 'CAT')), 'party_cat');
  assert.strictEqual(gifOf(firstFound(cells, 'my_')), 'my_cat');
  assert.ok('emoticon' in there(firstFound(cells, '')));
  assert.deepStrictEqual(firstFound(cells, 'kapp'), { emote: 'Kappa' });
  assert.strictEqual(firstFound(cells, 'zzzz'), null);
});

/** A picker over `from`, which a test changes, with a clock it moves by hand. */
function made(t: TestContext, from: ToPick, gifs?: Partial<SearchShown>) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const search = createStore<SearchShown>({
    on: true,
    run: 0,
    q: '',
    filter: '',
    page: 0,
    items: [],
    more: false,
    say: '',
    ...gifs
  });
  return { p: createPicker(() => from, search, false), search };
}

test('typing is shown at once and searched for when it pauses', t => {
  const { p } = made(t, all());
  p.open();
  p.type('c');
  t.mock.timers.tick(79);
  p.type('ca');
  t.mock.timers.tick(79);
  assert.deepStrictEqual([p.store.get().typed, p.store.get().q], ['ca', '']);
  assert.strictEqual(gifOf(p.first()), 'party_cat'); // (Enter doesn't wait for it)
  t.mock.timers.tick(1);
  assert.strictEqual(p.store.get().q, 'ca');
  p.type('dog');
  p.open(); // opened again: nothing typed, and what was about to be searched for isn't
  t.mock.timers.tick(200);
  assert.deepStrictEqual([p.store.get().typed, p.store.get().q], ['', '']);
});

test('a GIF added by somebody else changes its own section, and no other cell is a new one', t => {
  const from = all({ recent: ['Kappa'] }),
    { p } = made(t, from);
  p.look(); // before it was ever opened: nothing is made
  assert.deepStrictEqual(p.store.get().all, []);
  p.open();
  const was = p.store.get();
  from.gifs = [gif(1, 'party_cat'), gif(4, 'new'), gif(2, 'dog')];
  from.recent = ['catKiss', 'Kappa'];
  p.look();
  const now = p.store.get();
  assert.deepStrictEqual(titles(now.room), ['party_cat', 'new', 'dog']);
  assert.ok(now.room[0] === was.room[0] && now.room[2] === was.room[1]);
  for (const k of ['mine', 'recent', 'emoticons', 'all'] as const) assert.strictEqual(now[k], was[k], k);
  p.open(); // what is recent moves at an opening, not under the pointer
  assert.deepStrictEqual(titles(p.store.get().recent), ['catKiss', 'Kappa']);
});

test('the emote map arriving keeps the search and the cells there were', t => {
  const from = all(),
    { p } = made(t, from);
  p.open();
  p.type('kap');
  t.mock.timers.tick(80);
  const [cat] = p.store.get().all;
  from.map = emotes('CatJAM', 'Kappa', 'KappaPride');
  p.look();
  const now = p.store.get();
  assert.deepStrictEqual([now.q, titles(now.all)], ['kap', ['CatJAM', 'Kappa', 'KappaPride']]);
  assert.strictEqual(now.all[0], cat);
});

test('the GIF search starts with what was typed, or was searched for last, and outlives a closing', t => {
  const { p, search } = made(t, all(), { q: 'last' });
  p.open();
  p.go('search');
  assert.strictEqual(p.store.get().words, 'last');
  p.setWords('mine');
  p.go('search'); // there already: what is in its box stays
  assert.strictEqual(p.store.get().words, 'mine');
  p.open();
  assert.strictEqual(p.store.get().view, 'search');
  p.go('list');
  p.type('dog');
  p.go('search');
  assert.strictEqual(p.store.get().words, 'dog');
  search.set({ on: false }); // the host turned it off
  p.open();
  assert.strictEqual(p.store.get().view, 'list');
});

// Two GIFs over a row of five emotes and one of two:   A   B
//                                                     c d e f g
//                                                     h i
const cell = (left: number, top: number, width: number) => ({ left, top, width });
const PLACES = [
  cell(0, 0, 100),
  cell(104, 0, 100),
  ...[0, 44, 88, 132, 176].map(x => cell(x, 80, 40)),
  ...[0, 44].map(x => cell(x, 124, 40))
];
test('the arrow keys: along the list, and to the nearest in the next row', () => {
  const go = (at: number, key: string) => cellAt(PLACES, at, 'Arrow' + key);
  assert.deepStrictEqual([go(0, 'Right'), go(1, 'Right'), go(8, 'Right')], [1, 2, -1]);
  assert.deepStrictEqual([go(2, 'Left'), go(0, 'Left')], [1, -1]);
  assert.deepStrictEqual([go(0, 'Down'), go(1, 'Down'), go(6, 'Down'), go(7, 'Down')], [3, 5, 8, -1]);
  assert.deepStrictEqual([go(8, 'Up'), go(2, 'Up'), go(6, 'Up'), go(1, 'Up')], [3, 0, 1, -1]);
  assert.strictEqual(cellAt(PLACES, 0, 'Home'), -1);
  assert.strictEqual(cellAt([], 0, 'ArrowDown'), -1);
});
