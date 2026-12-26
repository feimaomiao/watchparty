import { dict } from '../shared/dict.ts';
import { codeOf, thrown } from '../shared/errors.ts';
import type { Item } from '../shared/jellyfin.ts';
import { outOfSpace } from './cuts.ts';
import { markedAt, mergeIndex, noCopies, readIndexFile } from './index-file.ts';
import type { CopyIndex, CopyRecord, Merged } from './index-file.ts';
import { emit } from './page.ts';
import { liveRecord } from './pieces/state.ts';
import { dirName, dirNameWith, mimeOf, recPart, recState } from './record.ts';
import { canEstimate, storeKind } from './settings.ts';
import type { StoreKind } from './settings.ts';
import { err, resolved, st } from './state.ts';

type Folder = FileSystemDirectoryHandle;
/** One the viewer picked: Chrome asks for access to it again after a restart. */
interface PickedFolder extends Folder {
  queryPermission(how: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(how: { mode: 'readwrite' }): Promise<PermissionState>;
}
const isPicked = (x: unknown): x is PickedFolder =>
  typeof x === 'object' && x !== null && 'queryPermission' in x && 'requestPermission' in x;

export function rollDir(item: Item): string {
  const d = dirName(item),
    c = st.idx?.copies[item.Id.toLowerCase()],
    mk = (t: string) => dirNameWith(d, t);
  return c?.dir === mk('in pieces') ? mk('in pieces 2') : mk('in pieces');
}

function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open('wp-local-copy', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error ?? err('idb'));
  });
}
export function idbDo<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<unknown> {
  return idb().then(
    db =>
      new Promise((res, rej) => {
        const tx = db.transaction('kv', mode),
          out = fn(tx.objectStore('kv'));
        tx.oncomplete = () => {
          db.close();
          res(out && 'result' in out ? out.result : undefined);
        };
        tx.onerror = () => {
          db.close();
          rej(tx.error ?? err('idb'));
        };
      })
  );
}
export function folderHandle(): Promise<PickedFolder | null> {
  return idbDo('readonly', s => s.get('folder')).then(h => (isPicked(h) ? h : null));
}
export function supports(kind: StoreKind): boolean {
  return kind === 'folder' ? 'showDirectoryPicker' in window : !!navigator.storage?.getDirectory;
}
export function root(interactive: boolean, kind: StoreKind = storeKind()): Promise<Folder> {
  if (!supports(kind)) return Promise.reject(err('unsupported'));
  if (kind === 'browser')
    return navigator.storage.getDirectory().then(d => d.getDirectoryHandle('watchparty-copies', { create: true }));
  return folderHandle().then(h => {
    if (!h) throw err('nofolder');
    return h.queryPermission({ mode: 'readwrite' }).then(p => {
      if (p === 'granted') return h;
      if (!interactive) throw err('permission');
      return h.requestPermission({ mode: 'readwrite' }).then(p2 => {
        if (p2 !== 'granted') throw err('permission');
        return h;
      });
    });
  });
}
export function readIndex(dir: Folder): Promise<CopyIndex> {
  return dir
    .getFileHandle('index.json')
    .then(h => h.getFile())
    .then(f => f.text())
    .then(t => {
      const said: unknown = JSON.parse(t),
        j = readIndexFile(said);
      if (j) return j;
      throw err(typeof said === 'object' && said && 'copies' in said && said.copies ? 'badrecord' : 'badindex');
    })
    .then(null, (e: unknown) => {
      if (thrown(e).name !== 'NotFoundError') throw e;
      return noCopies();
    });
}
export function readIndexOrEmpty(dir: Folder): Promise<CopyIndex> {
  return readIndex(dir).then(null, (e: unknown) => {
    if (codeOf(e) === 'badrecord') throw e;
    return noCopies();
  });
}
let idxWrites: Promise<void> = resolved(),
  idxBase = dict<string>(),
  chan: BroadcastChannel | null = null;
function snapBase(idx: CopyIndex): void {
  idxBase = dict();
  for (const [k, r] of Object.entries(idx.copies)) idxBase[k] = JSON.stringify(r);
  for (const [k, r] of Object.entries(idx.rolls)) idxBase['roll:' + k] = JSON.stringify(r);
}
const canLock = (): boolean => !!navigator.locks?.request;
export async function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  return canLock() ? navigator.locks.request(name, fn) : fn();
}
function takeMerged(idx: CopyIndex, m: Merged): void {
  idx.copies = m.copies;
  idx.done = m.done;
  idx.rolls = m.rolls;
  const j = st.job;
  if (j?.rec && m.copies[j.itemId]) m.copies[j.itemId] = j.rec;
  const r = liveRecord();
  if (r) m.rolls[r.itemId] = r;
  for (const [k, at] of Object.entries(idx.done)) if (Date.now() - markedAt(at) > 180 * 86400000) delete idx.done[k];
}
export const savedHere = (id: string): boolean => recState(st.idx?.copies[String(id).toLowerCase()]) === 'done';
export function saveIndex(): Promise<void> {
  const kind = storeKind();
  idxWrites = idxWrites
    .then(() => {
      if (!st.idx) return;
      return withLock('wp-lc-index', () =>
        root(false, kind).then(dir =>
          readIndex(dir)
            .then(null, (e: unknown) => {
              if (codeOf(e) === 'badrecord') throw e;
              return null;
            })
            .then(disk => {
              if (!st.idx || storeKind() !== kind) return;
              if (disk) takeMerged(st.idx, mergeIndex(disk, st.idx, idxBase));
              snapBase(st.idx);
              const snap = JSON.stringify(st.idx);
              return dir
                .getFileHandle('index.json', { create: true })
                .then(h => h.createWritable())
                .then(w => w.write(snap).then(() => w.close()))
                .then(() => tell({ idx: kind }));
            })
        )
      );
    })
    .catch(() => {});
  return idxWrites;
}
function refreshIndex(): Promise<void> {
  const kind = storeKind();
  idxWrites = idxWrites
    .then(() => {
      if (!st.idx) return;
      return root(false, kind)
        .then(dir => readIndex(dir))
        .then(disk => {
          if (!st.idx || storeKind() !== kind) return;
          const m = mergeIndex(disk, st.idx, idxBase);
          takeMerged(st.idx, m);
          idxBase = m.base;
          for (const k of Object.keys(st.urls)) if (!st.idx.copies[k]) revoke(k);
          emit();
        });
    })
    .catch(() => {});
  return idxWrites;
}
function tell(msg: { idx: StoreKind }): void {
  try {
    chan?.postMessage(msg);
  } catch {}
}
export function hearOthers(): void {
  try {
    chan = new BroadcastChannel('wp-local-copy');
    chan.onmessage = (e: MessageEvent<unknown>) => {
      if (typeof e.data === 'object' && e.data && 'idx' in e.data && e.data.idx === storeKind()) void refreshIndex();
    };
  } catch {}
}
export function useIndex(j: CopyIndex): void {
  st.idx = j;
  st.idxErr = null;
  snapBase(j);
}
const JOB_LOCK = 'wp-lc-job:';
export function listDirs(dir: Folder): Promise<string[]> {
  const out: string[] = [];
  let it: AsyncIterator<FileSystemDirectoryHandle | FileSystemFileHandle>;
  try {
    it = dir.values();
  } catch {
    return resolved(out);
  }
  function step(): Promise<string[]> {
    return it.next().then(r => {
      if (r.done) return out;
      if (r.value?.kind === 'directory') out.push(r.value.name);
      return step();
    });
  }
  return step().then(null, () => out);
}
export function markStale(rec: CopyRecord): void {
  if (rec.stale) return;
  rec.stale = true;
  rec.staleAt = Date.now();
  revoke(rec.itemId);
  void saveIndex();
  emit();
}

export function revoke(itemId: string): void {
  urlWanted.delete(itemId);
  const u = st.urls[itemId];
  if (u) {
    try {
      URL.revokeObjectURL(u.url);
    } catch {}
    delete st.urls[itemId];
  }
}
// A movie of several files plays badly in Firefox: it reads their Blob from start to end as if it came over a network,
// doesn't know how long an MP4 is before it has all of it ("1 s", so a conversion's check failed), and can't jump past
// what it has read (2026-12-25, Firefox 156). A Response makes one file of them, in its own temporary folder: 1.25 s and
// as much disk as the movie takes, for each GB, until the address is given back.
const joined = (files: File[], type: string): Blob | Promise<Blob> => {
  const movie = new Blob(files, { type });
  if (files.length < 2 || !/Firefox\//.test(navigator.userAgent)) return movie;
  // (it says "aborted" of a disk that filled up on the way, and takes back what it wrote)
  return new Response(movie).blob().catch((e: unknown) => {
    throw thrown(e).name === 'AbortError' ? outOfSpace() : e;
  });
};
const urlWanted = new Map<string, { sig: string; url: Promise<string> }>();
export function copyUrl(rec: CopyRecord): Promise<string> {
  const sig = storeKind() + ':' + rec.parts.join(',');
  const { itemId } = rec,
    have = st.urls[itemId],
    asked = urlWanted.get(itemId);
  if (have?.sig === sig) return resolved(have.url);
  if (asked?.sig === sig) return asked.url;
  const mine: { sig: string; url: Promise<string> } = {
    sig,
    url: movieOf(rec).then(
      movie => {
        if (urlWanted.get(itemId) !== mine) throw err('stopped');
        revoke(itemId);
        const url = URL.createObjectURL(movie);
        st.urls[itemId] = { url, sig };
        return url;
      },
      (e: unknown) => {
        if (urlWanted.get(itemId) === mine) urlWanted.delete(itemId);
        throw e;
      }
    )
  };
  urlWanted.set(itemId, mine);
  return mine.url;
}
async function movieOf(rec: CopyRecord): Promise<Blob> {
  const top = await root(false),
    dir = await top.getDirectoryHandle(rec.dir);
  const files = await Promise.all(
    rec.parts.map(async (n, i) => {
      const f = await (await dir.getFileHandle(recPart(rec, i))).getFile();
      if (f.size !== n) throw err('damaged', recPart(rec, i) + ' is ' + f.size + ' bytes, expected ' + n);
      return f;
    })
  );
  return joined(files, mimeOf(rec.container));
}
export function freeSpace(): Promise<number | null> {
  if (storeKind() !== 'browser' || !canEstimate()) return resolved(null);
  return navigator.storage.estimate().then(
    e => Math.max(0, (e.quota || 0) - (e.usage || 0)),
    () => null
  );
}
export async function withLockIfFree<T, B>(name: string, fn: () => T | Promise<T>, busy: B): Promise<T | B> {
  if (!canLock()) return resolved().then(fn);
  return navigator.locks.request(name, { ifAvailable: true }, lock => (lock ? fn() : busy));
}
export async function holdJob<T>(itemId: string, fn: () => Promise<T>, busy: () => T): Promise<T> {
  if (!canLock()) return resolved().then(fn);
  return navigator.locks.request(JOB_LOCK + itemId, { ifAvailable: true }, lock => (lock ? fn() : busy()));
}
export function heldJobs(): Promise<Set<string>> {
  const out = new Set<string>();
  if (st.job) out.add(st.job.itemId);
  if (!navigator.locks?.query) return resolved(out);
  return navigator.locks.query().then(
    s => {
      for (const l of [...(s.held ?? []), ...(s.pending ?? [])])
        if (l.name?.startsWith(JOB_LOCK)) out.add(l.name.slice(JOB_LOCK.length));
      return out;
    },
    () => out
  );
}
