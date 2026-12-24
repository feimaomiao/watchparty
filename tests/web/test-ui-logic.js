// web/src/ui/ without its components: the store. Run: node tests/web/test-ui-logic.js
// What they look like and do on a page: tests/harness/render-test-ui.html.
'use strict';
const assert = require('assert');
const { createStore, picked } = require('../../web/src/ui/store.ts');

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
console.log('all ui tests passed');
