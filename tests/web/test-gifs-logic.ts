// The room's GIFs and the viewer's own (web/src/gifs/) without a page: the form that adds one, and the list in Settings.
// What they look like: tests/harness/render-test-gifs.html. Run: node tests/web/test-gifs-logic.ts
'use strict';
const assert = require('assert');
const { test } = require('node:test');
const src = '../../web/src/gifs/';
const { createForm, canSave } = require(src + 'form.ts'),
  { createList } = require(src + 'list.ts'),
  { theRooms, mine, whyNot } = require(src + 'sets.ts');

const settle = () => new Promise(done => setImmediate(done));
const says = (status, text, type = 'text/plain; charset=utf-8') => ({
  code: 'http',
  res: new Response(text, { status, headers: { 'Content-Type': type } })
});
const file = (name, size = 9) => ({ name, size });

/** A form whose server answers when the test says so. */
function form() {
  const asked = [],
    ended = [],
    pictures = new Set();
  let n = 0;
  const f = createForm(
    { add: (name, of) => new Promise((yes, no) => asked.push({ name, of, yes, no })) },
    {
      createObjectURL: () => (pictures.add('blob:' + ++n), 'blob:' + n),
      revokeObjectURL: url => assert.ok(pictures.delete(url), url)
    },
    gif => ended.push(gif)
  );
  return { f, asked, ended, pictures, now: () => f.store.get() };
}

test('a file gives its name, unless the viewer typed one', () => {
  const { f, now, pictures } = form();
  f.pick(file('party cat.gif'));
  assert.deepStrictEqual([now().name, now().url, canSave(now())], ['party_cat', 'blob:1', true]);
  f.pick(file('dog.gif'));
  assert.deepStrictEqual([now().name, [...pictures]], ['dog', ['blob:2']]); // the first one's preview is let go
  f.rename('mine');
  f.pick(file('cat.gif'));
  assert.strictEqual(now().name, 'mine');
  f.rename('');
  assert.ok(!canSave(now()));
  f.pick(file('cat.gif'));
  assert.strictEqual(now().name, 'cat');
});

test('a file too large, and one that is no picture, are not to be saved', () => {
  const { f, now, asked, pictures } = form(),
    big = file('big.gif', 8 * 1024 * 1024 + 1),
    bad = file('bad.gif');
  f.pick(big);
  assert.strictEqual(now().note, 'That file is over 8 MB.');
  f.pick(bad);
  assert.strictEqual(now().note, '');
  f.broken(big); // the news of one that is gone
  assert.strictEqual(now().file, bad);
  f.broken(bad);
  assert.deepStrictEqual([now().file, now().note], [null, 'That file is not a GIF or a WebP picture.']);
  f.send();
  assert.deepStrictEqual([asked.length, pictures.size], [0, 0]);
});

test('saving: asked once, and it can be sent again when the server says no', async () => {
  const { f, now, asked, ended, pictures } = form();
  f.pick(file('cat.gif'));
  f.rename(' cat ');
  f.send();
  f.send();
  f.giveUp(); // not while it is on its way
  assert.deepStrictEqual([asked.length, asked[0].name, ended, canSave(now())], [1, 'cat', [], false]);
  asked[0].no(says(409, 'This room has that one.'));
  await settle();
  assert.deepStrictEqual([now().note, canSave(now())], ['This room has that one.', true]);
  f.send();
  assert.strictEqual(now().note, '');
  asked[1].yes({ id: 'x' });
  await settle();
  assert.deepStrictEqual([ended, pictures.size], [[{ id: 'x' }], 0]);
});

test('why the server did not: its own words, and never the page of a proxy', async () => {
  assert.strictEqual(await whyNot(says(413, 'Too big.')), 'Too big.');
  assert.strictEqual(await whyNot(says(413, '<html>', 'text/html')), "The server couldn't do that (413).");
  assert.strictEqual(await whyNot({ code: 'auth' }), 'You are signed out. Reload the page to sign in again.');
  assert.strictEqual(await whyNot(new TypeError('x')), "Can't reach the server. Try again in a moment.");
});

const gif = (id, by) => ({ id, name: 'n' + id, ext: 'gif', by, w: 1, h: 1, size: 1 });
/** The room's page, as much as the sets ask. */
function room(answer) {
  const asked = [];
  return {
    asked,
    R: {
      BASE: '/wp',
      roomId: 'r1',
      me: 'alice',
      roomMeta: { by: 'bob' },
      roomsApi: (...args) => (asked.push(args), answer())
    }
  };
}

test('the two sets: their routes, and who may remove one', async () => {
  const { R, asked } = room(async () => gif('a1', 'alice')),
    set = theRooms(R);
  assert.strictEqual((await set.add('a&b', 'FILE')).id, 'a1');
  await mine(R).remove(gif('b2'));
  assert.deepStrictEqual(asked, [
    ['POST', '/rooms/r1/gifs?name=a%26b', 'FILE'],
    ['DELETE', '/profile/gifs/b2']
  ]);
  assert.deepStrictEqual([set.may(gif('a', 'alice')), set.may(gif('a', 'carol'))], [true, false]);
  assert.deepStrictEqual([set.under(gif('a', 'alice')), set.under(gif('a', 'bob'))], ['added by you', 'added by bob']);
  assert.deepStrictEqual([set.src(gif('a')), mine(R).src(gif('a'))], ['/wp/gifs/a.gif', '/wp/profile-gifs/a.gif']);
  await assert.rejects(theRooms(room(async () => ({ ok: true })).R).add('x', 'FILE'));
});

test('the list: a row that says the same is the same, whoever adds another', () => {
  const { R } = room(),
    list = createList(theRooms(R), () => true),
    rows = () => list.store.get().rows;
  list.draw([gif('a', 'alice'), gif('b', 'carol')]);
  const [a, b] = rows();
  assert.deepStrictEqual([a.may, b.may], [true, false]);
  list.draw([gif('a', 'alice'), gif('c', 'bob'), gif('b', 'carol')]);
  assert.ok(rows()[0] === a && rows()[2] === b);
  R.roomMeta = { by: 'alice' }; // the room is this viewer's now
  list.draw();
  assert.deepStrictEqual([rows()[0] === a, rows()[2].may], [true, true]);
});

test('removing: asked first, once, and back with a word when the server says no', async () => {
  let sure = false,
    answer;
  const { R, asked } = room(() => new Promise((yes, no) => (answer = { yes, no }))),
    list = createList(theRooms(R), () => sure),
    now = () => list.store.get();
  list.draw([gif('a', 'alice'), gif('b', 'alice')]);
  list.remove('a');
  assert.strictEqual(asked.length, 0);
  sure = true;
  list.remove('a');
  list.remove('a');
  assert.deepStrictEqual([asked.length, now().removing], [1, ['a']]);
  answer.no(says(403, 'Not yours.'));
  await settle();
  assert.deepStrictEqual([now().removing, now().note, now().rows.length], [[], 'Not yours.', 2]);
  list.remove('a');
  answer.yes();
  await settle();
  assert.deepStrictEqual([now().rows.map(r => r.key), now().removing, now().note], [['b'], [], '']);
  list.remove('gone');
  assert.strictEqual(asked.length, 2);
});

test('one that was added is in the list at once, and once', async () => {
  const list = createList(theRooms(room(async () => gif('b', 'alice')).R), () => true);
  list.draw([gif('a', 'alice')]);
  list.add();
  list.store.get().form.giveUp();
  assert.deepStrictEqual([list.store.get().form, list.store.get().rows.length], [null, 1]);
  list.add();
  const { form } = list.store.get();
  form.pick(new File(['x'], 'cat.gif'));
  form.send();
  list.draw([gif('a', 'alice'), gif('b', 'alice')]); // (the socket was quicker)
  await settle();
  assert.strictEqual(list.store.get().form, null);
  assert.deepStrictEqual(
    list.store.get().rows.map(r => r.key),
    ['a', 'b']
  );
});
