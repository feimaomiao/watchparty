// A download that ends before its time: Stop (or a pause) at every step of its planning, and a storage that is full.
// The real local-copy.js and local-copy-roll.js, as built, on a stub page with a disk, a server and a Jellyfin whose
// answers can be held back. Run: node tests/web/test-localcopy-stop.js
//
// Until 2026-12-24 nothing looked at Stop between the click and the first byte: the whole file came and was saved.
'use strict';
const fs = require('fs'),
  path = require('path'),
  vm = require('vm');
const { WEB_DIST } = require('../toolchain');

let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
let reachedEnd = false;
process.on('exit', () => {
  if (reachedEnd) return;
  console.error('ended before the last test');
  process.exitCode = 1;
});
let unhandled = [];
process.on('unhandledRejection', e => unhandled.push(String(e && e.message)));

const MB = 1048576,
  ID = 'e'.repeat(32),
  DIR = 'New [eeeeeeee]';
const code = name => new vm.Script(fs.readFileSync(path.join(WEB_DIST, name), 'utf8'), { filename: name });
const scripts = { 'local-copy.js': code('local-copy.js'), 'local-copy-roll.js': code('local-copy-roll.js') };
const turns = async (n = 40) => {
  for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r));
};
async function until(what, fn) {
  for (const end = Date.now() + 5000; !fn(); await turns(2)) if (Date.now() > end) throw new Error('never: ' + what);
}

const JELLYFIN = {
  original: { Id: 'm', SupportsDirectPlay: true, Size: 8, Container: 'mp4' },
  convert: { Id: 'm', TranscodingUrl: '/v/stream.mp4?a=1', Container: 'mkv' }
};
// what the server says to a booking: its own copy of the conversion, all there or being fetched, or none of its own
const SLOT = {
  cached: { ok: true, file: 'ticket', ver: 'v1', source: 'cache' },
  fetching: { ok: true, lease: 'L', file: 'ticket', ver: 'v1', source: 'jellyfin' },
  direct: { ok: true, lease: 'L' }
};

/** kind: 'original', or one of SLOT. index, files: what is on the disk: index.json, and [folder, name, bytes]. */
async function page({ kind = 'original', type = 'Episode', index, files = [] }) {
  const p = { hold: null, holdAfter: null, at: null, media: [], leases: new Set(), takes: 0, toasts: [], posts: [] };
  Object.assign(p, { skew: 0, slot: SLOT[kind] });
  let letGo = null;
  // a step named in p.hold waits there until p.go()
  const step = async name => {
    if (p.hold !== name) return;
    p.at = name;
    await new Promise(r => (letGo = r));
  };
  p.go = () => {
    p.hold = null;
    letGo();
  };
  const missing = name => Object.assign(new Error(name), { name: 'NotFoundError' });
  const full = () => new DOMException('no room', 'QuotaExceededError');
  function dir(top) {
    const kids = new Map();
    const get = make => async (name, o) => {
      if (!kids.has(name) && !(o && o.create)) throw missing(name);
      if (!kids.has(name)) kids.set(name, make(name));
      return kids.get(name);
    };
    const file = name => ({
      kind: 'file',
      name,
      data: new Blob([]),
      async getFile() {
        return this.data;
      },
      async createWritable() {
        const said = [];
        return {
          write: async x => {
            if (p.full === name + ' write') throw full();
            said.push(x);
          },
          close: async () => {
            if (name === 'index.json') await step('save');
            if (p.full === name + ' close') throw full();
            this.data = new Blob(said);
          },
          abort: async () => {}
        };
      }
    });
    const folder = get(name => Object.assign(dir(false), { kind: 'directory', name }));
    return {
      kids,
      getFileHandle: get(file),
      getDirectoryHandle: async (name, o) => {
        const d = await folder(name, o);
        if (top && o && o.create) await step('dir');
        return d;
      },
      removeEntry: async name => {
        if (!kids.delete(name)) throw missing(name);
      },
      values: async function* () {
        yield* kids.values();
      }
    };
  }
  const disk = dir(true);
  const put = async (d, name, x) => {
    (await d.getFileHandle(name, { create: true })).data = new Blob([x]);
  };
  for (const [d, name, x] of files) await put(await disk.getDirectoryHandle(d, { create: true }), name, x);
  if (index) await put(disk, 'index.json', JSON.stringify(index));

  const answer = (j, status = 200) => ({ ok: status < 300, status, json: async () => j });
  // bytes a to b (exclusive) of the file, as a response that ends when it's told to
  const body = (n, signal, status) => {
    let left = n;
    const read = async () => {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (p.cut && left < n) throw new TypeError('network error');
      const now = Math.min(left, p.cut ? n / 2 : n);
      left -= now;
      return now ? { done: false, value: new Uint8Array(now) } : { done: true };
    };
    return { ok: true, status, body: { getReader: () => ({ read, cancel: async () => {} }) } };
  };
  async function fetched(url, o = {}) {
    if (/PlaybackInfo/.test(url)) {
      await step('plan');
      return answer({ MediaSources: [JELLYFIN[kind === 'original' ? kind : 'convert']] });
    }
    if (/copies\/slot/.test(url)) {
      const said = JSON.parse(o.body);
      if (said.op === 'free') p.leases.delete(said.lease);
      if (said.op !== 'take') return answer({ ok: true });
      p.takes++;
      if (p.slot.lease) p.leases.add(p.slot.lease); // (booked before its answer is on its way)
      await step('slot');
      return answer(p.slot, p.slot.busy ? 409 : 200);
    }
    if (/copies\/index/.test(url))
      return answer({
        ok: true,
        ver: 'v1',
        init: 9,
        from: 0,
        frags: [[9, 3 * MB - 9, 0, 9]],
        end: 3 * MB,
        size: 3 * MB,
        done: true
      });
    if (/telemetry/.test(url)) {
      if (p.offline) throw new TypeError('Failed to fetch');
      p.posts.push(JSON.parse(o.body));
      return answer({});
    }
    if (/Download|copies\/file|stream\.mp4/.test(url)) {
      const [, a, b] = /bytes=(\d+)-(\d*)/.exec(o.headers?.Range ?? '') ?? [],
        q = new URL(url, 'http://x').searchParams;
      const from = +(a ?? q.get('from') ?? 0),
        to = b ? +b + 1 : +(q.get('to') ?? 8);
      p.media.push(from);
      p.hold = p.hold ?? p.holdAfter; // (a step that comes twice: this time)
      return body(to - from, o.signal, a || q.has('from') ? 206 : 200);
    }
    return answer({});
  }
  class Clock extends Date {
    static now() {
      return Date.now() + p.skew;
    }
  }
  const heard = {},
    intervals = [];
  const win = {
    __WATCHPARTY_BASE: '',
    __wpNotice: { show: t => p.toasts.push(t) },
    addEventListener() {},
    removeEventListener() {},
    __wpHost: {
      config: async () => ({ partyCopies: true }),
      roomSetting: () => false,
      streamOnly: () => false,
      user: () => 'carol',
      token: () => 'tok',
      userId: () => 'u',
      deviceId: () => 'd',
      jellyfinUrl: at => 'http://jf/' + at,
      link: () => null,
      linkSample() {},
      stream: () => ({ pipeBps: () => null, contentBps: () => null }),
      nowItem: () => null,
      item: async Id => {
        await step('item');
        return { Id, Type: type, Name: 'New', MediaSources: [{ Id: 'm' }] };
      }
    }
  };
  // a <video> that says at once what it was given is a whole movie
  const video = () => ({
    canPlayType: () => '',
    removeAttribute() {},
    load() {},
    duration: 0,
    set src(_) {
      setImmediate(() => this.onloadedmetadata());
    }
  });
  const context = vm.createContext({
    window: win,
    console,
    Date: Clock,
    setTimeout: (f, ms) => {
      if (ms > 4000) return 0;
      if (ms === 3000 && p.hold === 'retry') return void step('retry').then(f);
      return setTimeout(f, 1);
    },
    clearTimeout,
    setInterval: f => intervals.push(f),
    clearInterval: n => delete intervals[n - 1],
    performance,
    document: {
      readyState: 'complete',
      addEventListener: (what, f) => (heard[what] = f),
      removeEventListener() {},
      createElement: tag => (tag === 'video' ? video() : {}),
      querySelectorAll: () => [],
      head: {
        appendChild: s => {
          scripts[s.src.slice(1)].runInContext(context);
          s.onload();
        }
      }
    },
    navigator: {
      storage: {
        getDirectory: async () => {
          await step('root');
          return { getDirectoryHandle: async () => disk };
        },
        estimate: async () => {
          await step('free');
          return { quota: 1e12, usage: 0 };
        },
        persist: async () => {
          await step('persist');
          return true;
        }
      }
    },
    localStorage: { getItem: k => (k === 'wp_lc_partsize' ? String(MB) : null), setItem() {}, removeItem() {} },
    location: { href: 'http://x/' },
    fetch: fetched,
    URL: Object.assign(class extends URL {}, { createObjectURL: () => 'blob:copy', revokeObjectURL() {} }),
    Blob,
    AbortController
  });
  scripts['local-copy.js'].runInContext(context);
  await turns();
  p.media.length = 0;
  p.lc = win.__wpLocalCopy;
  p.LC = win.__wpLocalCopyApp;
  p.st = win.__WP_LC_TEST__.st;
  p.lc.setRoomList([{ Id: ID, Type: type, Name: 'New' }]);
  p.reached = name => until(name, () => p.at === name);
  p.tick = async () => {
    for (const f of intervals) f?.();
    await turns();
  };
  /** The page is quiet for long enough: what is listed downloads ahead. */
  p.quiet = () => {
    p.skew += 60000;
    return p.tick();
  };
  /** A stream begins: downloading ahead stands aside. */
  p.play = () => heard.playing({ target: { tagName: 'VIDEO', src: 'http://jf/stream', closest: () => null } });
  p.file = async (d, name) => (await disk.kids.get(d)?.kids.get(name)?.getFile())?.size;
  p.index = async () => JSON.parse(await disk.kids.get('index.json').data.text());
  /** What an ended download leaves: requests for its bytes, records (here and on the disk), folders, slots booked. */
  p.left = async () => {
    await until('its end', () => !p.st.job);
    await turns();
    const saved = disk.kids.has('index.json') ? Object.keys((await p.index()).copies) : [];
    return {
      asked: p.media.length,
      records: [...new Set([...Object.keys(p.st.idx.copies), ...saved])].length,
      folders: [...disk.kids.keys()].filter(k => k !== 'index.json'),
      slots: [...p.leases]
    };
  };
  return p;
}
const NOTHING = { asked: 0, records: 0, folders: [], slots: [] };
const STEPS = ['root', 'item', 'plan', 'free', 'persist', 'slot', 'dir', 'save'];
const stepsOf = kind => STEPS.filter(s => s !== 'slot' || kind !== 'original');

(async () => {
  for (const kind of ['original', ...Object.keys(SLOT)]) {
    const p = await page({ kind });
    eq(`${kind}: with no Stop it is saved`, (await p.lc.downloadNow()) ?? 'saved', 'saved');
    eq('...whole', [(await p.index()).copies[ID].complete, await p.file(DIR, 'part-000.bin')], [true, 8]);
    eq('...and its slot is free', [...p.leases], []);
  }
  for (const kind of ['original', ...Object.keys(SLOT)])
    for (const step of stepsOf(kind)) {
      const p = await page({ kind });
      p.hold = step;
      const ends = p.lc.downloadNow();
      await p.reached(step);
      p.LC.stop('hand');
      p.go();
      eq(`${kind}: Stop at "${step}"`, [await ends, p.st.note, await p.left()], ['stopped', 'Stopped.', NOTHING]);
      if (STEPS.indexOf(step) < STEPS.indexOf('slot')) eq('...and no slot was asked for', p.takes, 0);
    }
  // all of it is here, and its record is being saved: not checked yet, so not a copy yet
  for (const kind of ['original', ...Object.keys(SLOT)])
    for (const how of ['Stop', 'Delete']) {
      const p = await page({ kind });
      p.holdAfter = 'save';
      const ends = p.lc.downloadNow();
      await p.reached('save');
      const gone = how === 'Stop' ? p.LC.stop('hand') : p.LC.remove(ID);
      await turns();
      p.go();
      const said = [await ends, p.st.note];
      await gone;
      // (a conversion straight from Jellyfin can't go on later: nothing of it is kept)
      const kept = how === 'Stop' && kind !== 'direct' ? { records: 1, folders: [DIR] } : {};
      eq(
        `${kind}: ${how} right after the last byte`,
        [...said, await p.left()],
        ['stopped', 'Stopped.', { ...NOTHING, asked: 1, ...kept }]
      );
      eq('...it is no whole copy', !!p.st.idx.copies[ID]?.complete, false);
      if (how === 'Delete') eq('...and marked as deleted here', p.st.idx.done[ID] > 0, true);
    }
  // downloading ahead, paused by a stream
  for (const step of ['plan', 'slot', 'dir']) {
    const p = await page({ kind: 'fetching' });
    p.hold = step;
    await p.quiet();
    await p.reached(step);
    p.play();
    p.go();
    eq(`ahead: a stream begins at "${step}"`, await p.left(), NOTHING);
    const row = p.posts.find(x => x.type === 'copy');
    eq('...and its row says why', [row?.action, row?.stopBy], ['stopped', 'stream']);
  }

  // an earlier copy that got half-way
  const begun = {
    itemId: ID,
    msId: 'm',
    name: 'New',
    container: 'mp4',
    bytes: 4,
    parts: [4],
    complete: false,
    dir: DIR,
    added: 1
  };
  const half = {
    original: { ...begun, kind: 'original', expected: 8 },
    fetching: { ...begun, kind: 'convert', ver: 'v1' }
  };
  for (const [kind, rec] of Object.entries(half))
    for (const step of stepsOf(kind).filter(s => s !== 'dir')) {
      const p = await page({
        kind,
        index: { v: 1, copies: { [ID]: rec }, done: {}, rolls: {} },
        files: [[DIR, 'part-000.bin', 'half']]
      });
      p.hold = step;
      const ends = p.lc.downloadNow();
      await p.reached(step);
      p.LC.stop('hand');
      p.go();
      eq(
        `${kind}, half of it here: Stop at "${step}"`,
        [await ends, await p.left()],
        ['stopped', { ...NOTHING, records: 1, folders: [DIR] }]
      );
      const now = (await p.index()).copies[ID];
      eq(
        '...what is here stays',
        [now.bytes, now.parts, now.lease, await p.file(DIR, 'part-000.bin')],
        [4, [4], undefined, 4]
      );
    }
  {
    // the conversion is another one by now, so what is here can't go on: it goes only once the new one begins
    const p = await page({
      kind: 'fetching',
      index: { v: 1, copies: { [ID]: { ...half.fetching, ver: 'v0' } }, done: {}, rolls: {} },
      files: [[DIR, 'part-000.bin', 'half']]
    });
    p.hold = 'slot';
    const ends = p.lc.downloadNow();
    await p.reached('slot');
    p.LC.stop('hand');
    p.go();
    eq(
      'half of another conversion here: Stop at "slot"',
      [await ends, await p.left()],
      ['stopped', { ...NOTHING, records: 1, folders: [DIR] }]
    );
    eq('...stays too', await p.file(DIR, 'part-000.bin'), 4);
  }
  {
    const p = await page({ kind: 'direct' });
    p.slot = { ok: false, busy: { user: 'bob', name: 'B' } };
    p.hold = 'slot';
    const ends = p.lc.downloadNow();
    await p.reached('slot');
    p.LC.stop('hand');
    p.go();
    eq("the slot is somebody else's, said after Stop: stopped", await ends, 'stopped');
    eq("...and Download now doesn't wait for it", p.lc.nowState().why, '');
  }
  {
    // the store switched: the index is the new one's, with a whole copy of the same item
    const p = await page({ kind: 'original' });
    p.hold = 'dir';
    const ends = p.lc.downloadNow();
    await p.reached('dir');
    p.LC.stop('store');
    p.st.idx.copies = { [ID]: { ...begun, complete: true } };
    p.go();
    await ends;
    eq("a stop that switched the store: the other one's copy stays", p.st.idx.copies[ID]?.complete, true);
  }
  {
    const p = await page({ kind: 'original' });
    p.hold = 'retry';
    p.cut = true;
    const ends = p.lc.downloadNow();
    await p.reached('retry');
    p.cut = false;
    p.LC.stop('hand');
    eq(
      'Stop while a cut download waits to go on',
      [await ends, await p.left()],
      ['stopped', { asked: 1, records: 1, folders: [DIR], slots: [] }]
    );
    eq('...what came stays', await p.file(DIR, 'part-000.bin'), 4);
  }

  for (const when of ['write', 'close']) {
    const p = await page({ kind: 'original' });
    p.full = 'part-000.bin ' + when;
    await p.quiet();
    await p.left();
    const row = p.posts.find(x => x.type === 'copy');
    eq(`ahead: the storage is full at a ${when}`, [row?.action, row?.reason], ['failed', 'space']);
    eq('...said once', p.toasts.slice(1), ['Not downloaded ahead — Download failed: out of storage space.']);
  }

  // a movie in pieces (three of 1 MB), the storage full after the first
  for (const when of ['write', 'close']) {
    const p = await page({ kind: 'cached', type: 'Movie' });
    p.full = 'p1 ' + when;
    const roll = await p.lc.roll(ID, { pos: 0 });
    for (let i = 0; i < 3; i++) await p.tick(); // (the init, then the parts)
    p.media.length = 0;
    for (let i = 0; i < 12; i++) {
      p.skew += 130000;
      await p.tick();
    }
    const dirs = await p.left();
    const at = dirs.folders[0];
    eq(`pieces: the storage is full at a ${when}: no part is asked for again`, p.media.length, 0);
    eq('...said once', p.toasts, ["This browser's storage is full: the rest of the movie streams."]);
    eq('...and reported', p.posts.filter(x => x.type === 'storage' && x.reason === 'full').length, 1);
    eq(
      '...the part that is here is kept',
      [(await p.index()).rolls[ID].parts, await p.file(at, 'p0')],
      [{ 0: MB }, MB]
    );
    eq('...and nothing of the one that is not', await p.file(at, 'p1'), undefined);
    const Loader = roll.loaders().fLoader;
    const got = await new Promise((onSuccess, onError) =>
      new Loader().load({ url: '', rangeStart: 9, rangeEnd: 99, frag: { sn: 'initSegment' } }, null, {
        onSuccess,
        onError
      })
    );
    eq('...it plays from the disk', [got.data.byteLength, p.media.length], [90, 0]);
    roll.close();
  }

  {
    const p = await page({ kind: 'cached', type: 'Movie' });
    p.full = 'init close';
    const roll = await p.lc.roll(ID, { pos: 0 });
    for (let i = 0; i < 12; i++) {
      p.skew += 130000;
      await p.tick();
    }
    eq('pieces: no room for the init: asked for once, and said', [p.media, p.toasts.length], [[0], 1]);
    roll.close();
  }

  {
    const p = await page({ kind: 'original' });
    unhandled = [];
    p.offline = true;
    await p.lc.downloadNow();
    await turns();
    eq('a telemetry row the network loses is no error of the page', unhandled, []);
  }
  {
    const p = await page({ kind: 'original' }),
      calls = [];
    const offs = ['a', 'b', 'c'].map(name =>
      p.lc.onChange(() => {
        calls.push(name);
        if (name === 'a') offs[0]();
      })
    );
    p.LC.emit();
    eq('onChange: each hears a change, also after one that stops as it hears it', calls.splice(0), ['a', 'b', 'c']);
    offs[1]();
    p.LC.emit();
    eq('...and none once it has stopped', calls, ['c']);
  }
  {
    // (a conversion can't resume: one taken for failed is deleted)
    const p = await page({ kind: 'cached' }),
      said = [];
    const hear = e => said.push(e.message);
    process.on('uncaughtException', hear);
    const off = p.lc.onChange(() => {
      throw new Error('drawing');
    });
    eq('a listener that throws: the download is saved all the same', (await p.lc.downloadNow()) ?? 'saved', 'saved');
    eq('...whole', (await p.index()).copies[ID]?.complete, true);
    off();
    // (the page throws it from a timer: one set after its last comes after that)
    await new Promise(done => setTimeout(done));
    process.off('uncaughtException', hear);
    eq("...and the error is the page's", [...new Set(said)], ['drawing']);
  }
  eq('no promise failed unheard', unhandled, []);
  reachedEnd = true;
  if (failures) {
    console.error(failures + ' FAILED');
    process.exit(1);
  }
  console.log('all tests of downloads that end early passed');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
