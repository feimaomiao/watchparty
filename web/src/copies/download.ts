import { host } from '../room/host.ts';
import { CodedError, codeOf } from '../shared/errors.ts';
import { netFailure, noRoom, outOfSpace, retryWait } from './cuts.ts';
import { isDeleted, liftDeletion } from './index-file.ts';
import type { CopyRecord } from './index-file.ts';
import { goOn } from './job.ts';
import type { Job, Writing } from './job.ts';
import { emit } from './page.ts';
import { getPlan } from './plans.ts';
import type { Plan } from './plans.ts';
import { canResume, dirName, itemName, keepPartial } from './record.ts';
import { copyEvent, copyReport, storageReport } from './report.ts';
import { budget, pref, streamOnly, usedBytes } from './settings.ts';
import { askDone, bookSlot, freeServerCopy, releaseSlot } from './slot.ts';
import { BASE, err, resolved, st } from './state.ts';
import { freeSpace, holdJob, readIndexOrEmpty, revoke, root, saveIndex, useIndex } from './store.ts';
import { freshDir, netWait, noteCut, transfer } from './transfer.ts';
import { verify } from './verify.ts';
import { sizeText } from '../shared/size.ts';
import { explain } from './words.ts';

export type Stopped = string | number | undefined;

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
    bytesPerS: 0,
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
async function step<T>(job: Job, going: Promise<T> | T): Promise<T> {
  const got = await going;
  goOn(job);
  return got;
}
function stoppedOr(job: Job, e: unknown): unknown {
  return job.ctrl.signal.aborted ? new CodedError('stopped') : e;
}
async function run(job: Job, itemId: string, auto: boolean): Promise<Stopped> {
  let plan: Plan | undefined;
  async function begin(): Promise<Writing> {
    try {
      const dir = await root(!auto);
      if (!st.idx) await readIndexOrEmpty(dir).then(useIndex);
      goOn(job);
      delete st.plans[itemId];
      plan = await getPlan(itemId);
      goOn(job);
      return await prepare(job, plan, dir, auto);
    } catch (e) {
      throw stoppedOr(job, e);
    }
  }
  try {
    const ready = await step(job, fetchAll(await begin())),
      { rec } = ready;
    await check(ready);
    releaseSlot(job, 'done');
    rec.complete = true;
    rec.done = Date.now();
    delete rec.stale;
    const done = st.idx?.done;
    if (!auto && done && isDeleted(done, itemId)) liftDeletion(done, itemId);
    st.job = null;
    st.note = 'Saved ' + rec.name + ' (' + sizeText(rec.bytes) + ').';
    copyReport(job, plan, 'done');
    await saveIndex();
    emit();
    return undefined;
  } catch (why) {
    const e = noRoom(why) && codeOf(why) !== 'space' ? outOfSpace() : why;
    const rec = job.rec,
      code = codeOf(e);
    st.job = null;
    if (code === 'stopped') releaseSlot(job, 'stopped');
    else releaseSlot(job, 'failed', explain(e));
    if (rec) {
      freeServerCopy(rec);
      const useless = !canResume(rec) || code === 'short';
      if (useless) copyEvent('deleted', rec, code === 'short' ? 'incomplete' : 'cant-resume', null, !!job.auto);
      if (useless || (code === 'stopped' && !rec.bytes)) {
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
}
async function prepare(job: Job, plan: Plan, dir: FileSystemDirectoryHandle, auto: boolean): Promise<Writing> {
  const itemId = job.itemId;
  if (plan.how === 'refuse') throw err('refuse');
  const idx = indexNow(),
    before = idx.copies[itemId],
    free = await freeSpace();
  const have = before && before.kind === plan.how && before.msId === plan.msId && !before.stale ? before.bytes : 0;
  const need = (plan.expected || plan.estimate || 0) - have;
  if (free != null && need > free * 0.95)
    throw err('space', 'needs ' + sizeText(need) + ", this browser's storage has " + sizeText(free) + ' free');
  if (auto && (pref('wp_lc_budget_gb', '') !== '' || plan.item.Type === 'Movie') && usedBytes() + need > budget())
    throw err(
      'budget',
      'needs ' +
        sizeText(need) +
        ', and party copies here may use ' +
        sizeText(budget()) +
        ' (' +
        sizeText(usedBytes()) +
        ' used)'
    );
  // (not waited for: Firefox asks the viewer, who may never answer)
  void navigator.storage?.persist?.().catch(() => false);
  goOn(job);
  if (plan.how === 'convert') await step(job, bookSlot(job, plan));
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
          level: plan.quality === 'small' ? plan.bps : 0,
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
  else delete rec.lease;
  const running = Object.assign(job, {
    rec: rec,
    root: dir,
    url: job.file ? BASE + '/copies/file?t=' + encodeURIComponent(job.file) : host().jellyfinUrl(plan.url),
    speedMeasuresLink: job.file ? job.fileFrom === 'cache' : plan.how === 'original'
  });
  if (job.file) rec.dl = null;
  if (prev && prev !== rec && prev.dir && prev.dir !== rec.dir) {
    revoke(itemId);
    dir.removeEntry(prev.dir, { recursive: true }).catch(() => {});
  }
  idxThen.copies[itemId] = rec;
  const ready = await step(
    job,
    rec.bytes
      ? dir.getDirectoryHandle(rec.dir, { create: true }).then(d => Object.assign(running, { dir: d }))
      : freshDir(running)
  );
  await saveIndex();
  return ready;
}
function indexNow() {
  if (!st.idx) throw err('noindex', 'the copies went to another place meanwhile');
  return st.idx;
}
function fetchAll(job: Writing): Promise<Writing> {
  let tries = 0,
    lastBytes = job.rec.bytes;
  job.state = 'downloading';
  job.from = job.rec.bytes;
  emit();
  const go = (): Promise<unknown> =>
    transfer(job).catch((e: unknown) => {
      if (job.ctrl.signal.aborted) throw err('stopped');
      if (codeOf(e) === 'norange') return freshDir(job).then(saveIndex).then(go);
      if (!canResume(job.rec) || !netFailure(e)) throw e;
      job.drops = (job.drops || 0) + 1;
      noteCut(job, e);
      if (job.rec.bytes > lastBytes) {
        tries = 0;
        lastBytes = job.rec.bytes;
      }
      const wait = retryWait(++tries);
      if (wait < 0) throw e;
      job.state = 'retrying';
      emit();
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
function check(job: Writing): Promise<void> {
  job.state = 'verifying';
  emit();
  freeServerCopy(job.rec);
  const file = job.file && job.rec.ver ? job.file : null;
  return verify(job.rec, {
    signal: job.ctrl.signal,
    onWait() {
      job.waitShown = true;
      releaseSlot(job, 'done');
      emit();
    },
    ask: file ? () => askDone(file) : null,
    onServer() {
      job.serverCheck = true;
    }
  }).finally(() => revoke(job.rec.itemId));
}
export function stop(why: string): void {
  if (!st.job) return;
  if (!st.job.stopBy) st.job.stopBy = String(why).slice(0, 24);
  st.job.ctrl.abort();
}
