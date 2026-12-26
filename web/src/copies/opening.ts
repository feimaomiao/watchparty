import { codeOf } from '../shared/errors.ts';
import { emit } from './page.ts';
import { canResume, folderTag, ourFolderTag, reloadFree } from './record.ts';
import { copyEvent, heldSoon } from './report.ts';
import { freeServerCopy, slotCall } from './slot.ts';
import { st } from './state.ts';
import { heldJobs, listDirs, readIndex, root, saveIndex, useIndex, withLock } from './store.ts';

export function loadIndex(interactive: boolean): Promise<void> {
  return root(interactive)
    .then(dir => listDirs(dir).then(names => heldJobs().then(held => tidy(dir, names, held))))
    .then(null, (e: unknown) => {
      st.idx = null;
      st.idxErr = codeOf(e) || 'error';
    })
    .then(emit);
}
function tidy(dir: FileSystemDirectoryHandle, names: string[], held: Set<string>): Promise<void> {
  return withLock('wp-lc-index', () => readIndex(dir)).then(j => {
    useIndex(j);
    let changed = false;
    const used = new Set<string>(),
      busy = new Set([...held].map(folderTag));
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
    for (const n of names) {
      const ours = ourFolderTag(n);
      if (ours && !used.has(n) && !busy.has(ours)) {
        drop(n);
        copyEvent('cleaned', { name: n.slice(0, 120) }, 'orphan', null, true);
      }
    }
    if (changed) void saveIndex();
    heldSoon('start');
  });
}
