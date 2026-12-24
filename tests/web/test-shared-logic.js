// web/src/shared/: what several scripts have in common. Run: node tests/web/test-shared-logic.js
// A script still in web/ can't import it, so it keeps copies of its own; each one's test holds them to these.
'use strict';
const shared = name => require(`../../web/src/shared/${name}.ts`);
const { isServerMessage, readServerMessage } = shared('message');
const { flag, listOf, number, shape, text } = shared('shape');
const { directSound, readItem, readItems, readPlaybackInfo } = shared('jellyfin');
const { dict, own } = shared('dict');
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
  d.constructor = 1;
  eq(
    'own: only what was put there',
    [own(d, 'constructor'), own(d, 'toString'), own({}, 'toString')],
    [true, false, false]
  );
}

// ---- chat-overlay.js still has copies of these (room.js's are held to chat-overlay.js's in test-room-logic.js) ----
{
  const ov = require('../../web/chat-overlay.js');
  const { cleanNick, colorForUser, displayName, picPath, validColor } = shared('person');
  const { wheelSteps } = shared('wheel');
  const grin = String.fromCodePoint(0x1f600),
    pid = '0123456789abcdef'.repeat(2);
  const cases = {
    cleanNick: [
      cleanNick,
      ['Ally', '  spaced  ', 'new\nline', 'tab\there', String.fromCharCode(127) + 'del', 'x'.repeat(100)].concat([
        grin.repeat(70),
        'a'.repeat(63) + grin + grin,
        'a' + grin[0] + 'b',
        '',
        null,
        undefined,
        7
      ])
    ],
    validColor: [validColor, ['#ff00aa', '#FF00AA', '#fff', 'red', '#12345g', ' #ff00aa', '', null, undefined, 5]],
    colorForUser: [colorForUser, ['alice', 'Bob', '', null, 'a much longer account name ' + grin]],
    picPath: [
      picPath,
      [pid, '', null, undefined, pid + '0', '../config.json', pid.toUpperCase(), 'javascript:alert(1)']
    ]
  };
  for (const [name, [f, xs]] of Object.entries(cases))
    eq(
      `${name}: chat-overlay.js agrees`,
      xs.map(x => ov[name](x)),
      xs.map(x => f(x))
    );
  const pairs = [
    ['Bob', 'alice'],
    ['', 'alice'],
    ['   ', 'alice'],
    [null, 'alice'],
    ['Bob', ''],
    [undefined, undefined]
  ];
  eq(
    'displayName: chat-overlay.js agrees',
    pairs.map(p => ov.displayName(...p)),
    pairs.map(p => displayName(...p))
  );
  const turns = [
    [-100, 0],
    [100, 0],
    [-3, 1],
    [10, 0],
    [10, 0],
    [10, 0],
    [10, 0],
    [-10, 0],
    [-10, 0],
    [20, 0],
    [0, 0],
    [1, 2]
  ];
  const run = f => {
    let acc = 0;
    return turns.map(([dy, mode]) => {
      const w = f(acc, dy, mode);
      acc = w.acc;
      return w;
    });
  };
  eq('wheelSteps: chat-overlay.js agrees', run(ov.wheelSteps), run(wheelSteps));
}

if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('all shared helper tests passed');
