import assert from 'node:assert';
import { createAsk } from '../../web/src/ui/ask.ts';
import { createStore, keepRows, picked } from '../../web/src/ui/store.ts';

interface Kept {
  list: number[];
  none?: number[];
  n: number;
}
const store = createStore<Kept>({ list: [3, 1, 2], none: undefined, n: NaN });
assert.strictEqual(
  picked(store, s => s.list),
  store.get().list
);
assert.strictEqual(
  picked(store, s => s.list.length),
  3
);
assert.strictEqual(
  picked(store, s => s.none),
  undefined
);
picked(store, s => s.n);

const anew: ((s: Kept) => object)[] = [s => s.list.filter(n => n > 1), s => ({ list: s.list }), s => s.none ?? []];
for (const pick of anew) assert.throws(() => picked(store, pick), /made something new.*useMemo/);

const rowA = { key: 'a', name: 'A', n: 1 },
  rowB = { key: 'b', name: 'B', n: 2 };
const rows = () => [{ ...rowA }, { ...rowB }];
const was = rows();
assert.strictEqual(keepRows(was, rows()), was);
const next = keepRows(was, [{ key: 'c', name: 'C', n: 3 }, { ...rowA }, { ...rowB, n: 9 }]);
assert.deepStrictEqual(
  next.map(r => [r.key, r.n]),
  [
    ['c', 3],
    ['a', 1],
    ['b', 9]
  ]
);
assert.ok(next[1] === was[0] && next[2] !== was[1]);
assert.deepStrictEqual(keepRows(was, rows().reverse()), [was[1], was[0]]);
assert.deepStrictEqual(keepRows(was, [{ ...rowA }]), [was[0]]);
assert.deepStrictEqual(keepRows(was, []), []);

const ask = createAsk(),
  heard: boolean[] = [];
ask.answer(true);
const first = ask.sure({ title: 'Delete it?', yes: 'Delete' }).then(yes => heard.push(yes));
assert.deepStrictEqual(ask.store.get(), { open: true, question: { title: 'Delete it?', yes: 'Delete' } });
assert.strictEqual(await ask.sure({ title: 'And this?', yes: 'Delete' }), false);
assert.strictEqual(ask.store.get().question?.title, 'Delete it?');
ask.answer(true);
ask.answer(false);
await first;
assert.deepStrictEqual([heard, ask.store.get().open, ask.store.get().question?.title], [[true], false, 'Delete it?']);
const second = ask.sure({ title: 'Now this?', yes: 'Delete' });
ask.answer(false);
assert.strictEqual(await second, false);
console.log('all ui tests passed');
