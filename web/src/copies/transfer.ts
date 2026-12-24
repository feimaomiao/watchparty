import { connKind } from '../shared/connection.ts';
import type { RequestEntry } from '../shared/connection.ts';
import { CUTS_MAX, cutKind } from './cuts.ts';
import type { Cut } from './cuts.ts';
import { callOn, feed, linkFrom, paceLimit } from './feed.ts';
import type { Feed, FeedOptions } from './feed.ts';
import { goOn } from './job.ts';
import type { Attempt, Job, Running, Writing } from './job.ts';
import { emitProgress, toast } from './page.ts';
import { canResume, fetchFrom } from './record.ts';
import { partSize, pref } from './settings.ts';
import { PartSink } from './sink.ts';
import { BASE, err, jfAuth, resolved } from './state.ts';
import { saveIndex } from './store.ts';

// n more bytes of a whole download came
function tally(job: Job, n: number): void {
  if (job.share) job.shareBytes = (job.shareBytes || 0) + n;
  if (paceLimit(job)) {
    if (!job.callToast && job.auto && callOn()) {
      job.callToast = true;
      toast("Downloading ahead more slowly while you're in the call.");
    }
    job.held = true;
  } else if (job.held) {
    job.held = false;
    job.samples = [];
  } else linkFrom(job);
}
function pump(reader: Feed, sink: PartSink, job: Writing, att: Attempt): Promise<void> {
  return reader.read().then(r => {
    job.reading = false;
    if (r.done) return;
    const n = r.value.length;
    att.phase = 'write';
    return sink.push(r.value).then(() => {
      att.phase = 'body';
      tickSpeed(job, sink.bytes());
      tally(job, n);
      return pump(reader, sink, job, att);
    });
  });
}
function tickSpeed(job: Job, bytes: number): void {
  const now = Date.now();
  job.samples.push([now, bytes]);
  while (job.samples.length > 2 && now - (job.samples[0]?.[0] ?? now) > 8000) job.samples.shift();
  const [at, had] = job.samples[0] ?? [now, bytes];
  if (now > at + 500) job.speed = (bytes - had) / ((now - at) / 1000);
  if (now - (job.lastEmit || 0) > 500) {
    job.lastEmit = now;
    emitProgress();
  }
}
// an empty folder for the copy (whatever an earlier attempt left there goes)
export function freshDir(job: Running): Promise<Writing> {
  const rec = job.rec;
  rec.parts = [];
  rec.bytes = 0;
  return job.root
    .removeEntry(rec.dir, { recursive: true })
    .catch(() => {})
    .then(() => job.root.getDirectoryHandle(rec.dir, { create: true }))
    .then(dir => Object.assign(job, { dir }));
}
export async function transfer(job: Writing): Promise<unknown> {
  goOn(job);
  const rec = job.rec,
    from = fetchFrom(rec, job.url, job.ver).from,
    ranged = from > 0;
  if (ranged && rec.expected && rec.bytes >= rec.expected) return resolved(); // all there (closed before the check)
  if (rec.bytes && !ranged)
    return freshDir(job)
      .then(saveIndex)
      .then(() => transfer(job));
  // A connection the network dropped can hang instead of failing: nothing for STALL_MS while
  // waiting on the network (not on the pace) ends this fetch, and the download resumes. Only one
  // that can resume: a conversion straight from Jellyfin would start over, and Jellyfin can be
  // quiet a while before a re-encode's first byte -- that one waits, as it always did.
  const tc = new AbortController(),
    outer = job.ctrl.signal;
  let stalled = false;
  const watched = canResume(rec);
  const att: Attempt = (job.att = { at: Date.now(), bytes0: rec.bytes, phase: 'connect' }); // (noteCut)
  function onStop() {
    tc.abort();
  }
  outer.addEventListener('abort', onStop);
  job.reading = true;
  job.lastByteAt = Date.now();
  const watch = setInterval(() => {
    if (watched && job.reading && Date.now() - (job.lastByteAt ?? 0) > stallMs()) {
      stalled = true;
      tc.abort();
    }
  }, 5000);
  function over() {
    clearInterval(watch);
    outer.removeEventListener('abort', onStop);
    job.reading = false;
  }
  let asked = false,
    noFile = false;
  const o: FeedOptions = {
    from: from,
    whole: !canResume(rec),
    limit: () => paceLimit(job),
    ask(a, b) {
      const at = fetchFrom(rec, job.url, job.ver, a, b),
        // (the ticket is the key: a simple request, no preflight)
        headers = { ...(!job.file && { Authorization: jfAuth() }), ...(at.range && { Range: at.range }) };
      // (Jellyfin writes a row in its activity log for each /Download, and checks there that the account
      // may download: the first request is one, the small ones after it aren't)
      const file = asked && !!b && !noFile && rec.kind === 'original';
      if (file) at.url = at.url.replace(/\/Download$/, '/File');
      asked = true;
      att.phase = 'connect';
      return fetch(at.url, { headers: headers, signal: tc.signal, cache: 'no-store' }).then(res => {
        if (res.status === 416 && a) return new Response(''); // (it ended right there)
        if (res.status >= 500) throw err('http' + res.status); // (tried again, from what is here)
        if (file && res.status !== 206) {
          noFile = true; // (a proxy that lets only /Download through)
          return o.ask(a, b);
        }
        if (res.status === 403 || res.status === 401) throw err('forbidden');
        if (res.status === 409 && !a) return o.ask(0, null); // (another fetch of the conversion by now: all of it)
        if (a && res.status !== 206) throw err('norange');
        if (!res.ok) throw err('http' + res.status);
        if (!res.body) throw err('nostream');
        att.phase = 'body';
        return res;
      });
    }
  };
  const sink = (job.sink = new PartSink(job.dir, rec, saveIndex, partSize()));
  return pump(feed(job, o), sink, job, att)
    .then(() => {
      att.phase = 'write';
      return sink.end();
    })
    .catch((e: unknown) =>
      (canResume(rec) && !outer.aborted ? sink.keep() : sink.abort()).then(() => {
        throw e;
      })
    )
    .then(
      v => {
        over();
        return v;
      },
      (e: unknown) => {
        over();
        if (stalled && !outer.aborted) {
          job.stalls = (job.stalls || 0) + 1;
          throw err('stall', 'no data for ' + Math.round(stallMs() / 1000) + ' s');
        }
        throw e;
      }
    );
}
const STALL_MS = 45000;
function stallMs(): number {
  const n = +pref('wp_lc_stall_ms', '0');
  return n >= 1000 ? n : STALL_MS;
} // (a test's shorter one)

// One cut of a download that resumes (cutsNote has the row's format). The check of this server's
// own connection goes out at once: a moment later any request would have reopened it.
const NET_EVENT_NEAR_MS = 10000;
let netEventAt = 0;
export function netEvent(): void {
  netEventAt = Date.now();
}
export function noteCut(job: Running, e: unknown): void {
  const now = Date.now(),
    att = job.att ?? { at: now, bytes0: job.rec.bytes, phase: 'connect' };
  const cut: Cut = {
    t: now - job.t0,
    ran: now - att.at,
    got: Math.max(0, job.rec.bytes - att.bytes0),
    kind: cutKind(e, att.phase),
    hidden: document.hidden,
    offline: navigator.onLine === false,
    net: !!netEventAt && now - netEventAt < NET_EVENT_NEAR_MS,
    conn: ''
  };
  job.cuts = job.cuts ?? [];
  if (job.cuts.length >= CUTS_MAX) return;
  job.cuts.push(cut);
  connCheck((c, proto) => {
    cut.conn = c;
    if (proto) job.proto = proto;
  });
}
/** A request's entry says which protocol it went over. */
interface ProtoEntry extends RequestEntry {
  readonly nextHopProtocol?: string;
}
// cb(connKind's letter | 'x' no answer in CONN_CHECK_MS, the protocol the request went over)
const CONN_CHECK_MS = 5000;
function connCheck(cb: (conn: Cut['conn'], proto: string) => void): void {
  const url = BASE + '/healthz?c=' + Date.now() + Math.random().toString(36).slice(2, 8);
  let abs = url;
  let done = false,
    po: PerformanceObserver | null = null,
    entry: ProtoEntry | null = null,
    answered = false;
  const ctrl = new AbortController();
  try {
    abs = new URL(url, location.href).href;
  } catch {}
  function finish(v: Cut['conn']) {
    if (done) return;
    done = true;
    clearTimeout(t);
    try {
      po?.disconnect();
    } catch {}
    cb(v, entry?.nextHopProtocol || '');
  }
  try {
    po = new PerformanceObserver(list => {
      for (const en of list.getEntries()) if (en.name === abs) entry = en;
      if (answered && entry) finish(connKind(entry));
    });
    po.observe({ type: 'resource' });
  } catch {
    po = null;
  }
  const t = setTimeout(() => {
    ctrl.abort();
    finish(answered ? connKind(entry) : 'x');
  }, CONN_CHECK_MS);
  try {
    fetch(url, { cache: 'no-store', mode: 'no-cors', signal: ctrl.signal }).then(
      () => {
        answered = true;
        if (entry || !po) finish(connKind(entry)); // (else the entry follows the answer by a moment: the observer, or the timer)
      },
      () => finish('x')
    );
  } catch {
    finish('');
  }
}

// ms, then (the browser says it's offline) until it's back, OFFLINE_MAX_MS at most; a Stop ends it
const OFFLINE_MAX_MS = 15 * 60000;
export function netWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(res => {
    const until = Date.now() + ms + OFFLINE_MAX_MS;
    function end() {
      clearTimeout(t);
      window.removeEventListener('online', check);
      signal.removeEventListener('abort', end);
      res();
    }
    function check() {
      if (navigator.onLine !== false || Date.now() >= until || signal.aborted) end();
      else t = setTimeout(check, 5000);
    }
    signal.addEventListener('abort', end);
    window.addEventListener('online', check);
    let t = setTimeout(check, ms);
  });
}
