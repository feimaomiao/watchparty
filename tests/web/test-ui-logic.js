// web/src/ui/ without its components: the store. Run: node tests/web/test-ui-logic.js
// What they look like and do on a page: tests/harness/render-test-ui.html.
'use strict';
const assert = require('assert');
const { createStore, keepRows, picked } = require('../../web/src/ui/store.ts');

const store = createStore({ list: [3, 1, 2], none: undefined, n: NaN });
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
for (const pick of [s => s.list.filter(n => n > 1), s => ({ list: s.list }), s => s.none ?? []])
  assert.throws(() => picked(store, pick), /made something new.*useMemo/);

// a list made anew at every change: what says the same is the same object, so React leaves it alone
const rows = () => [
  { key: 'a', name: 'A', n: 1 },
  { key: 'b', name: 'B', n: 2 }
];
const was = rows();
assert.strictEqual(keepRows(was, rows()), was);
const next = keepRows(was, [{ key: 'c', name: 'C', n: 3 }, rows()[0], { ...rows()[1], n: 9 }]);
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
const [a, b] = was;
assert.deepStrictEqual(keepRows(was, rows().reverse()), [b, a]);
assert.deepStrictEqual(keepRows(was, [rows()[0]]), [a]);
assert.deepStrictEqual(keepRows(was, []), []);
console.log('all ui tests passed');
