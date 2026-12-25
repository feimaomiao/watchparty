import { host } from '../room/host.ts';
import { codeOf } from '../shared/errors.ts';
import { netFailure, noRoom, retryWait } from './cuts.ts';
import { readIndexAnswer } from './index-file.ts';
import type { CopyRecord } from './index-file.ts';
import { goOn } from './job.ts';
import type { Job, Writing } from './job.ts';
import { emit } from './page.ts';
import { getPlan } from './plans.ts';
import type { Plan } from './plans.ts';
import { canResume, dirName, itemName, keepPartial } from './record.ts';
import { copyEvent, copyReport, storageReport } from './report.ts';
import { budget, pref, streamOnly, usedBytes } from './settings.ts';
import { bookSlot, freeServerCopy, releaseSlot } from './slot.ts';
import { BASE, err, resolved, st } from './state.ts';
import { freeSpace, holdJob, readIndex, revoke, root, saveIndex, useIndex } from './store.ts';
import { freshDir, netWait, noteCut, transfer } from './transfer.ts';
import { verify } from './verify.ts';
import { explain, fmtBytes } from './words.ts';

/** What stopped a download: its error's code, or a word for why it didn't begin. Nothing: it's here. */
export type Stopped = string | number | undefined;

// Start (or resume) a download. Call from a click: a folder store may need permission (an auto
// download -- the next episode -- never asks). Resolves with the failure's code, or nothing.
// The item's job lock is held for all of it: another tab's start-up cleanup (loadIndex) leaves a
// record alone while its lock is held, and two tabs never download one item into one folder.
export function download(itemId: string, auto: boolean): Promise<Stopped> {
  if (streamOnly()) {
    st.note = 'Streaming only is on, so nothing downloads.';
    emit();
    return resolved('streamonly');
  }
  if (st.job) return Promise.reject(err('busy'));
  const job: Job = {
    itemId: itemId,
    ctrl: new AbortController(),
    samples: [],
    speed: 0,
    state: 'planning',
    auto: auto,
    t0: Date.now(),
    hidden0: document.hidden
  };
  st.job = job;
  st.note = '';
  emit();
  return holdJob<Stopped>(
    itemId,
    () => run(job, itemId, auto),
    () => {
      st.job = null;
      st.note = 'This one is already downloading in another tab.';
      emit();
      return 'elsewhere';
    }
  );
}
function run(job: Job, itemId: string, auto: boolean): Promise<Stopped> {
  let plan: Plan | undefined;
  return root(!auto)
    .then(r => (st.idx ? resolved() : readIndex(r, false).then(useIndex)).then(() => r))
    .then(r => {
      goOn(job);
      delete st.plans[itemId];
      return getPlan(itemId).then(p => {
        plan = p;
        goOn(job);
        return prepare(job, p, r, auto);
      });
    })
    .then(null, (e: unknown) => {
      goOn(job); // (stopped is what it is, not "the slot is taken": Download now would wait for that and begin again)
      throw e;
    })
    .then(fetchAll)
    .then(ready => {
      goOn(job); // (stopped or deleted while the last part's record was saved: check() of an original wouldn't notice)
      return check(ready).then(() => ready);
    })
    .then(({ rec }) => {
      releaseSlot(job, 'done'); // after verify, so "ready" means it plays
      rec.complete = true;
      rec.done = Date.now();
      delete rec.stale;
      const done = st.idx?.done;
      if (!auto && done?.[itemId] && done[itemId] > 0) done[itemId] = -Date.now(); // fetched by hand: ahead again
      st.job = null;
      st.note = 'Saved ' + rec.name + ' (' + fmtBytes(rec.bytes) + ').';
      copyReport(job, plan, 'done');
      return saveIndex().then(emit);
    })
    .then(
      () => undefined,
      (why: unknown) => {
        // (the browser's own word for a full storage is ours from here on: ahead.ts and the rows go by the code)
        const e = noRoom(why) && codeOf(why) !== 'space' ? err('space', 'out of storage space') : why;
        const rec = job.rec,
          code = codeOf(e);
        st.job = null;
        if (code === 'stopped') releaseSlot(job, 'stopped');
        else releaseSlot(job, 'failed', explain(e));
        if (rec) {
          freeServerCopy(rec);
          // what can resume keeps its committed parts; a conversion straight from Jellyfin can't
          const useless = !canResume(rec) || code === 'short';
          if (useless) copyEvent('deleted', rec, code === 'short' ? 'incomplete' : 'cant-resume', null, !!job.auto);
          if (useless || (code === 'stopped' && !rec.bytes)) {
            // (the store switched meanwhile: that one's own copy of it isn't this one)
            if (st.idx?.copies[rec.itemId]?.added === rec.added) delete st.idx?.copies[rec.itemId];
            void (job.root ? job.root.removeEntry(rec.dir, { recursive: true }).catch(() => {}) : resolved()).then(
              saveIndex
            );
          } else void saveIndex();
        }
        st.note =
          code === 'stopped'
            ? 'Stopped.'
            : code === 'slot'
              ? "Can't start yet: " + explain(e)
              : 'Download failed: ' + explain(e);
        if (code !== 'slot') copyReport(job, plan, code === 'stopped' ? 'stopped' : 'failed', e);
        if (code === 'space' || code === 'budget') void storageReport('full');
        emit();
        return code || 'error';
      }
    );
}
// room for it, the server's slot when it takes one, its record and its folder
// (auto: as it began. Download now may have made it one by hand since)
function prepare(job: Job, plan: Plan, dir: FileSystemDirectoryHandle, auto: boolean): Promise<Writing> {
  const itemId = job.itemId;
  if (plan.how === 'refuse') throw err('refuse');
  const idx = indexNow(),
    before = idx.copies[itemId];
  return freeSpace()
    .then(free => {
      const have = before && before.kind === plan.how && before.msId === plan.msId && !before.stale ? before.bytes : 0;
      const need = (plan.expected || plan.estimate || 0) - have;
      if (free != null && need > free * 0.95)
        throw err('space', 'needs ' + fmtBytes(need) + ", this browser's storage has " + fmtBytes(free) + ' free');
      // (episodes only once a size was picked: one set by default would stop what downloaded ahead before it existed)
      if (auto && (pref('wp_lc_budget_gb', '') !== '' || plan.item.Type === 'Movie') && usedBytes() + need > budget())
        throw err(
          'budget',
          'needs ' +
            fmtBytes(need) +
            ', and party copies here may use ' +
            fmtBytes(budget()) +
            ' (' +
            fmtBytes(usedBytes()) +
            ' used)'
        );
      return navigator.storage?.persist ? navigator.storage.persist().catch(() => false) : false;
    })
    .then(() => {
      goOn(job);
      return plan.how === 'convert' ? bookSlot(job, plan) : undefined;
    })
    .then(() => {
      goOn(job); // (the last look before an earlier copy may go; a slot just booked is given back in run)
      const item = plan.item,
        idxThen = indexNow(),
        prev = idxThen.copies[itemId];
      const rec: CopyRecord =
        prev && keepPartial(prev, plan, job.file ? job.ver : null)
          ? prev
          : {
              itemId: itemId,
              msId: plan.msId,
              name: itemName(item),
              kind: plan.how,
              cap: plan.cap ? plan.cap.bps : 0,
              level: plan.quality === 'small' ? plan.bps : 0, // (smallBps: what it keeps)
              container: plan.container,
              audio: plan.audio,
              expected: plan.expected,
              estimate: plan.estimate,
              bytes: 0,
              parts: [],
              complete: false,
              sourceSize: plan.sourceSize,
              runTicks: item.RunTimeTicks || 0,
              dir: dirName(item),
              added: Date.now(),
              dl: plan.how === 'convert' ? plan.dl : null,
              ver: plan.how === 'convert' && job.file && job.ver ? job.ver : null,
              type: item.Type || '',
              title: item.Name || ''
            };
      if (item.Type === 'Episode') {
        rec.seriesId = item.SeriesId || null;
        rec.series = item.SeriesName || '';
        rec.season = item.ParentIndexNumber || 0;
        rec.episode = item.IndexNumber || 0;
      }
      if (job.lease) rec.lease = job.lease;
      else delete rec.lease; // (reloadFree)
      const running = Object.assign(job, {
        rec: rec,
        root: dir,
        url: job.file ? BASE + '/copies/file?t=' + encodeURIComponent(job.file) : host().jellyfinUrl(plan.url),
        // what only the connection holds back: a file all there on this server, or an original as it is
        // (a conversion still being fetched or made comes at its pace: linkFrom)
        linkOk: job.file ? job.source === 'cache' : plan.how === 'original'
      });
      // from the server's cache, no encoding of Jellyfin's is this copy's to stop (the server stops its own)
      if (job.file) rec.dl = null;
      // an earlier copy of it in another folder (its name follows Jellyfin's metadata): gone too
      if (prev && prev !== rec && prev.dir && prev.dir !== rec.dir) {
        revoke(itemId);
        dir.removeEntry(prev.dir, { recursive: true }).catch(() => {});
      }
      idxThen.copies[itemId] = rec;
      return (
        rec.bytes
          ? dir.getDirectoryHandle(rec.dir, { create: true }).then(d => Object.assign(running, { dir: d }))
          : freshDir(running)
      ).then(ready => {
        goOn(job); // (the store switched: this record is none of the other one's index)
        return saveIndex().then(() => ready);
      });
    });
}
/** The index a download writes in: gone when the store was switched meanwhile. */
function indexNow() {
  if (!st.idx) throw err('noindex', 'the copies went to another place meanwhile');
  return st.idx;
}
// all its bytes, over as many attempts as the network takes
function fetchAll(job: Writing): Promise<Writing> {
  let tries = 0,
    lastBytes = job.rec.bytes;
  job.state = 'downloading';
  job.from = job.rec.bytes;
  emit();
  const go = (): Promise<unknown> =>
    transfer(job).catch((e: unknown) => {
      if (job.ctrl.signal.aborted) throw err('stopped');
      if (codeOf(e) === 'norange') return freshDir(job).then(saveIndex).then(go); // server ignored Range: from the top
      if (!canResume(job.rec) || !netFailure(e)) throw e;
      job.drops = (job.drops || 0) + 1;
      noteCut(job, e);
      if (job.rec.bytes > lastBytes) {
        tries = 0;
        lastBytes = job.rec.bytes;
      } // it got somewhere: count again
      const wait = retryWait(++tries);
      if (wait < 0) throw e;
      job.state = 'retrying';
      emit(); // resumes after what's kept
      const waitAt = Date.now();
      return netWait(wait, job.ctrl.signal).then(() => {
        job.waitMs = (job.waitMs || 0) + Date.now() - waitAt;
        job.state = 'downloading';
        emit();
        return go();
      });
    });
  return go().then(() => job);
}
// it's the whole movie
function check(job: Writing): Promise<void> {
  job.state = 'verifying';
  emit();
  freeServerCopy(job.rec);
  // a check waiting for this tab to be shown can wait for hours: Jellyfin's conversion is over,
  // so the server's one slot goes now (as 'done': a copy that came out short is rare, and the
  // dialog still says so) instead of keeping everyone else's conversions waiting
  const file = job.file && job.rec.ver ? job.file : null;
  return verify(job.rec, {
    signal: job.ctrl.signal,
    onWait() {
      job.waitShown = true;
      releaseSlot(job, 'done');
      emit();
    },
    ask: file
      ? () =>
          fetch(BASE + '/copies/index?t=' + encodeURIComponent(file) + '&from=999999999', { cache: 'no-store' })
            .then(r => r.json())
            .then((said: unknown) => readIndexAnswer(said))
      : null,
    onServer() {
      job.serverCheck = true;
    }
  });
}
// why: who stopped it, for its copy row (stopBy): a stream starting (stream), the share giving way
// (share:<why>), Streaming only turned on (stream-only), its copy deleted (delete), the store
// switched (store). The first one counts.
export function stop(why: string): void {
  if (!st.job) return;
  if (!st.job.stopBy) st.job.stopBy = String(why).slice(0, 24);
  st.job.ctrl.abort();
}
