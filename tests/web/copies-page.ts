// A page for the built local-copy.js to run on in Node: a disk, a server and a Jellyfin whose answers can be held back,
// and a clock and timers the test moves. React is there and draws nothing.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import toolchain from '../toolchain.ts';
import type { LocalCopy } from '../../web/src/copies/app.ts';
import type { brings, callOn } from '../../web/src/copies/feed.ts';
import type { CopyIndex } from '../../web/src/copies/index-file.ts';
import type { standAside } from '../../web/src/copies/pieces/end.ts';
import type { open as openPieces } from '../../web/src/copies/pieces/open.ts';
import type { pieces } from '../../web/src/copies/pieces/state.ts';
import type { getPlan } from '../../web/src/copies/plans.ts';
import type { storageReport } from '../../web/src/copies/report.ts';
import type { quality } from '../../web/src/copies/settings.ts';
import type { rollDir } from '../../web/src/copies/store.ts';
import type { Engine } from '../../web/src/copies/window/engine.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { number, recordOf, shape, text } from '../../web/src/shared/shape.ts';
import { there } from './typed.ts';
import { nothing } from './no-react.ts';

export const MB = 1048576,
  ID = 'e'.repeat(32),
  DIR = 'New [eeeeeeee]';
export const script = new vm.Script(fs.readFileSync(path.join(toolchain.WEB_DIST, 'local-copy.js'), 'utf8'), {
  filename: 'local-copy.js'
});
/** A window, with what local-copy.js puts there: the last is for the tests (local-copy.ts). */
export interface CopiesWindow {
  [ofThePage: string]: unknown;
  __wpLocalCopy?: LocalCopy;
  __WP_LC_TEST__?: Engine & {
    brings: typeof brings;
    callOn: typeof callOn;
    getPlan: typeof getPlan;
    openPieces: typeof openPieces;
    pieces: typeof pieces;
    quality: typeof quality;
    rollDir: typeof rollDir;
    standAside: typeof standAside;
    storageReport: typeof storageReport;
  };
}
/** Those two, once it ran; idx(): the index as the page has it. */
export function started(win: CopiesWindow) {
  const { __wpLocalCopy: lc, __WP_LC_TEST__: T } = win;
  if (!lc || !T) throw new Error('local-copy.js did not start');
  const idx = (): CopyIndex => {
    if (!T.st.idx) throw new Error('the page has no index');
    return T.st.idx;
  };
  return { lc, T, st: T.st, idx };
}

export const turns = async (n = 40) => {
  for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r));
};
export async function until(what: string, fn: () => unknown) {
  for (const end = Date.now() + 5000; !fn(); await turns(2)) if (Date.now() > end) throw new Error('never: ' + what);
}

const JELLYFIN = {
  original: { Id: 'm', SupportsDirectPlay: true, Size: 8, Container: 'mp4' },
  convert: { Id: 'm', TranscodingUrl: '/v/stream.mp4?a=1', Container: 'mkv' }
};
interface Slot {
  ok?: boolean;
  file?: string;
  ver?: string;
  source?: string;
  lease?: string;
  busy?: { user: string; name?: string };
  status?: number;
}
// what the server says to a booking: its own copy of the conversion, all there or being fetched, or none of its own
const SLOT: Record<'cached' | 'fetching' | 'direct', Slot> = {
  cached: { ok: true, file: 'ticket', ver: 'v1', source: 'cache' },
  fetching: { ok: true, lease: 'L', file: 'ticket', ver: 'v1', source: 'jellyfin' },
  direct: { ok: true, lease: 'L' }
};
export const KINDS = ['original', 'cached', 'fetching', 'direct'] as const;
export type Kind = (typeof KINDS)[number];

type Step = 'root' | 'item' | 'plan' | 'free' | 'slot' | 'dir' | 'save' | 'retry';
export interface PageOptions {
  kind?: Kind;
  type?: 'Episode' | 'Movie';
  index?: object;
  files?: [folder: string, name: string, bytes: string][];
  on?: boolean;
}
/** What the page asks a file or folder with, and fetch(). */
interface Make {
  create?: boolean;
}
interface Request {
  body?: string;
  headers?: { Range?: string };
  signal?: AbortSignal;
}
interface DiskFile {
  kind: 'file';
  name: string;
  data: Blob;
  getFile(): Promise<Blob>;
  createWritable(): Promise<object>;
}
interface Folder {
  kind: 'directory';
  name: string;
  files: Map<string, DiskFile>;
  folders: Map<string, Folder>;
  getFileHandle(name: string, o?: Make): Promise<DiskFile>;
  getDirectoryHandle(name: string, o?: Make): Promise<Folder>;
  removeEntry(name: string): Promise<void>;
  values(): { next(): Promise<IteratorResult<DiskFile | Folder>> };
}

const readRow = recordOf((x): unknown => x),
  readAsk = shape({ op: text }, { lease: text });
/** A record of index.json, as any version of the page may have written it. */
interface Rec {
  itemId: string;
  [more: string]: unknown;
}
function byId(recs: Rec[]): Record<string, Rec> {
  const all = dict<Rec>();
  for (const r of recs) all[r.itemId] = r;
  return all;
}
/** An index.json with these in it. */
export const indexOf = (copies: Rec[], rolls: Rec[] = []) => ({
  v: 1,
  copies: byId(copies),
  done: dict<number>(),
  rolls: byId(rolls)
});
/** index.json as it is, not as the page reads it. */
export const readSaved = shape(
  { copies: recordOf(readRow), rolls: recordOf(readRow) },
  { v: number, done: recordOf(number) }
);
const json = (s: string | undefined): unknown => JSON.parse(s ?? '');

/**
 * kind: 'original', or one of SLOT. index, files: what is on the disk: index.json, and [folder, name, bytes].
 * What it gives can be set at any time: slot (what a booking is told; `status` when that is no 200 or 409), ix (what the
 * server has of the conversion), planned (the HTTP status of Jellyfin's plan), streamOnly, kept (localStorage), skew (ms the
 * clock is ahead). later: the timers of over 4 s, [function, ms]: the test runs them.
 */
export async function page({ kind = 'original', type = 'Episode', index, files = [], on = true }: PageOptions = {}) {
  const media: number[] = [],
    leases = new Set<string>(),
    toasts: string[] = [],
    posts: Record<string, unknown>[] = [],
    later: [f: () => void, ms: number][] = [];
  const state: {
    hold: Step | null;
    holdAfter: Step | null;
    at: Step | null;
    slot: Slot | null;
    full?: string;
    cut?: boolean;
    offline?: boolean;
    asks?: () => void;
  } = { hold: null, holdAfter: null, at: null, slot: kind === 'original' ? null : SLOT[kind] };
  const p = Object.assign(state, {
    media,
    leases,
    takes: 0,
    toasts,
    posts,
    skew: 0,
    planned: 200,
    streamOnly: false,
    later,
    kept: new Map([['wp_lc_partsize', String(MB)]]),
    ix: { ok: true, ver: 'v1', init: 9, from: 0, frags: [[9, 3 * MB - 9, 0, 9]], end: 3 * MB, size: 3 * MB, done: true }
  });
  let letGo = (): void => {
    throw new Error('no step waits');
  };
  // a step named in p.hold waits there until p.go()
  const step = async (name: Step) => {
    if (p.hold !== name) return;
    p.at = name;
    await new Promise<void>(r => (letGo = r));
  };
  const missing = (name: string) => Object.assign(new Error(name), { name: 'NotFoundError' });
  const full = () => new DOMException('no room', 'QuotaExceededError');
  const file = (name: string): DiskFile => ({
    kind: 'file',
    name,
    data: new Blob([]),
    getFile() {
      return Promise.resolve(this.data);
    },
    createWritable() {
      const said: BlobPart[] = [];
      return Promise.resolve({
        write: (x: BlobPart) => {
          if (p.full === name + ' write') return Promise.reject(full());
          said.push(x);
          return Promise.resolve();
        },
        close: async () => {
          if (name === 'index.json') await step('save');
          if (p.full === name + ' close') throw full();
          this.data = new Blob(said);
        },
        abort: async () => {}
      });
    }
  });
  function dir(name: string, top: boolean): Folder {
    const files = new Map<string, DiskFile>(),
      folders = new Map<string, Folder>();
    const get =
      <T>(kids: Map<string, T>, make: (name: string) => T) =>
      (name: string, o?: Make): Promise<T> => {
        const kid = kids.get(name) ?? (o?.create ? make(name) : undefined);
        if (!kid) return Promise.reject(missing(name));
        kids.set(name, kid);
        return Promise.resolve(kid);
      };
    const folder = get(folders, name => dir(name, false));
    return {
      kind: 'directory',
      name,
      files,
      folders,
      getFileHandle: get(files, file),
      getDirectoryHandle: async (name, o) => {
        const d = await folder(name, o);
        if (top && o?.create) await step('dir');
        return d;
      },
      removeEntry: name =>
        files.delete(name) || folders.delete(name) ? Promise.resolve() : Promise.reject(missing(name)),
      values: () => {
        const kids = [...folders.values(), ...files.values()].values();
        return { next: () => Promise.resolve(kids.next()) };
      }
    };
  }
  const disk = dir('', true);
  const put = async (d: Folder, name: string, x: string) => {
    (await d.getFileHandle(name, { create: true })).data = new Blob([x]);
  };
  for (const [d, name, x] of files) await put(await disk.getDirectoryHandle(d, { create: true }), name, x);
  if (index) await put(disk, 'index.json', JSON.stringify(index));

  const answer = (j: object, status = 200) => ({ ok: status < 300, status, json: () => Promise.resolve(j) });
  // bytes a to b (exclusive) of the file, as a response that ends when it's told to
  const body = (n: number, signal: AbortSignal, status: number) => {
    let left = n;
    const read = () => {
      if (signal.aborted) return Promise.reject(new DOMException('aborted', 'AbortError'));
      if (p.cut && left < n) return Promise.reject(new TypeError('network error'));
      const now = Math.min(left, p.cut ? n / 2 : n);
      left -= now;
      return Promise.resolve(now ? { done: false, value: new Uint8Array(now) } : { done: true });
    };
    return { ok: true, status, body: { getReader: () => ({ read, cancel: async () => {} }) } };
  };
  async function fetched(url: string, o: Request = {}) {
    if (/PlaybackInfo/.test(url)) {
      await step('plan');
      return answer({ MediaSources: [JELLYFIN[kind === 'original' ? kind : 'convert']] }, p.planned);
    }
    if (/copies\/slot/.test(url)) {
      const said = there(readAsk(json(o.body)));
      if (said.op === 'free') p.leases.delete(there(said.lease));
      if (said.op !== 'take') return answer({ ok: true });
      p.takes++;
      const { lease } = there(p.slot);
      if (lease) p.leases.add(lease); // (booked before its answer is on its way)
      await step('slot');
      const slot = there(p.slot);
      return answer(slot, slot.status ?? (slot.busy ? 409 : 200));
    }
    if (/copies\/index/.test(url)) {
      p.asks?.();
      return answer(p.ix);
    }
    if (/telemetry/.test(url)) {
      if (p.offline) throw new TypeError('Failed to fetch');
      p.posts.push(there(readRow(json(o.body))));
      return answer({});
    }
    if (/Download|copies\/file|stream\.mp4/.test(url)) {
      const [, a, b] = /bytes=(\d+)-(\d*)/.exec(o.headers?.Range ?? '') ?? [],
        q = new URL(url, 'http://x').searchParams;
      const from = +(a ?? q.get('from') ?? 0),
        to = b ? +b + 1 : +(q.get('to') ?? 8);
      p.media.push(from);
      p.hold = p.hold ?? p.holdAfter; // (a step that comes twice: this time)
      return body(to - from, there(o.signal), a || q.has('from') ? 206 : 200);
    }
    return answer({});
  }
  class Clock extends Date {
    static now() {
      return Date.now() + p.skew;
    }
  }
  const heard = new Map<string, (e: object) => void>(),
    intervals = new Map<number, () => void>();
  let lastInterval = 0;
  const win: CopiesWindow = {
    __WATCHPARTY_BASE: '',
    __wpUiBase: nothing,
    __wpNotice: { show: (t: string) => p.toasts.push(t) },
    addEventListener() {},
    removeEventListener() {},
    __wpHost: {
      config: () => Promise.resolve({ partyCopies: on }),
      roomSetting: () => false,
      streamOnly: () => p.streamOnly,
      user: () => 'carol',
      token: () => 'tok',
      userId: () => 'u',
      deviceId: () => 'd',
      jellyfinUrl: (at: string) => 'http://jf/' + at,
      link: () => null,
      linkSample() {},
      stream: () => ({ pipeBps: () => null, contentBps: () => null }),
      nowItem: () => null,
      item: async (Id: string) => {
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
    onloadedmetadata() {
      throw new Error('nobody listens');
    },
    set src(_: string) {
      setImmediate(() => this.onloadedmetadata());
    }
  });
  const context = vm.createContext({
    window: win,
    console,
    Date: Clock,
    setTimeout: (f: () => void, ms: number) => {
      if (ms > 4000) return void p.later.push([f, ms]);
      if (ms === 3000 && p.hold === 'retry') return void step('retry').then(f);
      return setTimeout(f, 1);
    },
    clearTimeout,
    setInterval: (f: () => void) => {
      intervals.set(++lastInterval, f);
      return lastInterval;
    },
    clearInterval: (n: number) => intervals.delete(n),
    performance,
    document: {
      readyState: 'complete',
      addEventListener: (what: string, f: (e: object) => void) => heard.set(what, f),
      removeEventListener() {},
      createElement: (tag: string) => (tag === 'video' ? video() : null),
      querySelectorAll: () => []
    },
    navigator: {
      storage: {
        getDirectory: async () => {
          await step('root');
          return { getDirectoryHandle: () => Promise.resolve(disk) };
        },
        estimate: async () => {
          await step('free');
          return { quota: 1e12, usage: 0 };
        },
        persist: () => new Promise(() => {}) // (Firefox asks the viewer, who may never answer)
      }
    },
    localStorage: {
      getItem: (k: string) => p.kept.get(k) ?? null,
      setItem: (k: string, v: unknown) => void p.kept.set(k, String(v)),
      removeItem: (k: string) => void p.kept.delete(k)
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
  const { lc, T, st, idx } = started(win);
  lc.setRoomList([{ Id: ID, Type: type, Name: 'New' }]);
  const tick = async () => {
    for (const f of intervals.values()) f();
    await turns();
  };
  const readIndex = async () => there(readSaved(json(await there(disk.files.get('index.json')).data.text())));
  return Object.assign(p, {
    lc,
    T,
    st,
    idx,
    go: () => {
      p.hold = null;
      letGo();
    },
    reached: (name: Step) => until(name, () => p.at === name),
    tick,
    /** The page is quiet for long enough: what is listed downloads ahead. */
    quiet: () => {
      p.skew += 60000;
      return tick();
    },
    /** A stream begins: downloading ahead stands aside. */
    play: () =>
      there(heard.get('playing'))({ target: { tagName: 'VIDEO', src: 'http://jf/stream', closest: () => null } }),
    file: async (d: string, name: string) => (await disk.folders.get(d)?.files.get(name)?.getFile())?.size,
    index: readIndex,
    /** What an ended download leaves: requests for its bytes, records (here and on the disk), folders, slots booked. */
    left: async () => {
      await until('its end', () => !st.job);
      await turns();
      const saved = disk.files.has('index.json') ? Object.keys((await readIndex()).copies) : [];
      return {
        asked: p.media.length,
        records: [...new Set([...Object.keys(idx().copies), ...saved])].length,
        folders: [...disk.folders.keys(), ...disk.files.keys()].filter(k => k !== 'index.json'),
        slots: [...p.leases]
      };
    }
  });
}
