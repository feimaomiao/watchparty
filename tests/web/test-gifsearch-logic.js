// GIF search on KLIPY (web/src/gif-search/klipy.ts): what it asks for, and what it makes of an answer. No
// request leaves here. The view and the key are tests/harness/render-test-gif-search.html's.
const assert = require('assert');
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
console.log('GIF search helpers ok');
