// Who asks for a movie's record first: the player's clock or the player opening it in pieces. The real local-copy.js,
// as built, on a stub page. Run: node tests/web/test-localcopy-first.ts
//
// What the room says is on (nowItem()) is a few names, no record: no Type, no MediaSources. The clock that looks at the
// player every 2 s kept it as the item's record, and when it came round before the player had opened the movie, that
// was refused as no movie ('notmovie') and streamed, for as long as the page was open (2026-12-23).
import vm from 'node:vm';
import { script, started, type CopiesWindow } from './copies-page.ts';
import { nothing } from './no-react.ts';

let failures = 0;
function eq(name: string, got: unknown, want: unknown) {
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

const MOVIE = 'f'.repeat(32);

// a disk that remembers names only
function dir(): object {
  const kids = new Map<string, object>();
  const get = (make: () => object) => (name: string, o?: { create?: boolean }) => {
    const kid = kids.get(name) ?? (o?.create ? make() : undefined);
    if (!kid) return Promise.reject(Object.assign(new Error(name), { name: 'NotFoundError' }));
    kids.set(name, kid);
    return Promise.resolve(kid);
  };
  const file = () => {
    let text = '';
    return {
      getFile: () => Promise.resolve({ size: text.length, text: () => Promise.resolve(text) }),
      createWritable: () =>
        Promise.resolve({
          write: (x: string) => Promise.resolve(void (text = x)),
          close: async () => {},
          abort: async () => {}
        })
    };
  };
  return {
    getDirectoryHandle: get(dir),
    getFileHandle: get(file),
    removeEntry: (name: string) => Promise.resolve(void kids.delete(name)),
    values: () => ({ next: () => Promise.resolve({ done: true }) })
  };
}

/** A page whose room is on MOVIE. clock(): 2 s and more go by for what looks at the player. */
async function page() {
  const p: { asked: number; skew: number; hold: Promise<void> | null } = { asked: 0, skew: 0, hold: null };
  let drive = (): void => {
    throw new Error('nothing looks at the player');
  };
  const intervals = new Set<NodeJS.Timeout>();
  const disk = dir();
  const answer = (j: object) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(j) });
  class Clock extends Date {
    static now() {
      return Date.now() + p.skew;
    }
  }
  const win: CopiesWindow = {
    __WATCHPARTY_BASE: '',
    __wpUiBase: nothing,
    __wpNotice: { show() {} },
    addEventListener() {},
    __wpHost: {
      config: () => Promise.resolve({ partyCopies: true }),
      roomSetting: () => false,
      streamOnly: () => false,
      user: () => 'carol',
      token: () => 'tok',
      userId: () => 'u',
      deviceId: () => 'd',
      jellyfinUrl: (at: string) => 'http://jf/' + at,
      link: () => null,
      stream: () => ({ pipeBps: () => null, contentBps: () => null }),
      nowItem: () => ({ Id: MOVIE, Name: 'The Movie' }),
      item: async (id: string) => {
        p.asked++;
        if (p.hold) await p.hold;
        return { Id: id, Type: 'Movie', Name: 'The Movie', RunTimeTicks: 1e11, MediaSources: [{ Id: 'm1' }] };
      }
    }
  };
  const context = vm.createContext({
    window: win,
    console,
    Date: Clock,
    setTimeout: (f: () => void, ms: number) => (ms > 4000 ? 0 : setTimeout(f, 1)),
    clearTimeout,
    setInterval: (f: () => void, ms: number) => {
      if (ms === 500) drive = f;
      const t = setInterval(() => {}, 1e6);
      intervals.add(t);
      return t;
    },
    clearInterval: (t: NodeJS.Timeout) => {
      clearInterval(t);
      intervals.delete(t);
    },
    performance,
    document: {
      readyState: 'complete',
      addEventListener() {},
      createElement: () => ({ canPlayType: () => '' }),
      querySelectorAll: () => []
    },
    navigator: { storage: { getDirectory: () => Promise.resolve(disk) } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { href: 'http://x/' },
    fetch: (url: string) => {
      if (/PlaybackInfo/.test(url))
        return answer({ MediaSources: [{ Id: 'm1', TranscodingUrl: '/v/stream.mp4?a=1' }] });
      if (/copies\/slot/.test(url)) return answer({ ok: true, file: 'ticket', ver: 'v1', source: 'cache' });
      if (/copies\/index/.test(url))
        return answer({ ok: true, ver: 'v1', init: 9, from: 0, frags: [[9, 9, 0, 9]], end: 18, size: 18, done: true });
      return answer({});
    },
    URL,
    Blob,
    AbortController
  });
  script.runInContext(context);
  const turns = async () => {
    for (let i = 0; i < 50; i++) await new Promise(r => setImmediate(r));
  };
  await turns();
  const { lc } = started(win);
  return Object.assign(p, {
    lc,
    clock: async () => {
      p.skew += 5000;
      drive();
      await turns();
    },
    // -> what the room's player gets
    open: async () => ((await lc.roll(MOVIE, { pos: 0 })) ? 'in pieces' : lc.rollWhy()),
    turns,
    close: () => intervals.forEach(t => clearInterval(t))
  });
}

{
  const p = await page();
  eq('the player opens the movie first: in pieces', await p.open(), 'in pieces');
  await p.clock();
  eq('...and again after the clock', await p.open(), 'in pieces');
  p.close();
}
{
  const p = await page();
  await p.clock();
  eq('the clock first: in pieces all the same', await p.open(), 'in pieces');
  eq("...from Jellyfin's record, asked for once", p.asked, 1);
  p.close();
}
{
  const p = await page();
  let come = () => {};
  p.hold = new Promise<void>(r => (come = r));
  const opening = p.open();
  await p.turns();
  eq("the clock while Jellyfin's record is on its way: (asked)", p.asked, 1);
  await p.clock();
  come();
  eq('...in pieces', await opening, 'in pieces');
  p.close();
}
{
  const p = await page();
  await p.clock();
  const it = await p.lc.getItem(MOVIE);
  eq('the room asks for an item that is on: the whole record', [it.Type, it.RunTimeTicks], ['Movie', 1e11]);
  p.close();
}
reachedEnd = true;
if (failures) {
  console.error(failures + ' FAILED');
  process.exit(1);
}
console.log('all tests of who asks first passed');
