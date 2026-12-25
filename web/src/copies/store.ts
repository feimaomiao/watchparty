import { dict } from '../shared/dict.ts';
import { codeOf, thrown } from '../shared/errors.ts';
import type { Item } from '../shared/jellyfin.ts';
import { mergeIndex, noCopies, readIndexFile } from './index-file.ts';
import type { CopyIndex, CopyRecord, Merged } from './index-file.ts';
import { emit } from './page.ts';
import { liveRecord } from './pieces/state.ts';
import { dirName, mimeOf, recPart, recState } from './record.ts';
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

// a movie in pieces' folder: its own, beside a whole copy of it (OWN_DIR_RE: swept if orphaned)
// (not the one a whole copy of it has kept from when it came in pieces: that one goes with the copy)
export function rollDir(item: Item): string {
  const d = dirName(item),
    c = st.idx?.copies[item.Id.toLowerCase()],
    mk = (t: string) => d.replace(/ \[([0-9a-f]{8})\]$/, ' (' + t + ') [$1]');
  return c?.dir === mk('in pieces') ? mk('in pieces 2') : mk('in pieces');
}

// -- storage: this browser's private storage (OPFS) or a picked folder --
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
/** What fn's request brought: whoever asked looks at it. */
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
/** The folder picked, or null. */
export function folderHandle(): Promise<PickedFolder | null> {
  return idbDo('readonly', s => s.get('folder')).then(h => (isPicked(h) ? h : null));
}
export function supports(kind: StoreKind): boolean {
  return kind === 'folder' ? 'showDirectoryPicker' in window : !!navigator.storage?.getDirectory;
}
// the store's root directory; interactive (a click) may ask for folder permission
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
// strict (a merge): only a missing file is an empty index; anything else unreadable rejects, as
// an empty one would make every copy look deleted by another tab. An index with a record this page
// can't read (badrecord) rejects always, and is never written over: the other copies in it are good
export function readIndex(dir: Folder, strict: boolean): Promise<CopyIndex> {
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
      if (codeOf(e) === 'badrecord' || (strict && thrown(e).name !== 'NotFoundError')) throw e;
      return noCopies();
    });
}
// Other tabs write the same index (mergeIndex): a save reads it first, under a lock all tabs
// share, and then tells them (BroadcastChannel) so they take it in before their next save.
let idxWrites: Promise<void> = resolved(),
  idxBase = dict<string>(),
  chan: BroadcastChannel | null = null;
function snapBase(idx: CopyIndex): void {
  idxBase = dict();
  for (const [k, r] of Object.entries(idx.copies)) idxBase[k] = JSON.stringify(r);
  for (const [k, r] of Object.entries(idx.rolls)) idxBase['roll:' + k] = JSON.stringify(r);
}
const canLock = (): boolean => !!navigator.locks?.request;
/** What this browser's tabs hold in common, while fn is at work: a browser without locks goes on without. */
export async function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  return canLock() ? navigator.locks.request(name, fn) : fn();
}
function takeMerged(idx: CopyIndex, m: Merged): void {
  idx.copies = m.copies;
  idx.done = m.done;
  idx.rolls = m.rolls;
  const j = st.job; // a download under way keeps writing to its own record
  if (j?.rec && m.copies[j.itemId]) m.copies[j.itemId] = j.rec;
  const r = liveRecord(); // (and so does the movie held in pieces now)
  if (r) m.rolls[r.itemId] = r;
  for (const [k, at] of Object.entries(idx.done)) if (Date.now() - Math.abs(at) > 180 * 86400000) delete idx.done[k];
}
/** A whole copy of it is here. */
export const savedHere = (id: string): boolean => recState(st.idx?.copies[String(id).toLowerCase()]) === 'done';
export function saveIndex(): Promise<void> {
  const kind = storeKind();
  idxWrites = idxWrites
    .then(() => {
      if (!st.idx) return;
      return withLock('wp-lc-index', () =>
        root(false, kind).then(dir =>
          readIndex(dir, true)
            .then(null, (e: unknown) => {
              if (codeOf(e) === 'badrecord') throw e;
              return null;
            })
            .then(disk => {
              if (!st.idx || storeKind() !== kind) return; // (switched stores meanwhile)
              if (disk) takeMerged(st.idx, mergeIndex(disk, st.idx, idxBase)); // (unreadable: this tab's index, as is)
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
// another tab saved: take its changes in (this tab's own unsaved ones stay its own)
function refreshIndex(): Promise<void> {
  const kind = storeKind();
  idxWrites = idxWrites
    .then(() => {
      if (!st.idx) return;
      return root(false, kind)
        .then(dir => readIndex(dir, true))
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
/** From now on this tab hears what the others save. */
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
/** One for each item a tab is downloading (holdJob, heldJobs). */
const JOB_LOCK = 'wp-lc-job:';
/** The folders dirName() makes. */
export const OWN_DIR_RE = / \[[0-9a-f]{8}\]$/;
// the names of the folders in dir (as many as came, when the browser can't list it)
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

// -- playback: one Blob stitched from the part files --
export function revoke(itemId: string): void {
  making.delete(itemId); // (what is being made is for nobody then)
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
    throw thrown(e).name === 'AbortError' ? err('space', 'out of storage space') : e;
  });
};
// the addresses being made, by item: whoever asks meanwhile gets the same one
const making = new Map<string, { sig: string; url: Promise<string> }>();
export function copyUrl(rec: CopyRecord): Promise<string> {
  const sig = storeKind() + ':' + rec.parts.join(',');
  const { itemId } = rec,
    have = st.urls[itemId],
    asked = making.get(itemId);
  if (have?.sig === sig) return resolved(have.url);
  if (asked?.sig === sig) return asked.url;
  const mine: { sig: string; url: Promise<string> } = {
    sig,
    url: movieOf(rec).then(
      movie => {
        if (making.get(itemId) !== mine) throw err('stopped'); // (deleted meanwhile, or another copy of it now)
        revoke(itemId);
        const url = URL.createObjectURL(movie);
        st.urls[itemId] = { url, sig };
        return url;
      },
      (e: unknown) => {
        if (making.get(itemId) === mine) making.delete(itemId);
        throw e;
      }
    )
  };
  making.set(itemId, mine);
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
/** null: not known (a picked folder, a browser that doesn't say). */
export function freeSpace(): Promise<number | null> {
  if (storeKind() !== 'browser' || !canEstimate()) return resolved(null);
  return navigator.storage.estimate().then(
    e => Math.max(0, (e.quota || 0) - (e.usage || 0)),
    () => null
  );
}
/** fn while this tab has the lock; `busy` when another one does. */
export async function withLockIfFree<T, B>(name: string, fn: () => T | Promise<T>, busy: B): Promise<T | B> {
  if (!canLock()) return resolved().then(fn);
  return navigator.locks.request(name, { ifAvailable: true }, lock => (lock ? fn() : busy));
}
export async function holdJob<T>(itemId: string, fn: () => Promise<T>, busy: () => T): Promise<T> {
  if (!canLock()) return resolved().then(fn);
  return navigator.locks.request(JOB_LOCK + itemId, { ifAvailable: true }, lock => (lock ? fn() : busy()));
}
// the item ids some tab (this one too) is downloading now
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
