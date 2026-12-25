import { codeOf } from '../shared/errors.ts';
import { emit } from './page.ts';
import { canResume, reloadFree } from './record.ts';
import { copyEvent, heldSoon } from './report.ts';
import { freeServerCopy, slotCall } from './slot.ts';
import { st } from './state.ts';
import { OWN_DIR_RE, heldJobs, listDirs, readIndex, root, saveIndex, useIndex, withLock } from './store.ts';

export function loadIndex(interactive: boolean): Promise<void> {
  return root(interactive)
    .then(dir => listDirs(dir).then(names => heldJobs().then(held => tidy(dir, names, held))))
    .then(null, (e: unknown) => {
      st.idx = null;
      st.idxErr = codeOf(e) || 'error';
    })
    .then(emit);
}
// Start-up cleanup, for records no tab is downloading (heldJobs: another tab's download is left
// alone entirely -- any change to its record would make this tab's next save overwrite it).
// A download that was running when its tab closed is a partial now; a conversion cut off that way
// can't resume, so its parts go (and its file in the server's transcode cache). The folders are
// listed BEFORE the locks are asked: a download starting meanwhile takes its lock before it makes
// its folder, so a folder seen here either has a record or a lock by now, or is an orphan (a
// record replaced or deleted while its folder stayed). Only names dirName() makes are touched --
// a folder store is the viewer's own folder.
// strict, and under the lock saves take (a save landing mid-read leaves the read unreadable):
// an index that can't be read isn't an empty one, which the cleanup below takes for no copies
function tidy(dir: FileSystemDirectoryHandle, names: string[], held: Set<string>): Promise<void> {
  return withLock('wp-lc-index', () => readIndex(dir, true)).then(j => {
    useIndex(j);
    let changed = false;
    const used = new Set<string>(),
      busy = new Set([...held].map(k => k.slice(0, 8)));
    const drop = (name: string) => {
      dir.removeEntry(name, { recursive: true }).catch(() => {});
    };
    for (const [k, r] of Object.entries(j.copies)) {
      used.add(r.dir);
      if (held.has(k)) continue;
      const free = reloadFree(r);
      if (free) {
        changed = true;
        slotCall(free).then(null, () => {});
      }
      if (r.dl) freeServerCopy(r);
      if (r.stale && !r.staleAt) {
        r.staleAt = Date.now();
        changed = true;
      }
      if (!r.complete && !canResume(r)) {
        delete j.copies[k];
        changed = true;
        drop(r.dir);
        copyEvent('cleaned', r, 'cant-resume', null, true);
      }
    }
    for (const r of Object.values(j.rolls)) used.add(r.dir);
    for (const n of names)
      if (OWN_DIR_RE.test(n) && !used.has(n) && !busy.has(n.slice(-9, -1))) {
        drop(n);
        copyEvent('cleaned', { name: n.slice(0, 120) }, 'orphan', null, true);
      }
    if (changed) void saveIndex();
    heldSoon('start');
  });
}
