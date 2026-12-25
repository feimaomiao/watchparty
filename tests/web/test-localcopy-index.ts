// index.json, where one record can't be read: people's downloads are in it, so no save may write over it, and no
// folder goes. The real local-copy.js, as built, on a stub page. Run: node tests/web/test-localcopy-index.ts
import vm from 'node:vm';
import { dict } from '../../web/src/shared/dict.ts';
import { parseJson } from '../../web/src/shared/json.ts';
import { indexOf, readSaved, script, started, type CopiesWindow } from './copies-page.ts';
import { there } from './typed.ts';
import { nothing } from './no-react.ts';
let failures = 0;
function eq(name: string, got: unknown, want: unknown) {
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

const id = (c: string) => c.repeat(32);
const copy = (c: string) => ({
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
const index = (...copies: Parameters<typeof indexOf>[0]) => JSON.stringify(indexOf(copies));
const GOOD = [copy('a'), copy('b'), copy('c')];
const ODD = index(...GOOD, { ...copy('d'), bytes: null });

/** A page on a disk that has this index.json (undefined: none). */
async function page(text: string | undefined) {
  const p: { text: string | undefined; removed: string[] } = { text, removed: [] };
  const missing = (name: string) => Promise.reject(Object.assign(new Error(name), { name: 'NotFoundError' }));
  const file = (name: string) => ({
    getFile: () => Promise.resolve({ size: 4, text: () => Promise.resolve(p.text) }),
    createWritable: () => {
      let said = '';
      return Promise.resolve({
        write: (x: unknown) => Promise.resolve(void (said = String(x))),
        close: () => Promise.resolve(void (name === 'index.json' && (p.text = said))),
        abort: async () => {}
      });
    }
  });
  const root = {
    getDirectoryHandle: (): Promise<object> => Promise.resolve(root),
    getFileHandle: (name: string, o?: { create?: boolean }) =>
      name === 'index.json' && p.text === undefined && !o?.create ? missing(name) : Promise.resolve(file(name)),
    removeEntry: (name: string) => Promise.resolve(void p.removed.push(name)),
    values: () => {
      const kids = [...GOOD, copy('d')].map(c => ({ kind: 'directory', name: c.dir })).values();
      return { next: () => Promise.resolve(kids.next()) };
    }
  };
  const bytes = () => ({ done: false, value: new Uint8Array(4) });
  const win: CopiesWindow = {
    __WATCHPARTY_BASE: '',
    __wpUiBase: nothing,
    addEventListener() {},
    __wpHost: {
      config: () => Promise.resolve({ partyCopies: true }),
      roomSetting: () => false,
      streamOnly: () => false,
      user: () => 'carol',
      token: () => 'tok',
      userId: () => 'u',
      deviceId: () => 'd',
      jellyfinUrl: (at: string) => 'http://jf' + at,
      link: () => null,
      nowItem: () => null,
      item: (Id: string) => Promise.resolve({ Id, Type: 'Episode', Name: 'New', MediaSources: [{ Id: 'm' }] })
    }
  };
  const answer = (j: object) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(j) });
  const context = vm.createContext({
    window: win,
    console,
    setTimeout: (f: () => void, ms: number) => (ms > 4000 ? 0 : setTimeout(f, 1)),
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
    navigator: { storage: { getDirectory: () => Promise.resolve(root) } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { href: 'http://x/' },
    fetch: (url: string) => {
      if (/PlaybackInfo/.test(url))
        return answer({ MediaSources: [{ Id: 'm', SupportsDirectPlay: true, Size: 4, Container: 'mp4' }] });
      if (/Download/.test(url)) {
        const left = [bytes()];
        const read = () => Promise.resolve(left.shift() ?? { done: true });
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
  const settled = async () => {
    for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 2));
  };
  await settled();
  const { lc, T, st } = started(win);
  return Object.assign(p, {
    T,
    st,
    settled,
    saved: () => Object.keys(there(readSaved(parseJson(p.text))).copies).map(k => k[0]),
    downloadNew: async () => {
      lc.setRoomList([{ Id: id('e'), Type: 'Episode', Name: 'New' }]);
      await lc.downloadNow();
      await settled();
    }
  });
}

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
const begun = { ...copy('d'), complete: undefined }, // (JSON leaves it out)
  conversion = { ...begun, kind: 'convert', ver: 'v1' };
for (const [what, d] of [
  ['complete: 1', { ...conversion, ver: null, complete: 1 }],
  ['ver: 5', { ...conversion, ver: 5 }],
  ['kind: {}', { ...begun, kind: dict() }]
] as const) {
  const text = index(...GOOD, d),
    p = await page(text);
  eq(`a copy with ${what}: no copies here, and why`, [p.st.idx, p.st.idxErr], [null, 'badrecord']);
  eq('...it stays, and its folder', [p.text === text, p.removed], [true, []]);
}
// ...null, or not there at all: what has neither is a leftover, as it always was
for (const [what, d] of [
  ['complete and ver null', { ...conversion, ver: null, complete: null }],
  ['neither', { ...begun, kind: 'convert' }]
] as const) {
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
