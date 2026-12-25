// web/src/shared/: what several scripts have in common. Run: node tests/web/test-shared-logic.ts
// A script still in web/ can't import it: one that keeps a copy of its own has a test that holds it to these.
import { readConfig } from '../../web/src/shared/config.ts';
import { dict, lookUp, own } from '../../web/src/shared/dict.ts';
import { CodedError, codeOf, thrown } from '../../web/src/shared/errors.ts';
import { directSound, readItem, readItems, readPlaybackInfo } from '../../web/src/shared/jellyfin.ts';
import { isServerMessage, readServerMessage } from '../../web/src/shared/message.ts';
import { cleanNick, colorForUser, displayName, picPath, validColor } from '../../web/src/shared/person.ts';
import { flag, listOf, number, shape, text } from '../../web/src/shared/shape.ts';
import { lsGet, lsSet } from '../../web/src/shared/storage.ts';
import { loosely, there } from './typed.ts';

let failures = 0;
function eq(name: string, got: unknown, want: unknown) {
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
const nothing: object = {};
eq('items: none', [readItems({}), readItems({ Items: [] }), readItems('x')], [nothing, { Items: [] }, undefined]);
const [source] = there(
  readPlaybackInfo({
    PlaySessionId: 'p',
    MediaSources: [{ Id: 's', MediaStreams: [{ Index: 1, Type: 'Audio', Codec: 'aac' }], ETag: 'e' }]
  })?.MediaSources
);
eq(
  'playback info: down to its tracks, a field we do not know kept',
  [directSound(source)?.Index, there(source).ETag],
  [1, 'e']
);
eq('direct sound: no source', [directSound(null), directSound({ Id: 's' })], [null, null]);

eq('config: a part of it is one', readConfig({ partyCopies: true }), { partyCopies: true });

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
  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k)
    }
  });
  lsSet('a', '1');
  const was = lsGet('a');
  lsSet('a', null);
  eq('storage: kept, then forgotten', [was, lsGet('a')], ['1', null]);
  Reflect.deleteProperty(globalThis, 'localStorage');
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
  const d = dict<number>();
  eq(
    'dict: nobody is in it from the start',
    ['constructor', '__proto__', 'toString'].map(k => d[k] === undefined),
    [true, true, true]
  );
  const m = { a: 1, constructor: 2 };
  eq(
    'lookUp, own: only what is there itself',
    [lookUp(m, 'a'), lookUp(m, 'constructor'), lookUp({ a: 1 }, 'constructor') === undefined, own({}, 'toString')],
    [1, 2, true, false]
  );
  eq('lookUp: no map', lookUp(null, 'a') === undefined, true);
}

// ---- how a person is shown ----
{
  const grin = String.fromCodePoint(0x1f600),
    pid = '0123456789abcdef'.repeat(2);
  type Case = [f: (x: never) => string, x: unknown, want: string];
  const cases: Case[] = [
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
    ...['#fff', 'red', '#12345g', ' #ff00aa', '', null, undefined, 5].map((x): Case => [validColor, x, '']),
    [colorForUser, 'alice', 'hsl(0, 70%, 66%)'],
    [colorForUser, 'Bob', 'hsl(5, 70%, 66%)'],
    [colorForUser, '', 'hsl(0, 70%, 66%)'],
    [colorForUser, null, 'hsl(0, 70%, 66%)'],
    [colorForUser, 'a much longer account name ' + grin, 'hsl(58, 70%, 66%)'],
    [picPath, pid, '/pictures/' + pid + '.jpg'],
    ...['', null, undefined, pid + '0', '../config.json', pid.toUpperCase(), 'javascript:alert(1)'].map((x): Case => [
      picPath,
      x,
      ''
    ])
  ];
  for (const [f, x, want] of cases) eq(`${f.name}: ${JSON.stringify(x)}`, loosely(f, x), want);
  const pairs: Parameters<typeof displayName>[] = [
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
