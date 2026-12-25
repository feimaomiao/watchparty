// web/src/shared/: what several scripts have in common. Run: node tests/web/test-shared-logic.ts
// A script still in web/ can't import it: one that keeps a copy of its own has a test that holds it to these.
'use strict';
const shared = name => require(`../../web/src/shared/${name}.ts`);
const { isServerMessage, readServerMessage } = shared('message');
const { flag, listOf, number, shape, text } = shared('shape');
const { directSound, readItem, readItems, readPlaybackInfo } = shared('jellyfin');
const { dict, lookUp, own } = shared('dict');
const { CodedError, codeOf, thrown } = shared('errors');
const { lsGet, lsSet } = shared('storage');
let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}

// ---- a frame of /ws ----
eq('message: one of ours', readServerMessage('{"type":"clock","c":1,"s":2}'), { type: 'clock', c: 1, s: 2 });
[
  '',
  'x',
  'null',
  '[]',
  '"clock"',
  '{}',
  '{"type":"new"}',
  '{"type":["clock"]}',
  '{"type":"constructor"}',
  null,
  7
].forEach(raw => eq(`message: ${JSON.stringify(raw)} is none`, readServerMessage(raw), null));
eq('message: parsed already', [isServerMessage({ type: 'msg' }), isServerMessage({ type: 1 })], [true, false]);

// ---- shapes ----
const read = shape({ id: text }, { n: number, on: flag, tags: listOf(text), in: shape({ x: number }, {}) });
eq('shape: all of it', read({ id: 'a', n: 1, on: false, tags: ['t'], in: { x: 1 } }), {
  id: 'a',
  n: 1,
  on: false,
  tags: ['t'],
  in: { x: 1 }
});
eq(
  'shape: nothing without what must be there',
  [read({}), read({ id: 1 }), read(null), read([]), read('a')],
  [undefined, undefined, undefined, undefined, undefined]
);
eq('shape: null or another kind is missing', read({ id: 'a', n: null, on: 'yes', tags: 't', in: { x: '1' } }), {
  id: 'a'
});
eq('shape: a list without what is no part of it', read({ id: 'a', tags: ['t', 1, null] }), { id: 'a', tags: ['t'] });
eq('shape: what it does not know stays', read({ id: 'a', More: [1] }), { id: 'a', More: [1] });
const came = { id: 'a', n: 'x' };
read(came);
eq('shape: what came in is left as it was', came, { id: 'a', n: 'x' });

// ---- Jellyfin ----
eq('item: a season number that is null', readItem({ Id: 'i', Name: 'N', IndexNumber: null }), { Id: 'i', Name: 'N' });
eq('items: none', [readItems({}), readItems({ Items: [] }), readItems('x')], [{}, { Items: [] }, undefined]);
const pi = readPlaybackInfo({
  PlaySessionId: 'p',
  MediaSources: [{ Id: 's', MediaStreams: [{ Index: 1, Type: 'Audio', Codec: 'aac' }], ETag: 'e' }]
});
eq(
  'playback info: down to its tracks, a field we do not know kept',
  [directSound(pi.MediaSources[0]).Index, pi.MediaSources[0].ETag],
  [1, 'e']
);
eq('direct sound: no source', [directSound(null), directSound({ Id: 's' })], [null, null]);

eq('config: a part of it is one', shared('config').readConfig({ partyCopies: true }), { partyCopies: true });

// ---- errors, storage ----
eq(
  'error: its code, its text, no name of its own',
  [
    codeOf(new CodedError('slot')),
    new CodedError('slot').message,
    new CodedError('slot', 'busy').message,
    new CodedError('slot').name
  ],
  ['slot', 'slot', 'busy', 'Error']
);
eq("error: a browser's number stays one", codeOf(new DOMException('', 'AbortError')), 20);
eq('error: none', [codeOf(new Error('x')), codeOf(null), codeOf('slot')], ['', '', '']);
eq('storage: a browser that keeps nothing', [lsGet('a'), lsSet('a', '1')], [null, undefined]);
{
  const kept = new Map();
  global.localStorage = {
    getItem: k => kept.get(k) ?? null,
    setItem: (k, v) => void kept.set(k, v),
    removeItem: k => void kept.delete(k)
  };
  lsSet('a', '1');
  const was = lsGet('a');
  lsSet('a', null);
  eq('storage: kept, then forgotten', [was, lsGet('a')], ['1', null]);
  delete global.localStorage;
}

eq(
  'thrown: the name and the message of whatever it was',
  [new TypeError('x'), 'text', null, undefined, { name: 5, message: 'm' }].map(thrown),
  [
    { name: 'TypeError', message: 'x' },
    { name: '', message: '' },
    { name: '', message: '' },
    { name: '', message: '' },
    { name: '', message: 'm' }
  ]
);

// ---- a map as an object ----
{
  const d = dict();
  eq(
    'dict: nobody is in it from the start',
    ['constructor', '__proto__', 'toString'].map(k => d[k] === undefined),
    [true, true, true]
  );
  const m = { a: 1, constructor: 2 };
  eq(
    'lookUp, own: only what is there itself',
    [lookUp(m, 'a'), lookUp(m, 'constructor'), lookUp({}, 'constructor') === undefined, own({}, 'toString')],
    [1, 2, true, false]
  );
  eq('lookUp: no map', lookUp(null, 'a') === undefined, true);
}

// ---- how a person is shown ----
{
  const { cleanNick, colorForUser, displayName, picPath, validColor } = shared('person');
  const grin = String.fromCodePoint(0x1f600),
    pid = '0123456789abcdef'.repeat(2);
  const cases = [
    [cleanNick, 'Ally', 'Ally'],
    [cleanNick, '  spaced  ', 'spaced'],
    [cleanNick, 'new\nline', 'newline'],
    [cleanNick, 'tab\there', 'tabhere'],
    [cleanNick, '\x7fdel', 'del'],
    [cleanNick, 'x'.repeat(100), 'x'.repeat(64)],
    [cleanNick, grin.repeat(70), grin.repeat(64)],
    [cleanNick, 'a'.repeat(63) + grin + grin, 'a'.repeat(63) + grin],
    [cleanNick, 'a' + grin[0] + 'b', 'a' + grin[0] + 'b'],
    [cleanNick, '', ''],
    [cleanNick, null, ''],
    [cleanNick, undefined, ''],
    [cleanNick, 7, '7'],
    [validColor, '#ff00aa', '#ff00aa'],
    [validColor, '#FF00AA', '#FF00AA'],
    ...['#fff', 'red', '#12345g', ' #ff00aa', '', null, undefined, 5].map(x => [validColor, x, '']),
    [colorForUser, 'alice', 'hsl(0, 70%, 66%)'],
    [colorForUser, 'Bob', 'hsl(5, 70%, 66%)'],
    [colorForUser, '', 'hsl(0, 70%, 66%)'],
    [colorForUser, null, 'hsl(0, 70%, 66%)'],
    [colorForUser, 'a much longer account name ' + grin, 'hsl(58, 70%, 66%)'],
    [picPath, pid, '/pictures/' + pid + '.jpg'],
    ...['', null, undefined, pid + '0', '../config.json', pid.toUpperCase(), 'javascript:alert(1)'].map(x => [
      picPath,
      x,
      ''
    ])
  ];
  for (const [f, x, want] of cases) eq(`${f.name}: ${JSON.stringify(x)}`, f(x), want);
  const pairs = [
    ['Bob', 'alice'],
    ['', 'alice'],
    ['   ', 'alice'],
    [null, 'alice'],
    ['Bob', ''],
    [undefined, undefined]
  ];
  eq(
    'displayName',
    pairs.map(p => displayName(...p)),
    ['Bob', 'alice', 'alice', 'alice', 'Bob', '']
  );
}

if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('all shared helper tests passed');
