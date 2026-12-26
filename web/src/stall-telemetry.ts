import { connKind } from './shared/connection.ts';
import type { RequestEntry } from './shared/connection.ts';
import { bufferAhead } from './shared/buffer.ts';
import { movieVideo } from './shared/movie-video.ts';
import { serverUrl } from './shared/page.ts';
import { number, shape, text } from './shared/shape.ts';
import type {} from './copies/app.ts';
import { host } from './room/host.ts';
import type { Source } from './room/host.ts';
import type { PlayHealth, SrcKind } from './telemetry/health.ts';
import type { Common, ErrorRow, Row, SampleRow, StallEnd, StallRow, StallStart } from './telemetry/row.ts';
import {
  bufferShape,
  classifyStall,
  frontierRate,
  frontierRateBetween,
  inStartup,
  reachesEnd,
  srcKind,
  stallPhase,
  stallWorthPosting,
  stripQuery
} from './telemetry/stall.ts';
import type { Look } from './telemetry/stall.ts';
import { telOp } from './telemetry/tel.ts';
import { addMark, isFrom, itemLabel, normPath, resMark, resString, traceDone } from './telemetry/trace.ts';
import type { MarkName, Trace, TraceEnd } from './telemetry/trace.ts';

const SAMPLE_MS = 1000;
const RING_MAX = 30;
const MAX_EVENTS = 40;
const MIN_GAP_MS = 1500;
const SEEK_WINDOW_MS = 5000;
const SAMPLE_EVERY_MS = 20000;
const MAX_SAMPLES = 720;

const BASE = serverUrl();
const URL_ = BASE + '/telemetry';

let sent = 0,
  lastSentAt = 0,
  samplesSent = 0;
function send(rec: Row) {
  const body = JSON.stringify(rec);
  try {
    if (navigator.sendBeacon(URL_, body)) return;
  } catch {}
  fetch(URL_, { method: 'POST', body, keepalive: true }).catch(() => {});
}
function post(rec: StallRow | ErrorRow) {
  const now = Date.now();
  if (sent >= MAX_EVENTS || now - lastSentAt < MIN_GAP_MS) return;
  sent++;
  lastSentAt = now;
  send(rec);
}
function postSample(rec: SampleRow) {
  if (samplesSent >= MAX_SAMPLES) return;
  samplesSent++;
  send(rec);
}

function jellyfinUrl() {
  return host().jellyfinUrl('');
}

const itemCache = { name: '' };
function refreshItem() {
  const it = host().nowItem();
  if (it) itemCache.name = itemLabel(it);
}

const probeRing: number[] = [];
let probeConn: ReturnType<typeof connKind> = '';
function probeLatency(cb: () => void) {
  const t0 = Date.now(),
    url = BASE + '/healthz?p=' + t0;
  let done = false,
    po: PerformanceObserver | null = null,
    answered = false;
  function finish() {
    if (done) return;
    done = true;
    po?.disconnect();
    cb();
  }
  probeConn = '';
  try {
    const abs = new URL(url, location.href).href;
    po = new PerformanceObserver(list => {
      const ours: RequestEntry | undefined = list.getEntries().find(en => en.name === abs);
      if (!ours) return;
      probeConn = connKind(ours);
      if (answered) finish();
    });
    po.observe({ type: 'resource' });
  } catch {
    po = null;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    ctrl.abort();
    finish();
  }, 5000);
  fetch(url, { cache: 'no-store', mode: 'no-cors', signal: ctrl.signal }).then(
    () => {
      clearTimeout(timer);
      probeRing.push(Date.now() - t0);
      if (probeRing.length > 3) probeRing.shift();
      answered = true;
      if (probeConn || !po) finish();
      else setTimeout(finish, 300); // (the entry follows the answer by a moment)
    },
    () => {
      clearTimeout(timer);
      finish();
    }
  );
}
function probeMs() {
  return probeRing.length ? Math.min(...probeRing) : undefined;
}

function isCopy(src: string): boolean {
  try {
    return !!window.__wpLocalCopy?.isCopyUrl(src);
  } catch {
    return false;
  }
}
function hostSource(v: HTMLVideoElement | null): Source | null {
  return v ? host().source(v) : null;
}
function kindOf(v: HTMLVideoElement | null): SrcKind {
  return hostSource(v)?.kind ?? srcKind(v?.currentSrc, isCopy);
}

function common(v: HTMLVideoElement | null): Common {
  refreshItem();
  const c = navigator.connection;
  return {
    ts: new Date().toISOString(),
    user: host().user() || '',
    deviceId: host().deviceId(),
    item: itemCache.name,
    src: stripQuery(v?.currentSrc),
    srcKind: kindOf(v),
    pos: v ? Math.round(v.currentTime * 10) / 10 : 0,
    hidden: !!document.hidden,
    hereS: hostSource(v)?.hereS,
    downlink: number(c?.downlink),
    rtt: number(c?.rtt),
    effectiveType: c?.effectiveType || undefined
  };
}

interface Stall {
  at: number;
  start: StallStart;
  v: HTMLVideoElement;
  pos: number;
  frames: number | undefined;
  pausedMs: number;
  pausedAt: number;
}
interface Stream {
  samples: Look[];
  lastSeekAt: number;
  lastSample: { t: number; frontier: number } | null;
  seekSinceSample: boolean;
  lastStallAt: number;
  lastStallKind: PlayHealth['stallKind'];
  loadAt: number;
  playedAt: number;
}
const newStream = (loadAt: number, playedAt = 0): Stream => ({
  samples: [],
  lastSeekAt: 0,
  lastSample: null,
  seekSinceSample: false,
  lastStallAt: 0,
  lastStallKind: '',
  loadAt,
  playedAt
});
const cur: { v: HTMLVideoElement | null; stall: Stall | null; stream: Stream } = {
  v: null,
  stall: null,
  stream: newStream(0)
};
function starting(now: number): boolean {
  return inStartup(now, cur.stream.loadAt, cur.stream.playedAt, trace ? trace.wallMs : 0);
}
function framesOf(v: HTMLVideoElement): { dropped: number; total: number } | null {
  try {
    const q = v.getVideoPlaybackQuality();
    return { dropped: q.droppedVideoFrames, total: q.totalVideoFrames };
  } catch {
    return null;
  }
}
function newLoad() {
  cur.stream = newStream(Date.now());
  itemCache.name = '';
}
function restartIngest() {
  cur.stream.lastSeekAt = Date.now();
  cur.stream.seekSinceSample = true;
  cur.stream.samples = [];
}

function publishHealth(v: HTMLVideoElement | null) {
  try {
    const ahead = v ? bufferAhead(v.buffered, v.currentTime) : 0,
      hs = hostSource(v);
    const health: PlayHealth = {
      ahead: Math.round(ahead * 100) / 100,
      toEnd: !!v && reachesEnd(v.currentTime, ahead, hs && hs.end > 0 ? hs.end : v.duration),
      ingestRate: frontierRate(cur.stream.samples),
      stalled: !!cur.stall,
      stalledAt: cur.stream.lastStallAt,
      stallKind: cur.stream.lastStallKind,
      starting: starting(Date.now()),
      playing: !!(v && !v.paused),
      srcKind: kindOf(v),
      t: Date.now()
    };
    if (hs) health.hereS = hs.hereS;
    window.__wpPlayHealth = health;
  } catch {}
}

function finishStall(recovered: boolean, endedBy: StallEnd) {
  const st = cur.stall;
  if (!st) return;
  cur.stall = null;
  const now = Date.now(),
    v = st.v;
  const durationMs = Math.max(0, now - st.at);
  if (!stallWorthPosting(durationMs)) return;
  const frames = framesOf(v)?.total;
  post({
    ...st.start,
    durationMs,
    recovered,
    endedBy,
    pausedMs: st.pausedMs + (st.pausedAt ? now - st.pausedAt : 0),
    posMoved: Math.round((v.currentTime - st.pos) * 100) / 100,
    aheadAtEnd: Math.round(bufferAhead(v.buffered, v.currentTime) * 100) / 100,
    framesDuring: frames !== undefined && st.frames !== undefined ? frames - st.frames : undefined
  });
}

function hook(v: HTMLVideoElement) {
  v.addEventListener('waiting', () => {
    if (cur.v !== v || cur.stall) return;
    const ahead = bufferAhead(v.buffered, v.currentTime);
    const rate = frontierRate(cur.stream.samples);
    const now = Date.now();
    const sinceSeek = cur.stream.lastSeekAt ? now - cur.stream.lastSeekAt : null;
    const sinceSeekMs = sinceSeek !== null && sinceSeek <= SEEK_WINDOW_MS ? sinceSeek : null;
    const hint = classifyStall(ahead, rate),
      phase = stallPhase(sinceSeekMs, starting(now));
    const { ranges, gapAhead } = bufferShape(v.buffered, v.currentTime);
    cur.stall = {
      at: now,
      start: {
        type: 'stall',
        ...common(v),
        aheadAtStall: Math.round(ahead * 100) / 100,
        ingestRate: rate,
        sinceSeekMs,
        hint,
        sinceLoadMs: now - cur.stream.loadAt,
        phase,
        ranges,
        gapAhead: gapAhead ?? undefined,
        readyState: v.readyState,
        networkState: v.networkState
      },
      v,
      pos: v.currentTime,
      frames: framesOf(v)?.total,
      pausedMs: 0,
      pausedAt: 0
    };
    cur.stream.lastStallAt = now;
    cur.stream.lastStallKind = phase === 'play' ? hint : phase;
    publishHealth(v);
  });
  v.addEventListener('pause', () => {
    if (cur.v === v && cur.stall && !cur.stall.pausedAt) cur.stall.pausedAt = Date.now();
  });
  v.addEventListener('play', () => {
    const st = cur.stall;
    if (cur.v === v && st?.pausedAt) {
      st.pausedMs += Date.now() - st.pausedAt;
      st.pausedAt = 0;
    }
  });
  v.addEventListener('playing', () => {
    if (cur.v !== v) return;
    if (!cur.stream.playedAt) cur.stream.playedAt = Date.now();
    finishStall(true, 'playing');
    publishHealth(v);
  });
  v.addEventListener('loadstart', () => {
    if (cur.v === v) {
      finishStall(false, 'loadstart');
      newLoad();
      publishHealth(v);
    }
  });
  v.addEventListener('seeking', () => {
    if (cur.v === v) restartIngest();
  });
  v.addEventListener('error', () => {
    if (cur.v !== v) return;
    post({ type: 'error', ...common(v), errorCode: v.error?.code || 0 });
  });
}

function maybeSample(v: HTMLVideoElement | null) {
  if (!v) return;
  const now = Date.now();
  const ls = cur.stream.lastSample;
  if (ls && now - ls.t < SAMPLE_EVERY_MS) return;
  const ahead = bufferAhead(v.buffered, v.currentTime);
  const frontier = v.currentTime + ahead;
  const seeked = cur.stream.seekSinceSample;
  cur.stream.lastSample = { t: now, frontier };
  cur.stream.seekSinceSample = false;
  if (kindOf(v) === 'none') return;
  if (v.paused && ls && !seeked && Math.abs(frontier - ls.frontier) < 0.5) return;
  const frames = framesOf(v);
  const seen: Omit<SampleRow, 'probeMs' | 'probeConn'> = {
    type: 'sample',
    ...common(v),
    ahead: Math.round(ahead * 100) / 100,
    rate: ls ? frontierRateBetween(ls.t, ls.frontier, now, frontier) : null,
    sinceLastMs: ls ? now - ls.t : null,
    paused: v.paused,
    seeked,
    readyState: v.readyState,
    playbackRate: Math.round((v.playbackRate || 0) * 100) / 100,
    droppedFrames: frames?.dropped,
    totalFrames: frames?.total
  };
  probeLatency(() => {
    postSample({ ...seen, probeMs: probeMs(), probeConn: probeConn || undefined });
  });
}

function tick() {
  const v = movieVideo();
  if (v !== cur.v) {
    finishStall(false, 'swap');
    cur.v = v;
    const now = Date.now();
    cur.stream = v ? newStream(now, v.paused ? 0 : now) : newStream(0);
    if (v && !v.dataset.wpTelHooked) {
      v.dataset.wpTelHooked = '1';
      hook(v);
    }
  }
  if (v) refreshItem();
  maybeSample(v);
  publishHealth(v);
  if (!v || v.paused || cur.stall) return;
  const { samples } = cur.stream;
  samples.push({ t: Date.now(), pos: v.currentTime, ahead: bufferAhead(v.buffered, v.currentTime) });
  if (samples.length > RING_MAX) samples.shift();
}

const TRACE_MAX = 30,
  RES_LIST_MAX = 40;
let trace: Trace | null = null,
  tracesSent = 0;
const perfNow = () => performance.now();
function startTrace(trigger: string, t0Perf: number) {
  if (trace) finishTrace('superseded');
  trace = {
    t0Perf,
    wallMs: Date.now(),
    trigger,
    marks: {},
    res: [],
    segs: 0,
    hidden0: !!document.hidden
  };
}
function mark(name: MarkName, tAbs: number) {
  if (!trace || tAbs < trace.t0Perf - 50) return;
  addMark(trace.marks, name, Math.max(0, tAbs - trace.t0Perf));
}
function finishTrace(reason: TraceEnd) {
  const tr = trace;
  trace = null;
  if (!tr || tracesSent >= TRACE_MAX) return;
  tracesSent++;
  send({
    type: 'startup',
    ...common(movieVideo()),
    trigger: tr.trigger,
    reason,
    startHidden: tr.hidden0,
    durationMs: Math.round(perfNow() - tr.t0Perf),
    marks: tr.marks,
    res: resString(tr.res)
  });
}
function onResource(e: RequestEntry) {
  // Another site's request is left out whole: KLIPY has the host's key in its path, and this row is kept on the server.
  if (!isFrom(e.name, [BASE, jellyfinUrl()])) return;
  const path = normPath(e.name),
    m = resMark(path);
  if (m === null || e.initiatorType === 'img') return;
  if (!trace || e.startTime < trace.t0Perf - 50) return;
  if (m) {
    mark(`${m}_s`, e.startTime);
    mark(`${m}_e`, e.responseEnd || e.startTime);
  }
  if (m === 'seg' && ++trace.segs > 3) return;
  if (trace.res.length < RES_LIST_MAX) {
    trace.res.push({
      p: m || path,
      s: Math.round(e.startTime - trace.t0Perf),
      d: Math.round((e.responseEnd || e.startTime) - e.startTime)
    });
  }
}
try {
  new PerformanceObserver(list => {
    for (const e of list.getEntries())
      try {
        onResource(e);
      } catch {}
  }).observe({ type: 'resource' });
} catch {}
function hookTraceVideo(v: HTMLVideoElement) {
  function on(event: keyof HTMLMediaElementEventMap, name: MarkName) {
    v.addEventListener(event, () => {
      mark(name, perfNow());
    });
  }
  on('loadstart', 'vload');
  on('loadedmetadata', 'vmeta');
  on('canplay', 'vcan');
  on('waiting', 'vwait');
  on('playing', 'vplay');
}
function traceTick() {
  const v = movieVideo();
  if (v && !v.dataset.wpTrHooked) {
    v.dataset.wpTrHooked = '1';
    hookTraceVideo(v);
  }
  if (trace) {
    const r = traceDone(trace, perfNow());
    if (r) finishTrace(r);
  }
}
setInterval(traceTick, 250);
const readTel = shape({ op: telOp }, { trigger: text, t: number });
function onTel(e: Event) {
  const d = 'detail' in e ? readTel(e.detail) : undefined;
  if (!d) return;
  const t = d.t ?? perfNow();
  switch (d.op) {
    case 'bind':
      tick();
      traceTick();
      return;
    case 'trace':
      return startTrace(d.trigger || 'room', t);
    case 'ready':
      return mark('tlready', t);
    case 'needclick':
      return mark('needclick', t);
    case 'held':
      if (trace) trace.held = true;
      return;
  }
}
window.addEventListener('wp-tel', onTel);

function flush(why: 'hidden' | 'pagehide') {
  finishStall(false, why);
  if (trace) finishTrace('pagehide');
}
window.addEventListener('pagehide', () => {
  flush('pagehide');
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flush('hidden');
  else mark('shown', perfNow());
});

setInterval(tick, SAMPLE_MS);
