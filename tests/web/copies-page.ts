import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import toolchain from '../toolchain.ts';
import type { LocalCopy } from '../../web/src/copies/app.ts';
import type { CopyIndex } from '../../web/src/copies/index-file.ts';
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
export interface CopiesWindow {
  [ofThePage: string]: unknown;
  __wpLocalCopy?: LocalCopy;
  __WP_LC_TEST__?: Window['__WP_LC_TEST__'];
}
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
  for (const end = Date.now() + 5000; !(await fn()); await turns(2))
    if (Date.now() > end) throw new Error('never: ' + what);
}

const JELLYFIN = {
  original: { Id: 'm', SupportsDirectPlay: true, Size: 8, Container: 'mp4' },
  convert: { Id: 'm', TranscodingUrl: '/v/stream.mp4?a=1', Container: 'mkv' }
};
interface BookingAnswer {
  ok?: boolean;
  file?: string;
  ver?: string;
  source?: string;
  lease?: string;
  busy?: { user: string; name?: string };
  status?: number;
}
const SLOT: Record<'cached' | 'fetching' | 'direct', BookingAnswer> = {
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
  savedIndex?: object;
  savedFiles?: [folder: string, name: string, bytes: string][];
  partyCopies?: boolean;
  locks?: TabLocks;
  afterFirstLook?: (disk: Folder) => Promise<void>;
}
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

type Locked<T> = (lock: { name: string } | null) => T | Promise<T>;
export class TabLocks {
  private readonly held = new Map<string, Promise<unknown>>();
  async request<T>(name: string, how: { ifAvailable?: boolean } | Locked<T>, then?: Locked<T>): Promise<T> {
    const fn = then ?? (typeof how === 'function' ? how : undefined);
    if (!fn) throw new TypeError('nothing to do with the lock');
    if (typeof how === 'object' && how.ifAvailable && this.held.has(name)) return fn(null);
    while (this.held.has(name)) await this.held.get(name);
    const going = Promise.resolve(fn({ name })).finally(() => this.held.delete(name));
    this.held.set(
      name,
      going.catch(() => {})
    );
    return going;
  }
  query() {
    return Promise.resolve({ held: [...this.held.keys()].map(name => ({ name })), pending: [] });
  }
}

const readRow = recordOf((x): unknown => x),
  readAsk = shape({ op: text }, { lease: text });
interface Rec {
  itemId: string;
  [more: string]: unknown;
}
function byId(recs: Rec[]): Record<string, Rec> {
  const all = dict<Rec>();
  for (const r of recs) all[r.itemId] = r;
  return all;
}
export const indexOf = (copies: Rec[], rolls: Rec[] = []) => ({
  v: 1,
  copies: byId(copies),
  done: dict<number>(),
  rolls: byId(rolls)
});
export const readSaved = shape(
  { copies: recordOf(readRow), rolls: recordOf(readRow) },
  { v: number, done: recordOf(number) }
);
const json = (s: string | undefined): unknown => JSON.parse(s ?? '');

export async function page({
  kind = 'original',
  type = 'Episode',
  savedIndex,
  savedFiles = [],
  partyCopies = true,
  locks,
  afterFirstLook
}: PageOptions = {}) {
  const media: number[] = [],
    leases = new Set<string>(),
    toasts: string[] = [],
    posts: Record<string, unknown>[] = [],
    longTimers: [f: () => void, ms: number][] = [];
  const state: {
    hold: Step | null;
    holdAfter: Step | null;
    at: Step | null;
    bookingAnswer: BookingAnswer | null;
    full?: string;
    cut?: boolean;
    offline?: boolean;
    quietIndex?: boolean;
    asks?: () => void;
  } = { hold: null, holdAfter: null, at: null, bookingAnswer: kind === 'original' ? null : SLOT[kind] };
  const p = Object.assign(state, {
    media,
    leases,
    takes: 0,
    toasts,
    posts,
    clockAheadMs: 0,
    planStatus: 200,
    streamOnly: false,
    longTimers,
    kept: new Map([['wp_lc_partsize', String(MB)]]),
    serverIndex: {
      ok: true,
      ver: 'v1',
      init: 9,
      from: 0,
      frags: [[9, 3 * MB - 9, 0, 9]],
      end: 3 * MB,
      size: 3 * MB,
      done: true
    }
  });
  let letGo = (): void => {
    throw new Error('no step waits');
  };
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
        return {
          next: async () => {
            const kid = kids.next();
            if (top && kid.done) await looked();
            return kid;
          }
        };
      }
    };
  }
  let first = true;
  const looked = async () => {
    if (!first) return;
    first = false;
    await afterFirstLook?.(disk);
  };
  const disk = dir('', true);
  const put = async (d: Folder, name: string, x: string) => {
    (await d.getFileHandle(name, { create: true })).data = new Blob([x]);
  };
  for (const [d, name, x] of savedFiles) await put(await disk.getDirectoryHandle(d, { create: true }), name, x);
  if (savedIndex) await put(disk, 'index.json', JSON.stringify(savedIndex));

  const answer = (j: object, status = 200) => ({ ok: status < 300, status, json: () => Promise.resolve(j) });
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
      return answer({ MediaSources: [JELLYFIN[kind === 'original' ? kind : 'convert']] }, p.planStatus);
    }
    if (/copies\/slot/.test(url)) {
      const said = there(readAsk(json(o.body)));
      if (said.op === 'free') p.leases.delete(there(said.lease));
      if (said.op !== 'take') return answer({ ok: true });
      p.takes++;
      const { lease } = there(p.bookingAnswer);
      if (lease) p.leases.add(lease);
      await step('slot');
      const slot = there(p.bookingAnswer);
      return answer(slot, slot.status ?? (slot.busy ? 409 : 200));
    }
    if (/copies\/index/.test(url)) {
      p.asks?.();
      if (p.quietIndex)
        return new Promise<never>((_, gone) =>
          there(o.signal).addEventListener('abort', () => gone(new DOMException('aborted', 'AbortError')))
        );
      return answer(p.serverIndex);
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
      p.hold = p.hold ?? p.holdAfter;
      return body(to - from, there(o.signal), a || q.has('from') ? 206 : 200);
    }
    return answer({});
  }
  class Clock extends Date {
    static now() {
      return Date.now() + p.clockAheadMs;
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
      config: () => Promise.resolve({ partyCopies }),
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
      if (ms > 4000) return void p.longTimers.push([f, ms]);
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
      locks: locks && {
        request: locks.request.bind(locks),
        query: async () => {
          const said = await locks.query();
          await looked();
          return said;
        }
      },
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
  const otherTabSaves = async (change: (saved: Awaited<ReturnType<typeof readIndex>>) => void) => {
    const saved = await readIndex();
    change(saved);
    await put(disk, 'index.json', JSON.stringify(saved));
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
    quiet: () => {
      p.clockAheadMs += 60000;
      return tick();
    },
    play: () =>
      there(heard.get('playing'))({ target: { tagName: 'VIDEO', src: 'http://jf/stream', closest: () => null } }),
    file: async (d: string, name: string) => (await disk.folders.get(d)?.files.get(name)?.getFile())?.size,
    index: readIndex,
    otherTabSaves,
    folders: () => [...disk.folders.keys()],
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
