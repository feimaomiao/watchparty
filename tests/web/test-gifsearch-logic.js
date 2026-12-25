// GIF search on KLIPY (web/src/gif-search/): what it asks for, what it makes of an answer, and what there is to show
// meanwhile. No request leaves here. The view is tests/harness/render-test-gif-search.html's.
const assert = require('assert');
const { test } = require('node:test');
const { createSearch, sayOf } = require('../../web/src/gif-search/search.ts');
const { searchUrl, gifOf, answerOf } = require('../../web/src/gif-search/klipy.ts');

// ---- the question ----
{
  const u = new URL(searchUrl('a/b?c#d', 'cat & dog/#?', 3, 'low'));
  assert.strictEqual(u.origin, 'https://api.klipy.com');
  assert.strictEqual(u.pathname, '/api/v1/a%2Fb%3Fc%23d/gifs/search'); // a key can't change what is asked
  assert.deepStrictEqual(Object.fromEntries(u.searchParams), {
    q: 'cat & dog/#?',
    page: '3',
    per_page: '24',
    content_filter: 'low',
    format_filter: 'webp,gif'
  });
}

// ---- one GIF ----
const at = (size, kind) => 'https://static.klipy.com/ii/cat-' + size + '.' + kind;
const pic = (size, kind, more) => ({ url: at(size, kind), width: 498, height: 280, size: 9, ...more });
const sizes = (names, kinds) =>
  Object.fromEntries(names.map(s => [s, Object.fromEntries(kinds.map(k => [k, pic(s, k)]))]));
const all = sizes(['hd', 'md', 'sm', 'xs'], ['gif', 'webp', 'jpg', 'mp4', 'webm']);
const cat = { id: 77, slug: 'party-cat', title: 'Party Cat', type: 'gif', file: all };
const urls = item => {
  const g = gifOf(item);
  return g && [g.gif.url, g.small.url].map(u => u.split('cat-')[1]).join(' ');
};
{
  assert.deepStrictEqual(gifOf(cat).gif, {
    kind: 'klipy',
    id: 'party-cat',
    url: at('md', 'webp'),
    w: 498,
    h: 280,
    name: 'Party Cat'
  });
  const big = { width: 4000 };
  [
    ['a mid-sized one is sent, a small one shown', all, 'md.webp sm.webp'],
    ['no mid size', sizes(['hd', 'sm', 'xs'], ['gif', 'webp']), 'sm.webp sm.webp'],
    ['only the large', sizes(['hd'], ['webp']), 'hd.webp hd.webp'],
    ['a small WebP before a mid-sized GIF', { md: { gif: pic('md', 'gif') }, xs: all.xs }, 'xs.webp xs.webp'],
    ['no WebP at all', sizes(['hd', 'md', 'sm'], ['gif', 'mp4']), 'md.gif sm.gif'],
    ['one the server would refuse: the next', { ...all, md: { webp: pic('md', 'webp', big) } }, 'sm.webp sm.webp'],
    [
      "one that isn't on KLIPY",
      { ...all, md: { webp: pic('md', 'webp', { url: 'https://evil.example/cat-md.webp' }) } },
      'sm.webp sm.webp'
    ],
    ['only films', sizes(['hd', 'md', 'sm'], ['mp4', 'webm']), null],
    ['a size that is no number', { md: { webp: pic('md', 'webp', { height: '280' }) } }, null],
    ['half a pixel', { md: { webp: pic('md', 'webp', { height: 280.5 }) } }, null],
    ['nothing', {}, null],
    ['no files', undefined, null],
    ['empty sizes', { md: null, sm: {}, xs: { webp: null } }, null]
  ].forEach(([what, file, want]) => assert.strictEqual(urls({ ...cat, file }), want, what));

  // what isn't a GIF of its search
  for (const item of [null, 7, 'x', [], {}, { ...cat, type: 'ad' }, { ...cat, type: 'sticker' }])
    assert.strictEqual(gifOf(item), null, JSON.stringify(item));
  // its id: the slug, or the number when the slug is none
  const id = more => (gifOf({ ...cat, ...more }) || { gif: {} }).gif.id;
  assert.deepStrictEqual(
    [id({ slug: undefined }), id({ slug: 'a b' }), id({ slug: '', id: 'x_1' }), id({ slug: '../x', id: undefined })],
    ['77', '77', 'x_1', undefined]
  );
  const title = t => gifOf({ ...cat, title: t }).gif.name;
  assert.deepStrictEqual(
    [title('  a\n b '), title(''), title(undefined), title({}), title('x'.repeat(500)).length],
    ['a b', 'GIF', 'GIF', 'GIF', 200]
  );
}

// ---- an answer ----
{
  const page = (data, has_next) => ({ result: true, data: { data, has_next, current_page: 1, per_page: 24 } });
  const got = answerOf(200, page([cat, null, { ...cat, type: 'ad' }], true));
  assert.deepStrictEqual([got.items.length, got.more], [1, true]);
  assert.deepStrictEqual(answerOf(200, page([], false)), { items: [], more: false });
  assert.strictEqual(answerOf(200, page([cat])).more, false);
  [
    [429, null, 'many'],
    [429, page([cat], false), 'many'],
    [400, null, 'away'],
    [422, {}, 'away'],
    [401, {}, 'refused'],
    [403, {}, 'refused'],
    [404, null, 'refused'],
    [200, { result: false, errors: {} }, 'refused'],
    [500, null, 'away'],
    [503, page([cat], false), 'away'],
    [200, null, 'away'],
    [200, {}, 'away'],
    [200, { result: true, data: {} }, 'away'],
    [200, [], 'away']
  ].forEach(([status, j, say]) =>
    assert.deepStrictEqual(answerOf(status, j), { say }, status + ' ' + JSON.stringify(j))
  );
}

// ---- the search ----
/** One in a room of the default filter, whose server and KLIPY answer when the test says so. */
function searching() {
  const keys = [],
    asked = [];
  const S = createSearch(
    () => new Promise((yes, no) => keys.push({ yes, no })),
    (url, how) =>
      new Promise((yes, no) => {
        const u = new URL(url);
        const drop = () => no(new Error('gone'));
        how.signal.addEventListener('abort', drop);
        asked.push({
          key: u.pathname.split('/')[3],
          words:
            u.searchParams.get('q') + ' ' + u.searchParams.get('page') + ' ' + u.searchParams.get('content_filter'),
          how,
          no: drop,
          finds: (ids, has_next = false) =>
            yes(Response.json({ result: true, data: { data: ids.map(one), has_next } })),
          status: status => yes(new Response('{}', { status }))
        });
      })
  );
  const one = slug => ({ ...cat, slug });
  S.filterIs(undefined);
  S.keyIs('k1');
  return {
    S,
    keys,
    asked,
    key: (i, key, id) => keys[i].yes(Response.json({ key, id })),
    now: () => S.store.get(),
    ids: () => S.store.get().items.map(f => f.gif.id)
  };
}
const settle = () => new Promise(done => setTimeout(done));

test('a search: the key once, KLIPY told nothing of who asks, and what it found', async () => {
  const { S, keys, asked, key, now, ids } = searching();
  assert.deepStrictEqual([now().on, sayOf(now())], [true, 'KLIPY sees what you search for and your IP address.']);
  S.search('   ');
  assert.strictEqual(keys.length, 0);
  S.search(' cat ');
  S.search('cat'); // the same one, on its way
  assert.strictEqual(sayOf(now()), 'Searching…');
  key(0, 'KEY', 'k1');
  await settle();
  assert.deepStrictEqual([keys.length, asked.map(a => a.words), asked[0].key], [1, ['cat 1 medium'], 'KEY']);
  assert.deepStrictEqual([asked[0].how.credentials, asked[0].how.referrerPolicy], ['omit', 'no-referrer']);
  asked[0].finds(['a', 'b'], true);
  await settle();
  assert.deepStrictEqual([ids(), now().more, sayOf(now())], [['a', 'b'], true, '']);
  assert.ok(!JSON.stringify(now()).includes('KEY'));
});

test('the next page comes after the first, and the same search again asks nobody', async () => {
  const { S, keys, asked, key, now, ids } = searching();
  S.search('cat');
  key(0, 'KEY', 'k1');
  await settle();
  asked[0].finds(['a'], true);
  await settle();
  const { run, items } = now();
  S.next();
  S.next();
  await settle();
  asked[1].finds(['b']);
  await settle();
  assert.deepStrictEqual([asked.length, asked[1].words, ids(), now().more], [2, 'cat 2 medium', ['a', 'b'], false]);
  assert.ok(now().run === run && now().items[0] === items[0]);
  S.search('dog');
  await settle();
  asked[2].finds([]);
  await settle();
  assert.strictEqual(sayOf(now()), 'KLIPY found nothing for “dog”.');
  S.search('cat');
  assert.deepStrictEqual([ids(), now().say, asked.length, keys.length], [['a'], '', 3, 1]);
});

test('another search ends the one that is out, whose answer nobody hears', async () => {
  const { S, asked, key, now, ids } = searching();
  S.search('cat');
  key(0, 'KEY', 'k1');
  await settle();
  S.search('dog');
  await settle();
  assert.deepStrictEqual([asked[0].how.signal.aborted, now().say], [true, 'busy']);
  asked[1].finds(['d']);
  await settle();
  assert.deepStrictEqual([ids(), now().q, now().say], [['d'], 'dog', '']);
});

test('no answer: said so, and More or the same words ask again', async () => {
  const { S, asked, key, now, ids } = searching();
  S.search('cat');
  key(0, 'KEY', 'k1');
  await settle();
  asked[0].finds(['a'], true);
  await settle();
  S.next();
  await settle();
  asked[1].no();
  await settle();
  assert.deepStrictEqual([now().say, ids(), now().more], ['away', ['a'], true]);
  S.next();
  await settle();
  asked[2].status(429);
  await settle();
  assert.deepStrictEqual([now().say, asked[2].words], ['many', 'cat 2 medium']);
});

test('a key KLIPY refuses is forgotten, and the server asked once for a new one', async () => {
  const { S, keys, asked, key, now, ids } = searching();
  S.search('cat');
  key(0, 'OLD', 'k1');
  await settle();
  asked[0].status(401);
  await settle();
  key(1, 'NEW', 'k2');
  await settle();
  assert.strictEqual(asked[1].key, 'NEW');
  asked[1].finds(['a']);
  await settle();
  assert.deepStrictEqual(ids(), ['a']);
  // a server that has only the refused one
  const other = searching();
  other.S.search('cat');
  other.key(0, 'OLD', 'k1');
  await settle();
  other.asked[0].status(403);
  await settle();
  other.key(1, 'OLD', 'k1');
  await settle();
  assert.deepStrictEqual([other.asked.length, other.now().say], [1, 'refused']);
  other.S.search('cat');
  assert.strictEqual(other.keys.length, 3); // it isn't kept
  assert.deepStrictEqual([keys.length, now().say], [2, '']);
});

test('the server without a search, one signed out, and one away', async () => {
  const say = async answer => {
    const { S, keys, now } = searching();
    S.search('cat');
    answer(keys[0]);
    await settle();
    return now().say;
  };
  assert.strictEqual(await say(k => k.yes(new Response('', { status: 404 }))), 'off');
  assert.strictEqual(await say(k => k.yes(new Response('', { status: 401 }))), 'signedout');
  assert.strictEqual(await say(k => k.yes(Response.json({ key: 7 }))), 'server');
  assert.strictEqual(await say(k => k.no(new TypeError('x'))), 'server');
});

test('the host turns it off, and on again', async () => {
  const { S, asked, key, now } = searching();
  S.search('cat');
  key(0, 'KEY', 'k1');
  await settle();
  S.keyIs(null);
  assert.deepStrictEqual([asked[0].how.signal.aborted, now().on, now().say, now().q], [true, false, 'off', 'cat']);
  S.keyIs('k2');
  assert.deepStrictEqual([now().on, now().say], [true, '']);
});

test("another filter in the room: what was found with the last one goes, and isn't what the new one finds", async () => {
  const { S, asked, key, now, ids } = searching();
  S.filterIs('low'); // before any search: nothing to say
  assert.strictEqual(now().say, '');
  S.search('cat');
  key(0, 'KEY', 'k1');
  await settle();
  asked[0].finds(['a']);
  await settle();
  S.filterIs('low');
  assert.deepStrictEqual(ids(), ['a']);
  S.filterIs('high');
  assert.deepStrictEqual([ids(), sayOf(now())], [[], "The room's GIF filter changed. Search again."]);
  S.search('cat');
  await settle();
  assert.deepStrictEqual(
    asked.map(a => a.words),
    ['cat 1 low', 'cat 1 high']
  );
});
