import { codeOf } from '../../shared/errors.ts';
import { noRoom } from '../cuts.ts';
import { readIndexAnswer } from '../index-file.ts';
import { brings, callOn, feed, paceRate } from '../feed.ts';
import type { FeedOptions } from '../feed.ts';
import { emit, roomStreaming, toast } from '../page.ts';
import { storageReport } from '../report.ts';
import { linkSample, wantWhole } from '../settings.ts';
import { askIndex } from '../slot.ts';
import { err } from '../state.ts';
import { freeSpace, saveIndex } from '../store.ts';
import { READ_QUIET_MS, quietRead, quietWatch } from '../quiet-read.ts';
import { ROLL_BACK_S, rollGo, rollPace, rollPlan } from '../roll-plan.ts';
import type { RollPlan } from '../roll-plan.ts';
import { close } from './end.ts';
import { isLive, partName, pieces, rangeUrl, shareOf } from './state.ts';
import type { Live, PartFetch, Placed, Session } from './state.ts';

function sharedAsk(s: Placed, quietMs: number, ask: (signal: AbortSignal) => Promise<void>): Promise<void> {
  if (s.ixP) return s.ixP;
  const ctrl = new AbortController(),
    quietT = setTimeout(() => ctrl.abort(), quietMs);
  return (s.ixP = ask(ctrl.signal).finally(() => {
    clearTimeout(quietT);
    s.ixP = null;
  }));
}
export function refreshIx(s: Placed): Promise<void> {
  return sharedAsk(s, READ_QUIET_MS, signal => readIx(s, signal));
}
function readIx(s: Placed, signal: AbortSignal): Promise<void> {
  const n = s.ix ? s.ix.frags.length : 0;
  return askIndex(s.job.file ?? '', n, signal)
    .then(r => {
      if (r.status === 403 || r.status === 404) throw err('gone');
      return r.json();
    })
    .then((said: unknown) => {
      const j = readIndexAnswer(said);
      if (s.closed || !j?.ok) return;
      if (j.ver !== s.rec.ver) throw err('gone');
      if (j.bad) throw err('notfmp4', j.bad);
      const frags = [...(s.ix ? s.ix.frags.slice(0, j.from) : []), ...(j.frags ?? [])];
      const last = frags.at(-1);
      s.ix = {
        init: j.init,
        frags: frags,
        end: j.end,
        size: j.size,
        done: !!j.done,
        frontS: j.done ? Infinity : last ? last[2] + last[3] : 0
      };
      if (j.done) {
        s.rec.size = j.size;
        s.rec.ix = { ok: true, done: true, ver: j.ver, init: j.init, whole: j.whole, secs: j.secs, size: j.size };
      }
    })
    .then(null, (e: unknown) => {
      const code = codeOf(e);
      if (code === 'gone' || code === 'notfmp4') {
        close(s, code);
        throw e;
      }
    });
}

export function at(s: Session, t: number, seek?: boolean): void {
  if (!(t >= 0)) return;
  s.pos = t;
  if (seek) loop(s, true);
}
export function plan(s: Live): RollPlan {
  const share = shareOf(s.rec),
    p = rollPlan({
      pos: s.pos,
      ix: s.ix,
      held: s.rec.parts,
      part: pieces.part,
      backS: ROLL_BACK_S,
      budget: share,
      whole: wantWhole(s.itemId),
      fittedWholeIn: s.fittedWholeIn,
      estimate: s.plan ? s.plan.estimate : 0
    });
  if (p.whole) s.fittedWholeIn = share;
  return p;
}
export function loop(s: Session, seeked?: boolean): void {
  if (s.closed || !isLive(s) || !s.owner) return;
  const p = (s.last = plan(s)),
    first = p.want[0];
  for (const i of p.drop) if (s.fetch?.i !== i) dropPart(s, i);
  if (s.fetch) {
    const f = s.fetch.i;
    if (f === 'init') return;
    if (held(s)) {
      s.fetch.ctrl.abort();
      return;
    }
    if (!p.want.includes(f) || (seeked && first !== undefined && first !== f && first <= p.at + 1))
      s.fetch.ctrl.abort();
    return;
  }
  if ((s.retryAt ?? 0) > Date.now() || s.full) return;
  if (held(s)) return;
  if (!s.rec.init) {
    if (s.ix.init) fetchInit(s, s.ix.init);
    return;
  }
  s.bursting = rollGo(p, s.bursting);
  if (s.bursting && first !== undefined) fetchPart(s, first);
}
function held(s: Session): boolean {
  if (s.play || s.now || !roomStreaming()) return false;
  s.bursting = false;
  return true;
}
function dropPart(s: Live, i: number): void {
  delete s.rec.parts[i];
  s.files.delete(i);
  s.dir.removeEntry(partName(i)).catch(() => {});
  void saveIndex();
  emit();
}
function fetchInit(s: Live, size: number): void {
  const ctrl = new AbortController();
  s.fetch = { i: 'init', ctrl: ctrl };
  void quietRead(rangeUrl(s, s.rec, 0, size), ctrl.signal)
    .then(b =>
      writeFile(s, 'init', [new Uint8Array(b)]).then(() => {
        s.rec.init = b.byteLength;
        s.files.delete('init');
        void saveIndex();
      })
    )
    .then(null, (e: unknown) => failed(s, e))
    .then(() => {
      s.fetch = null;
    });
}
function writeFile(s: Live, name: string, chunks: BlobPart[]): Promise<void> {
  return s.dir
    .getFileHandle(name, { create: true })
    .then(h => h.createWritable())
    .then(w => w.write(new Blob(chunks)).then(() => w.close()));
}
function fetchPart(s: Live, i: number): void {
  const PART = pieces.part,
    ctrl = new AbortController(),
    a = i * PART,
    b = s.ix.done ? Math.min((i + 1) * PART, s.ix.size ?? 0) : (i + 1) * PART;
  const job: PartFetch = {
    i: i,
    ctrl: ctrl,
    got: 0,
    t0: Date.now(),
    wasPaced: false,
    aheadAtStartS: s.last ? s.last.aheadS : 0
  };
  s.fetch = job;
  let w: FileSystemWritableFileStream | null = null;
  s.samples = [];
  const quiet = quietWatch(ROLL_PART_QUIET_MS, ctrl);
  const bytes: FeedOptions = {
    from: a,
    to: b,
    limit: () => rollPace(job.aheadAtStartS, callOn(), paceRate()),
    ask: (x, y) =>
      fetch(rangeUrl(s, s.rec, x, y ?? b), { signal: ctrl.signal, cache: 'no-store' }).then(r => {
        if (r.status === 409 || r.status === 403 || r.status === 404) throw err('gone');
        if (r.status !== 206 || !r.body) throw err('http' + r.status);
        return r;
      })
  };
  void freeHere()
    .then(free => {
      if (free != null && free < 2 * PART) throw err('space');
      return s.dir.getFileHandle(partName(i), { create: true });
    })
    .then(h => h.createWritable())
    .then(out => {
      w = out;
      const reader = feed(job, bytes);
      let buf: BlobPart[] = [],
        bufN = 0;
      function flush(): Promise<void> {
        if (!bufN) return Promise.resolve();
        const bl = new Blob(buf);
        buf = [];
        bufN = 0;
        return out.write(bl);
      }
      function step(): Promise<void> {
        quiet.arm();
        return reader.read().then(x => {
          quiet.calm();
          if (x.done) return flush();
          buf.push(x.value);
          bufN += x.value.length;
          job.got += x.value.length;
          speed(s, x.value.length);
          return (bufN >= 4194304 ? flush() : Promise.resolve()).then(step);
        });
      }
      return step().then(() => {
        if (job.got !== b - a) throw err('short');
        return out.close();
      });
    })
    .then(() => {
      w = null;
      s.rec.parts[i] = job.got;
      s.files.delete(i);
      const rate = (job.got / Math.max(1, Date.now() - job.t0)) * 1000;
      if (!job.wasPaced && rate > 0 && Date.now() - (s.linkSampledAt || 0) >= 30000) {
        s.linkSampledAt = Date.now();
        linkSample(rate * 8, 'pieces');
      }
      s.lastPart = {
        i: i,
        bytes: job.got,
        ms: Date.now() - job.t0,
        paced: !!job.wasPaced,
        lim: job.limitBytesPerS || 0,
        link: Math.round(brings.now),
        ahead0: Math.floor(job.aheadAtStartS)
      };
      s.fails = 0;
      void saveIndex();
      emit();
    })
    .then(null, (e: unknown) => {
      quiet.calm();
      const stalled = quiet.wentQuiet();
      if (stalled || !ctrl.signal.aborted) failed(s, stalled ? err('stall') : e);
      // (its file is there from the moment it is opened, empty until it is closed; a closed session's
      // folder may be another tab's by now)
      return (w ? w.abort() : Promise.resolve())
        .then(() => {
          const emptyAndStillOurs = !s.closed && !s.rec.parts[i];
          return emptyAndStillOurs ? s.dir.removeEntry(partName(i)) : undefined;
        })
        .catch(() => {});
    })
    .then(() => {
      if (s.fetch === job) s.fetch = null;
      if (!s.closed && !((s.retryAt ?? 0) > Date.now())) loop(s);
    });
}
const ROLL_FAILS = 8,
  ROLL_PART_QUIET_MS = 90000;
function failed(s: Session, e: unknown): void {
  if (codeOf(e) === 'gone') {
    close(s, 'gone');
    return;
  }
  if (noRoom(e)) {
    s.full = true;
    s.bursting = false;
    void storageReport('full');
    toast("This browser's storage is full: the rest of the movie streams.");
    return;
  }
  s.fails = (s.fails || 0) + 1;
  if (s.fails >= ROLL_FAILS) {
    s.full = true;
    s.bursting = false;
    return;
  }
  s.retryAt = Date.now() + Math.min(120000, 5000 * Math.pow(2, s.fails - 1));
}
let freeAt = 0,
  freeLast: number | null = null;
function freeHere(): Promise<number | null> {
  if (Date.now() - freeAt < 30000) return Promise.resolve(freeLast);
  freeAt = Date.now();
  return freeSpace().then(
    f => {
      freeLast = f;
      return f;
    },
    () => null
  );
}
function speed(s: Session, n: number): void {
  const now = Date.now();
  s.samples.push([now, n]);
  while (s.samples.length > 2 && now - (s.samples[0]?.[0] ?? now) > 8000) s.samples.shift();
  const since = s.samples[0]?.[0] ?? now;
  let t = 0;
  for (const [, bytes] of s.samples) t += bytes;
  if (now > since + 500) s.bytesPerS = t / ((now - since) / 1000);
}
