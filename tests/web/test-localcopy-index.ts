// index.json, where one record can't be read: people's downloads are in it, so no save may write over it, and no
// folder goes. The real local-copy.js, as built, on a stub page. Run: node tests/web/test-localcopy-index.ts
'use strict';
const fs = require('fs'),
  path = require('path'),
  vm = require('vm');
const { WEB_DIST } = require('../toolchain.ts');
const { nothing } = require('./no-react.ts');
let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
// async: an await that never settles would end the run early and quietly; that is a failure too
let reachedEnd = false;
process.on('exit', () => {
  if (reachedEnd) return;
  console.error(`ended before the last test (${failures} failure(s) so far)`);
  process.exitCode = 1;
});

const script = new vm.Script(fs.readFileSync(path.join(WEB_DIST, 'local-copy.js'), 'utf8'), {
  filename: 'local-copy.js'
});
const id = c => c.repeat(32);
const copy = c => ({
  itemId: id(c),
  msId: 'm',
  name: 'Show A ' + c,
  kind: 'original',
  container: 'mp4',
  bytes: 4,
  parts: [4],
  complete: true,
  dir: `Show A ${c} [${c.repeat(8)}]`,
  added: 1,
  type: 'Episode'
});
const index = (...copies) =>
  JSON.stringify({ v: 1, copies: Object.fromEntries(copies.map(c => [c.itemId, c])), done: {}, rolls: {} });
const GOOD = [copy('a'), copy('b'), copy('c')];
const ODD = index(...GOOD, { ...copy('d'), bytes: null });

/** A page on a disk that has this index.json (undefined: none). */
async function page(text) {
  const p = { text, removed: [] };
  const missing = name => Promise.reject(Object.assign(new Error(name), { name: 'NotFoundError' }));
  const file = name => ({
    getFile: async () => ({ size: 4, text: async () => p.text }),
    createWritable: async () => {
      let said = '';
      return {
        write: async x => void (said = String(x)),
        close: async () => void (name === 'index.json' && (p.text = said)),
        abort: async () => {}
      };
    }
  });
  const root = {
    getDirectoryHandle: async () => root,
    getFileHandle: (name, o) =>
      name === 'index.json' && p.text === undefined && !o?.create ? missing(name) : Promise.resolve(file(name)),
    removeEntry: async name => void p.removed.push(name),
    values: async function* () {
      for (const c of [...GOOD, copy('d')]) yield { kind: 'directory', name: c.dir };
    }
  };
  const bytes = () => ({ done: false, value: new Uint8Array(4) });
  const win = {
    __WATCHPARTY_BASE: '',
    __wpUiBase: nothing,
    addEventListener() {},
    __wpHost: {
      config: async () => ({ partyCopies: true }),
      roomSetting: () => false,
      streamOnly: () => false,
      user: () => 'carol',
      token: () => 'tok',
      userId: () => 'u',
      deviceId: () => 'd',
      jellyfinUrl: at => 'http://jf' + at,
      link: () => null,
      nowItem: () => null,
      item: async i => ({ Id: i, Type: 'Episode', Name: 'New', MediaSources: [{ Id: 'm' }] })
    }
  };
  const answer = j => Promise.resolve({ ok: true, status: 200, json: async () => j });
  const context = vm.createContext({
    window: win,
    console,
    setTimeout: (f, ms) => (ms > 4000 ? 0 : setTimeout(f, 1)),
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    performance,
    document: {
      readyState: 'complete',
      addEventListener() {},
      createElement: () => ({ canPlayType: () => '' }),
      querySelectorAll: () => []
    },
    navigator: { storage: { getDirectory: async () => root } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { href: 'http://x/' },
    fetch: url => {
      if (/PlaybackInfo/.test(url))
        return answer({ MediaSources: [{ Id: 'm', SupportsDirectPlay: true, Size: 4, Container: 'mp4' }] });
      if (/Download/.test(url)) {
        const left = [bytes()];
        const read = async () => left.shift() ?? { done: true };
        return Promise.resolve({
          ok: true,
          status: 200,
          body: { getReader: () => ({ read, cancel: async () => {} }) }
        });
      }
      return answer({});
    },
    URL,
    Blob,
    AbortController
  });
  script.runInContext(context);
  p.settled = async () => {
    for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 2));
  };
  await p.settled();
  p.copies = win.__wpLocalCopy;
  p.T = win.__WP_LC_TEST__;
  p.st = p.T.st;
  p.saved = () => Object.keys(JSON.parse(p.text).copies).map(k => k[0]);
  p.downloadNew = async () => {
    p.copies.setRoomList([{ Id: id('e'), Type: 'Episode', Name: 'New' }]);
    const how = await p.copies.downloadNow();
    await p.settled();
    return how;
  };
  return p;
}

(async () => {
  {
    const p = await page(index(...GOOD));
    p.text = ODD; // (another tab's save since)
    p.T.markWatched(id('a'), true);
    await p.settled();
    eq("a save where another tab's record can't be read: the file stays as it is", p.text, ODD);
  }
  {
    const p = await page(ODD);
    eq('a start on it: no copies here, and why', [p.st.idx, p.st.idxErr], [null, 'badrecord']);
    eq('...no folder goes', p.removed, []);
    await p.downloadNew();
    eq('...nor does a download by hand write over it', p.text, ODD);
    eq('...or remove a folder', p.removed, []);
  }
  // a field that decides whether a copy goes, of a type no version wrote: a copy that lost it would be cleaned up
  const { complete, ...begun } = copy('d'),
    conversion = { ...begun, kind: 'convert', ver: 'v1' };
  for (const [what, d] of [
    ['complete: 1', { ...conversion, ver: null, complete: 1 }],
    ['ver: 5', { ...conversion, ver: 5 }],
    ['kind: {}', { ...begun, kind: {} }]
  ]) {
    const text = index(...GOOD, d),
      p = await page(text);
    eq(`a copy with ${what}: no copies here, and why`, [p.st.idx, p.st.idxErr], [null, 'badrecord']);
    eq('...it stays, and its folder', [p.text === text, p.removed], [true, []]);
  }
  // ...null, or not there at all: what has neither is a leftover, as it always was
  for (const [what, d] of [
    ['complete and ver null', { ...conversion, ver: null, complete: null }],
    ['neither', { ...begun, kind: 'convert' }]
  ]) {
    const p = await page(index(...GOOD, d));
    eq(`a conversion with ${what}: cleaned up`, [p.saved(), p.removed], [['a', 'b', 'c'], [d.dir]]);
  }
  // as it always was: no index yet, or one that isn't JSON
  {
    const p = await page(index(...GOOD));
    p.text = '{"v":1,"cop';
    p.T.markWatched(id('a'), true);
    await p.settled();
    eq("a file cut off half-way: this tab's index is written", p.saved(), ['a', 'b', 'c']);
  }
  {
    const p = await page(undefined);
    p.removed.length = 0;
    await p.downloadNew();
    eq('no index yet: a download makes one', p.saved(), ['e']);
  }
  reachedEnd = true;
  if (failures) {
    console.error(failures + ' FAILED');
    process.exit(1);
  }
  console.log('all tests of an index that cannot be read passed');
})();
