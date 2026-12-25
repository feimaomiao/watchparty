// web/src/admin/ without its components: what a save sends, what the server's answers do, the session, the sign-in, and
// the calls' tables. Run: node tests/web/test-admin-logic.ts
// What it looks like, and that the components are wired to this: tests/harness/render-test-admin.html and
// tests/e2e_call/admin_check.ts.
import { mock } from 'node:test';
import * as calls from '../../web/src/admin/calls.ts';
import { createAdmin, unsaved } from '../../web/src/admin/model.ts';
import { createSession } from '../../web/src/admin/session.ts';
import { changedPages, drafted, pageData, payload, refusal, secretsOf } from '../../web/src/admin/settings.ts';
import type { Draft, FieldId, Page, Secret, SecretId } from '../../web/src/admin/settings.ts';
import { createSignIn } from '../../web/src/admin/signin.ts';
import { watchCalls } from '../../web/src/admin/watch-calls.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { parseJson } from '../../web/src/shared/json.ts';
import { recordOf } from '../../web/src/shared/shape.ts';
import { there } from './typed.ts';

let failures = 0;
process.exitCode = 1; // (an answer that never comes ends this early, and without a word)
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}

// ---- a browser's page, as far as these ask for it ----
const store = () => {
  const kept = new Map<string, string>();
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k)
  };
};
const went: string[] = [];
type Asked = RequestInit & { url: string };
let asked: Asked[] = [],
  answer: (url: string, opts: RequestInit) => Response | Promise<Response> = () => new Response('{}');
Object.assign(globalThis, {
  localStorage: store(),
  sessionStorage: store(),
  location: { pathname: '//watch/admin', hash: '', search: '', replace: (to: string) => went.push(to) },
  fetch: (url: string, opts: RequestInit = {}) => {
    asked.push({ url, ...opts });
    return Promise.resolve(answer(url, opts));
  }
});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
/** What a body, or anything that was JSON, has in it. */
const fields = (text: unknown) => there(recordOf((x: unknown) => x)(parseJson(text)));
const signedInAs = (token: string) => localStorage.setItem('wp_room_auth', JSON.stringify({ token }));

const SENT_BACK = {
  instanceName: 'Film club',
  reactionSet: ['👍', '❤️'],
  sevenTv: { enabled: true, setIds: ['global', 'abc'] },
  historySize: 50,
  callStun: [],
  relayProbe: false,
  partyCopies: true,
  roomGraceMin: 240,
  copyCacheGb: 40,
  copyCacheDays: 1.5,
  jellyfinPublicUrl: 'https://jf.example.com',
  jellyfinServerUrl: '',
  jellyfinAuth: true,
  emotePollMin: 20,
  turnKeyId: '',
  turnUrls: ['turn:a.example.com', 'turn:b.example.com'],
  turnTtlS: 86400,
  turnForce: false,
  ntfyUrl: '',
  ntfyTopic: 'films',
  clientIpHeader: 'X-Forwarded-For'
};
const SETTINGS = { ...SENT_BACK, ffmpeg: 'ffmpeg' };
const PAGE = {
  settings: SETTINGS,
  kept: { adminPassword: false, klipyKey: true, turnKeyToken: false, turnSecret: true, ntfyToken: false },
  status: { emotes: '2 emotes', calls: 'none', jellyfin: 'here' }
};
/** A page that has `data` in it, or nothing. */
function inPage(data?: unknown): Document {
  const script = data === undefined ? null : { textContent: JSON.stringify(data) };
  Object.assign(globalThis, { document: { getElementById: (id: string) => (id === 'adminData' ? script : null) } });
  return document;
}

// ---- the page's data ----
eq('page: read as it is', pageData(inPage(PAGE)), PAGE);
eq(
  'page: without a setting it is none',
  pageData(inPage({ ...PAGE, settings: { ...SETTINGS, turnUrls: null } })),
  undefined
);
eq('page: without any', pageData(inPage()), undefined);

// ---- what a save sends ----
const draft = drafted(SETTINGS),
  none = secretsOf(PAGE.kept);
const all = fields(JSON.stringify(payload(draft, none)));
eq(
  'payload: nothing typed, every setting goes back as it is',
  Object.keys(SENT_BACK).map(k => [k, all[k]]),
  Object.entries(SENT_BACK)
);
eq('payload: ...no secret, and not ffmpeg', Object.keys(all).sort(), Object.keys(SENT_BACK).sort());
const typed = (change: Partial<Draft>) => fields(JSON.stringify(payload({ ...draft, ...change }, none)));
const sent: [name: string, change: Partial<Draft>, key: string, want: unknown][] = [
  ['a list is one thing a line', { callStun: '\n stun:a \n\nstun:b\n' }, 'callStun', ['stun:a', 'stun:b']],
  ['reactions part at any space', { reactionSet: ' 👍  ❤️\t😂 ' }, 'reactionSet', ['👍', '❤️', '😂']],
  ['an address loses the spaces around it', { ntfyUrl: ' https://n.example.com ' }, 'ntfyUrl', 'https://n.example.com'],
  ['the name keeps them (the server says what it takes)', { instanceName: ' a ' }, 'instanceName', ' a '],
  ['half a number is refused by the server, not guessed', { historySize: '' }, 'historySize', null],
  ['a whole number', { emotePollMin: '7.9' }, 'emotePollMin', 7],
  ['a size can be a fraction', { copyCacheGb: '1.5' }, 'copyCacheGb', 1.5],
  ['no size', { copyCacheGb: ' ' }, 'copyCacheGb', null]
];
for (const [name, change, key, want] of sent) eq(`payload: ${name}`, typed(change)[key], want);
const secrets = (change: Partial<Secret>) =>
  payload(draft, { ...none, klipyKey: { ...none.klipyKey, ...change } }).klipyKey;
eq(
  'secret: left alone, typed, cleared, cleared and typed',
  [secrets({}), secrets({ typed: ' k ' }), secrets({ cleared: true }), secrets({ cleared: true, typed: 'n' })],
  [undefined, ' k ', '', 'n']
);

eq(
  'changed: the pages, by their settings',
  [
    ...changedPages(
      payload({ ...draft, instanceName: 'x', turnForce: true, turnTtlS: '5' }, none),
      payload(draft, none)
    )
  ],
  ['general', 'calls']
);
eq(
  'changed: typed another way is the same',
  changedPages(payload({ ...draft, callStun: '\n' }, none), payload(draft, none)).size,
  0
);

eq('refusal: under the field it names', refusal('historySize must be 1 to 500'), {
  page: 'chat',
  el: 'historySize',
  text: 'Messages kept per room must be 1 to 500'
});
eq('refusal: a part of a setting', refusal('sevenTv.setIds must be a list'), {
  page: 'chat',
  el: 'sevenSetIds',
  text: 'Emote sets must be a list'
});
eq(
  'refusal: about none',
  [refusal('could not save config: disk full'), refusal('constructor is odd'), refusal('')],
  [null, null, null]
);

// ---- the model, the session and the sign-in: with a server that answers what the test says ----
const start = () => {
  const shown: Page[] = [];
  asked = [];
  const it = createAdmin(PAGE, createSession('/watch/admin'), p => shown.push(p));
  return { it, shown, now: it.store.get };
};
const body = (n: number) => fields(there(asked[n]).body);
Object.assign(globalThis, {
  DOMParser: class {
    parseFromString(html: string) {
      return inPage(parseJson(html));
    }
  }
});

{
  const { it, now } = start();
  it.type('instanceName', 'Two');
  it.typeSecret('turnSecret', 's');
  it.clearSecret('klipyKey');
  eq('type: marked', [...unsaved(now())].sort(), ['calls', 'chat', 'general']);
  let free = () => {};
  answer = (_, o) =>
    o.method === 'POST'
      ? new Promise(r => (free = () => r(json(200, { ok: true, secrets: { turnSecret: true } }))))
      : json(200, { ...PAGE, status: { ...PAGE.status, emotes: 'new' } });
  const saving = it.save();
  void it.save(); // (Enter, once more)
  it.type('ntfyTopic', 'later');
  it.typeSecret('ntfyToken', 'later too');
  free();
  await saving;
  await new Promise(r => setTimeout(r));
  eq(
    'save: one POST, to this server, whatever the address starts with',
    asked.map(a => [a.method ?? 'GET', a.url]),
    [
      ['POST', '/watch/admin'],
      ['GET', '/watch/admin']
    ]
  );
  eq('save: JSON (a form’s types are refused)', there(asked[0]).headers, { 'Content-Type': 'application/json' });
  eq(
    'save: typed and cleared secrets go, the others are not named',
    [body(0).turnSecret, body(0).klipyKey, 'turnKeyToken' in body(0), 'jellyfinId' in body(0)],
    ['s', '', false, false]
  );
  eq(
    'save: the secrets are gone from the page',
    [now().secrets.turnSecret, now().secrets.klipyKey],
    [
      { kept: true, cleared: false, typed: '' },
      { kept: false, cleared: false, typed: '' }
    ]
  );
  eq(
    'save: what was typed meanwhile is still unsaved',
    [[...unsaved(now())], now().secrets.ntfyToken.typed],
    [['notify'], 'later too']
  );
  eq(
    'save: said, and the server’s lines are new',
    [now().toast, now().status.emotes, now().saving],
    [{ text: 'Settings saved.', on: true }, 'new', false]
  );
}
{
  const { it, now } = start();
  const ids: SecretId[] = ['adminPassword', 'klipyKey', 'turnKeyToken', 'turnSecret', 'ntfyToken'],
    kept = dict<boolean>();
  for (const id of ids) kept[id] = true;
  for (const id of ids) it.typeSecret(id, 'new ' + id);
  it.type('ntfyTopic', 'sent');
  answer = (_, o) => {
    if (o.method === 'POST') {
      it.type('ntfyTopic', 'later');
      it.typeSecret('klipyKey', 'typed again');
    }
    return json(200, { ok: true, secrets: kept });
  };
  await it.save();
  const { saved, secrets } = now();
  eq(
    'save: no secret stays in the page but what was typed after it went',
    [JSON.stringify(saved).includes('new '), ids.map(id => secrets[id].typed), saved.ntfyTopic],
    [false, ['', 'typed again', '', '', ''], 'sent']
  );
  eq('save: ...and that is not saved, nor is a field edited again', [...unsaved(now())].sort(), ['chat', 'notify']);
  await it.save();
  eq('save: until the next one', unsaved(now()).size, 0); // (the same typed again is what was sent)
}
{
  const { it, now } = start();
  answer = () => json(200, { ok: true });
  mock.timers.enable({ apis: ['setTimeout'] });
  const upAfter = (ms: number) => (mock.timers.tick(ms), now().toast.on);
  await it.save();
  const once = [now().toast.on, upAfter(3299), upAfter(1)];
  await it.save();
  const again = [upAfter(2000)];
  await it.save();
  again.push(upAfter(3299), upAfter(1));
  mock.timers.reset();
  eq(
    'saved: said for 3.3 s, from the last save on',
    [once, again],
    [
      [true, true, false],
      [true, true, false]
    ]
  );
}
const refusals: [name: string, reply: () => Response | Promise<Response>, note: string, el?: FieldId][] = [
  [
    'a field',
    () => json(400, { error: 'turnTtlS must be 600 to 604800' }),
    'Not saved: A credential lasts must be 600 to 604800',
    'turnTtlS'
  ],
  [
    'nothing we know',
    () => json(500, { error: 'could not save config: disk full' }),
    "Couldn't save: could not save config: disk full"
  ],
  ['no reason', () => json(400, {}), "Couldn't save: failed"],
  ['no JSON', () => new Response('Bad gateway', { status: 502 }), "Couldn't save: the server answered 502"],
  [
    'no server',
    () => Promise.reject(new TypeError('Failed to fetch')),
    "Couldn't save: the server could not be reached"
  ]
];
for (const [name, reply, note, el] of refusals) {
  const { it, shown, now } = start();
  answer = reply;
  it.type('turnTtlS', '5');
  await it.save();
  eq(
    `refused, ${name}`,
    [now().note, now().refused, shown, now().saving, unsaved(now()).size],
    [note, el ? { el } : null, el ? ['calls'] : [], false, 1]
  );
  eq(`refused, ${name}: an edit takes the error away`, (it.type('turnTtlS', '700'), now().errors.size), 0);
}

// the Jellyfin address is asked by this browser first
const reached: [name: string, reply: () => Response | Promise<Response>, id: string | undefined, says: string][] = [
  [
    'reached',
    () => json(200, { Id: 'AB-CD', ServerName: 'Home' }),
    'abcd',
    'This browser reaches Jellyfin “Home” there.'
  ],
  [
    'not a Jellyfin',
    () => json(200, { hello: 1 }),
    undefined,
    "This browser can't reach Jellyfin there (not a Jellyfin): viewers' browsers need to."
  ],
  [
    'an error',
    () => json(502, {}),
    undefined,
    "This browser can't reach Jellyfin there (HTTP 502): viewers' browsers need to."
  ],
  [
    'too slow',
    () => Promise.reject(new DOMException('x', 'TimeoutError')),
    undefined,
    "This browser can't reach Jellyfin there (no answer): viewers' browsers need to."
  ]
];
for (const [name, reply, id, says] of reached) {
  const { it, now } = start();
  it.type('jellyfinPublicUrl', 'https://new.example.com/');
  answer = url => (url.startsWith('https:') ? reply() : json(200, { ok: true, secrets: dict() }));
  await it.save();
  eq(
    `jellyfin address, ${name}: asked, and saved`,
    [there(asked[0]).url, there(asked[1]).method, body(1).jellyfinId, now().jellyfin?.text],
    ['https://new.example.com/System/Info/Public', 'POST', id, says]
  );
}

// a session that ran out
{
  const { it, now } = start();
  let live = false;
  answer = (url, o) => {
    if (url.endsWith('/session'))
      return (live = new Headers(o.headers).get('X-Jellyfin-Token') === 'tok-admin') ? json(200, {}) : json(403, {});
    return live ? json(200, { ok: true }) : json(401, {});
  };
  await it.save();
  eq('session: ended, signed in nowhere', [now().signedOut, now().saving, asked.length], [true, false, 1]);
  signedInAs('tok-bob');
  await it.save();
  await it.save();
  eq(
    'session: no administrator is asked once',
    [now().signedOut, asked.filter(a => a.url.endsWith('/session')).length],
    [true, 1]
  );
  signedInAs('tok-admin');
  await it.save();
  eq('session: renewed, and the save sent again', [now().signedOut, now().toast.text], [false, 'Settings saved.']);
  localStorage.removeItem('wp_room_auth');
}

{
  const { it, now } = start();
  answer = (_, o) =>
    o.method === 'POST' ? json(200, { ok: true, changed: true, emoteRev: 3, count: 5 }) : json(200, PAGE);
  await it.refreshEmotes();
  eq(
    'emotes: asked again, as JSON',
    [there(asked[0]).url, there(asked[0]).headers, now().refreshed?.text],
    [
      '/watch/admin/refresh-emotes',
      { 'Content-Type': 'application/json' },
      'Updated to rev 3: 5 emotes. Viewers already have them.'
    ]
  );
  answer = () => json(200, { ok: false });
  await it.refreshEmotes();
  eq('emotes: failed', [now().refreshed, now().refreshing], [{ text: 'Refresh failed.', tone: 'bad' }, false]);
}

// ---- the sign-in ----
const signIn = (jellyfin: boolean) => {
  asked = [];
  went.length = 0;
  const it = createSignIn({ jellyfin, quick: true });
  return { it, now: it.store.get };
};
const answers = (get: number, post = 403) => (answer = (_, o) => json(o.method === 'POST' ? post : get, {}));
const visits: [name: string, token: string, get: number, post: number, note: string, quick: boolean][] = [
  ['signed in nowhere', '', 401, 0, '', true],
  [
    'somebody who is no administrator',
    'tok-bob',
    401,
    403,
    "The Jellyfin account signed in on this site isn't an administrator. Sign in as one:",
    false
  ],
  [
    'Jellyfin doesn’t answer',
    'tok-admin',
    401,
    503,
    "Jellyfin can't be reached to check your sign-in. Try again in a moment.",
    false
  ],
  ['that sign-in has ended', 'tok-old', 401, 401, '', true],
  ['what is kept can’t be a token', 'tok-€', 401, 0, '', true]
];
for (const [name, token, get, post, note, quick] of visits) {
  if (token) signedInAs(token);
  const { it, now } = signIn(true);
  answers(get, post);
  await it.start();
  eq(
    `sign-in: ${name}`,
    [now().note, now().asking, now().quick, now().at?.field, went.length],
    [note, true, quick, 'name', 0]
  );
  eq(
    `sign-in: ${name}: the home page's is forgotten only when it ended`,
    localStorage.getItem('wp_room_auth') !== null,
    !!token && post !== 401
  );
  localStorage.removeItem('wp_room_auth');
}
{
  location.hash = '#calls';
  const { it, now } = signIn(true);
  answers(200);
  await it.start();
  eq(
    'sign-in: a session it had: in, without the #page, which is kept',
    [went, sessionStorage.getItem('wp_admin_at')],
    [['/watch/admin'], '#calls']
  );
  const back = signIn(true);
  await back.it.start();
  eq(
    'sign-in: straight back here: it does not go round',
    [went.length, back.now().bad, /cookies/.test(back.now().note), now().asking],
    [0, true, true, false]
  );
}
{
  const { it, now } = signIn(false);
  answers(401, 429);
  await it.submit('', '');
  eq('sign-in: nothing typed, nothing asked', [now().note, asked.length], ['Enter your password.', 0]);
  await it.submit('ignored', 'x');
  eq('sign-in: the password alone', body(0), { name: '', password: 'x', path: '/watch/admin' });
  eq('sign-in: locked', [now().note, now().busy], ['Too many wrong sign-ins: try again in a few s.', false]);
  answer = () => Promise.reject(new TypeError());
  await it.submit('', 'x');
  eq('sign-in: no server', now().note, "The server can't be reached.");
  answers(401, 401);
  await it.submit('', 'x');
  eq('sign-in: wrong', [now().note, now().at], ['Wrong password.', { field: 'password', select: true }]);
}

// ---- the calls ----
{
  asked = [];
  const some = { now: 1, live: [], recent: [], events: [], layoutUsage: dict() };
  answer = () => json(200, some);
  mock.timers.enable({ apis: ['setInterval'] });
  const answered = () => new Promise(r => setTimeout(r));
  const { store: seen, stop } = watchCalls(createSession('/watch/admin'));
  await answered();
  eq('calls: asked at once', [asked.map(a => a.url), seen.get().calls?.now], [['/watch/admin/calls.json'], 1]);
  answer = () => json(500, {});
  mock.timers.tick(9999);
  const before = asked.length;
  mock.timers.tick(1);
  await answered();
  eq(
    'calls: again after 10 s, and what failed is said beside what there was',
    [before, asked.length, seen.get().failed, seen.get().calls?.now],
    [1, 2, '500', 1]
  );
  answer = () => json(200, { ...some, now: 2 });
  mock.timers.tick(10000);
  stop();
  await answered();
  eq('calls: stopped, an answer under way changes nothing', [asked.length, seen.get().calls?.now], [3, 1]);
  mock.timers.tick(30000);
  eq('calls: ...and nothing is asked any more', asked.length, 3);
  mock.timers.reset();
}
const T = 1766570000;
const read = calls.readCalls({
  now: T,
  live: [
    {
      durationS: 4000,
      peak: 2,
      joins: 2,
      reconnects: 0,
      drops: 0,
      roster: [{ user: 'bob', nick: 'B', cam: true, mic: false, grace: true }],
      pairs: [
        {
          user: 'a',
          peer: 'b',
          t: T - 5,
          rttMs: 150,
          relayP50: 30,
          relayP99: 160,
          relayGapMs: 1000,
          lossPct: 5,
          avSkewMs: -200,
          inH: 720,
          inFps: 29.7,
          cand: 'host'
        },
        { user: 'b', peer: 'a', t: T - 100, cand: 'host', candRemote: 'relay' }
      ]
    }
  ],
  recent: [
    {
      start: T,
      durationS: 59,
      people: { constructor: { cam: true, reconnects: 1, drops: 2 }, al: dict() },
      peak: 1,
      joins: 1,
      reconnects: 1,
      drops: 2,
      cut: true
    }
  ],
  events: [{ t: T - 5400, user: 'a', ev: 'join-fail', err: 'E' }],
  layoutUsage: { 'chat sidebar · video float': 2 },
  writeFailing: false
});
const j = there(read),
  live = there(j.live[0]);
eq('calls: another answer is none', [calls.readCalls({}), calls.readCalls(null)], [undefined, undefined]);
const [now1, now2] = calls.pairsTable(live, j.now).rows;
eq('calls: what stands out', now1, [
  'a → b',
  { t: '150 ms', tone: 'warn' },
  null,
  { t: '30 / 160 ms · gap 1000 ms', tone: 'bad' },
  null,
  null,
  { t: '5%', tone: 'bad' },
  null,
  { t: 'voice 200 ms behind', tone: 'warn' },
  '720p @30',
  null,
  'direct (host/?)',
  '? chat · ? video',
  'off',
  '5 s ago'
]);
eq('calls: relayed on either side', now2?.[11], { t: 'relayed', tone: 'warn' });
eq('calls: every row has every column', [now1?.length, now2?.length], [15, 15]);
eq('calls: people of any name', calls.recentTable(j).rows[0]?.[2], 'constructor (camera) · 1 reconnect · 2 drops, al');
eq('calls: who is in it', calls.rosterTable(live).rows, [
  ['B (bob)', 'on', { t: 'muted', tone: 'warn' }, { t: 'reconnecting', tone: 'warn' }]
]);
eq('calls: an event', calls.eventsTable(j).rows, [['2 h ago', 'a', { t: 'join-fail', tone: 'bad' }, null, 'E']]);

if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('all /admin tests passed');
process.exit(0); // (the toast's timer)
