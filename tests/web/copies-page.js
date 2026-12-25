// A page for the built local-copy.js to run on in Node: a disk, a server and a Jellyfin whose answers can be held back,
// and a clock and timers the test moves. React is there and draws nothing.
'use strict';
const fs = require('fs'),
  path = require('path'),
  vm = require('vm');
const { WEB_DIST } = require('../toolchain.ts');
const { nothing } = require('./no-react.ts');

const MB = 1048576,
  ID = 'e'.repeat(32),
  DIR = 'New [eeeeeeee]';
const script = new vm.Script(fs.readFileSync(path.join(WEB_DIST, 'local-copy.js'), 'utf8'), {
  filename: 'local-copy.js'
});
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

/**
 * kind: 'original', or one of SLOT. index, files: what is on the disk: index.json, and [folder, name, bytes].
 * What it gives can be set at any time: slot (what a booking is told; `status` when that is no 200 or 409), ix (what the
 * server has of the conversion), planned (the HTTP status of Jellyfin's plan), streamOnly, kept (localStorage), skew (ms the
 * clock is ahead). later: the timers of over 4 s, [function, ms]: the test runs them.
 */
async function page({ kind = 'original', type = 'Episode', index, files = [], on = true } = {}) {
  const p = { hold: null, holdAfter: null, at: null, media: [], leases: new Set(), takes: 0, toasts: [], posts: [] };
  Object.assign(p, { skew: 0, slot: SLOT[kind], planned: 200, streamOnly: false, later: [] });
  p.kept = new Map([['wp_lc_partsize', String(MB)]]);
  p.ix = {
    ok: true,
    ver: 'v1',
    init: 9,
    from: 0,
    frags: [[9, 3 * MB - 9, 0, 9]],
    end: 3 * MB,
    size: 3 * MB,
    done: true
  };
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
      return answer({ MediaSources: [JELLYFIN[kind === 'original' ? kind : 'convert']] }, p.planned);
    }
    if (/copies\/slot/.test(url)) {
      const said = JSON.parse(o.body);
      if (said.op === 'free') p.leases.delete(said.lease);
      if (said.op !== 'take') return answer({ ok: true });
      p.takes++;
      if (p.slot.lease) p.leases.add(p.slot.lease); // (booked before its answer is on its way)
      await step('slot');
      return answer(p.slot, p.slot.status ?? (p.slot.busy ? 409 : 200));
    }
    if (/copies\/index/.test(url)) {
      p.asks?.();
      return answer(p.ix);
    }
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
    __wpUiBase: nothing,
    __wpNotice: { show: t => p.toasts.push(t) },
    addEventListener() {},
    removeEventListener() {},
    __wpHost: {
      config: async () => ({ partyCopies: on }),
      roomSetting: () => false,
      streamOnly: () => p.streamOnly,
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
      if (ms > 4000) return void p.later.push([f, ms]);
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
      querySelectorAll: () => []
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
        persist: () => new Promise(() => {}) // (Firefox asks the viewer, who may never answer)
      }
    },
    localStorage: {
      getItem: k => p.kept.get(k) ?? null,
      setItem: (k, v) => void p.kept.set(k, String(v)),
      removeItem: k => void p.kept.delete(k)
    },
    location: { href: 'http://x/' },
    fetch: fetched,
    URL: Object.assign(class extends URL {}, { createObjectURL: () => 'blob:copy', revokeObjectURL() {} }),
    Blob,
    AbortController
  });
  script.runInContext(context);
  await turns();
  p.media.length = 0;
  p.lc = win.__wpLocalCopy;
  p.T = win.__WP_LC_TEST__;
  p.st = p.T.st;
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

module.exports = { DIR, ID, MB, SLOT, page, turns, until };
