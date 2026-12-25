// web/src/ui/ without its components: the store, and "Are you sure?". Run: node tests/web/test-ui-logic.ts
// What they look like and do on a page: tests/harness/render-test-ui.html.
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
picked(store, s => s.n); // (NaN is the same as itself here)

// what is made anew each time React would take for a change each time (use-store.ts)
const anew: ((s: Kept) => object)[] = [s => s.list.filter(n => n > 1), s => ({ list: s.list }), s => s.none ?? []];
for (const pick of anew) assert.throws(() => picked(store, pick), /made something new.*useMemo/);

// a list made anew at every change: what says the same is the same object, so React leaves it alone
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
// the same rows in another order, or fewer of them, are another list
assert.deepStrictEqual(keepRows(was, rows().reverse()), [was[1], was[0]]);
assert.deepStrictEqual(keepRows(was, [{ ...rowA }]), [was[0]]);
assert.deepStrictEqual(keepRows(was, []), []);

// "Are you sure?": one question at a time, and each has one answer
const ask = createAsk(),
  heard: boolean[] = [];
ask.answer(true); // (nothing was asked)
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
