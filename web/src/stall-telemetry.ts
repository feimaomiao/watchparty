/* Stall telemetry — answers WHY a playback stall happened. Captures buffer depth + ingest rate
 * at each stall and posts one JSONL-bound record per stall to the watchparty server's /telemetry
 * endpoint. Also posts a continuous "sample" record every 20s (buffer depth, frontier delta-rate,
 * dropped frames) so delivery is visible BETWEEN stalls — the 08-26 party forensics had to infer
 * whole phases from stall snapshots alone. Loaded by room.js on the party room page; what the
 * <video> can't tell it comes from window.__wpHost and 'wp-tel' events (see onTel).
 * What it makes of what it sees is in telemetry/, which the Node tests read. */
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
import type { ErrorRow, Row, SampleRow, StallEnd, StallRow, StartupRow } from './telemetry/row.ts';
import {
  bufferShape,
  classifyStall,
  deltaRate,
  ingestRate,
  inStartup,
  reachesEnd,
  srcKind,
  stallPhase,
  stallWorthPosting,
  stripQuery
} from './telemetry/stall.ts';
import type { Look } from './telemetry/stall.ts';
import { addMark, isFrom, itemLabel, normPath, resMark, resString, traceDone } from './telemetry/trace.ts';
import type { MarkName, Trace, TraceEnd } from './telemetry/trace.ts';

const SAMPLE_MS = 1000;
const RING_MAX = 30; // ~30 s of pre-stall context
const MAX_EVENTS = 40; // stall/error records per page load
const MIN_GAP_MS = 1500;
const SEEK_WINDOW_MS = 5000; // a stall this soon after seeking gets sinceSeekMs stamped
const SAMPLE_EVERY_MS = 20000; // continuous delivery samples; own budget below
const MAX_SAMPLES = 720; // ~4h of samples per page load

const BASE = serverUrl();
const URL_ = BASE + '/telemetry';

let sent = 0,
  lastSentAt = 0,
  samplesSent = 0;
function send(rec: Row) {
  const body = JSON.stringify(rec);
  try {
    if (navigator.sendBeacon(URL_, body)) return;
  } catch {} // (none in this browser, or the row is too big for it)
  void fetch(URL_, { method: 'POST', body, keepalive: true });
}
function post(rec: Row) {
  // stall/error events: capped + spaced
  const now = Date.now();
  if (sent >= MAX_EVENTS || now - lastSentAt < MIN_GAP_MS) return;
  sent++;
  lastSentAt = now;
  send(rec);
}
function postSample(rec: Row) {
  // periodic samples: own budget, self-paced
  if (samplesSent >= MAX_SAMPLES) return;
  samplesSent++;
  send(rec);
}

// Jellyfin as this browser reaches it: everything a room plays comes from there, or from this server.
function jellyfinUrl() {
  return host().jellyfinUrl('');
}

// Item name: what the page says is on (its nowItem), as "Series S01E02 Title". (The room's media
// session carries the bare Name.)
const itemCache = { name: '' };
function refreshItem() {
  const it = host().nowItem();
  if (it) itemCache.name = itemLabel(it);
}

// Latency probe: a tiny no-cors GET to this server's /healthz, timed in-page. It rides
// the same path the media does, so it is the viewer's real round trip rather than
// navigator.connection's coarse guess. The sample reports the min of the last three
// probes (the first one pays for connection setup).
// The probe's Resource Timing entry also says which connection it rode (connKind): probeConn,
// '' when unknown.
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
  return probeRing.length ? Math.min(...probeRing) : null;
}

function connInfo(rec: Row) {
  const c = navigator.connection;
  if (!c) return;
  if (typeof c.downlink === 'number') rec.downlink = c.downlink;
  if (typeof c.rtt === 'number') rec.rtt = c.rtt;
  if (c.effectiveType) rec.effectiveType = c.effectiveType;
}

function isCopy(src: string): boolean {
  try {
    return !!window.__wpLocalCopy?.isCopyUrl(src);
  } catch {
    return false;
  }
}
// What the page says this <video> is when its src can't ({kind, hereS, end}, for a movie in pieces:
// hls.js on a blob, whose buffer and duration say nothing of the disk behind them), else null.
function hostSource(v: HTMLVideoElement | null): Source | null {
  return v ? host().source(v) : null;
}
function kindOf(v: HTMLVideoElement | null): SrcKind {
  return hostSource(v)?.kind ?? srcKind(v?.currentSrc, isCopy);
}

function baseRecord(type: Row['type'], v: HTMLVideoElement | null): Row {
  refreshItem(); // (a copy can start inside the 1 s tick that names the item)
  const rec: Row = {
    type,
    ts: new Date().toISOString(),
    user: host().user() || '',
    deviceId: host().deviceId(), // tells two browsers of one viewer apart
    item: itemCache.name,
    src: stripQuery(v?.currentSrc),
    srcKind: kindOf(v),
    pos: v ? Math.round(v.currentTime * 10) / 10 : 0,
    hidden: !!document.hidden
  };
  const hs = hostSource(v);
  if (hs) rec.hereS = hs.hereS;
  connInfo(rec);
  return rec;
}

// ---- per-video tracking ----
// The page keeps at most one movie <video>; when the element is swapped (next episode,
// quality change) the old one's listeners die with it and cur rebinds on the next tick.
interface Stall {
  at: number;
  rec: StallRow;
  v: HTMLVideoElement;
  pos: number;
  frames: number | null;
  pausedMs: number;
  pausedAt: number;
}
interface Current {
  v: HTMLVideoElement | null;
  samples: Look[];
  stall: Stall | null;
  lastSeekAt: number;
  lastSample: { t: number; frontier: number } | null;
  seekSinceSample: boolean;
  lastStallAt: number;
  lastStallKind: PlayHealth['stallKind'];
  loadAt: number;
  playedAt: number;
}
const cur: Current = {
  v: null,
  samples: [],
  stall: null,
  lastSeekAt: 0,
  lastSample: null,
  seekSinceSample: false,
  lastStallAt: 0,
  lastStallKind: '',
  loadAt: 0,
  playedAt: 0
};
function starting(now: number): boolean {
  return inStartup(now, cur.loadAt, cur.playedAt, trace ? trace.wall : 0);
}
function framesOf(v: HTMLVideoElement): number | null {
  try {
    return v.getVideoPlaybackQuality().totalVideoFrames;
  } catch {
    return null;
  }
}
// A new src on the same element (next episode, quality change, a reload): its ingest
// history, stall verdict, last sample, seek and item name belong to the old stream -- as on an
// element swap (tick). The first sample after an episode change used to compute its rate
// across the two streams (-134x), and the old item's name rode the new one's first minute.
function newLoad() {
  cur.samples = [];
  cur.lastStallAt = 0;
  cur.lastStallKind = '';
  cur.lastSample = null;
  cur.seekSinceSample = false;
  cur.lastSeekAt = 0;
  cur.loadAt = Date.now();
  cur.playedAt = 0;
  itemCache.name = '';
}

// Movie health for call.js, which sheds call quality before the movie has to (plan
// 2026-09-27 Task 4). A plain snapshot, rewritten every tick and on stall edges; nothing in
// this file ever reads it back, so a consumer can't disturb the telemetry.
function publishHealth(v: HTMLVideoElement | null) {
  try {
    const ahead = v ? bufferAhead(v.buffered, v.currentTime) : 0,
      hs = hostSource(v);
    const health: PlayHealth = {
      ahead: Math.round(ahead * 100) / 100,
      // call.js: nothing left to fetch (a movie still converting: its duration ends where that has got to)
      toEnd: !!v && reachesEnd(v.currentTime, ahead, hs && hs.end > 0 ? hs.end : v.duration),
      ingestRate: ingestRate(cur.samples),
      stalled: !!cur.stall,
      stalledAt: cur.lastStallAt,
      // 'seek' for a stall that began within SEEK_WINDOW_MS of a seek (the room's scrubs and
      // corrections seek everyone at once), else classifyStall's verdict.
      stallKind: cur.lastStallKind,
      starting: starting(Date.now()), // call.js: an item starting up is not a network verdict
      playing: !!(v && !v.paused),
      srcKind: kindOf(v), // call.js reads DirectPlay's buffer differently
      t: Date.now()
    };
    if (hs) health.hereS = hs.hereS; // call.js: what's on disk, past the 60 s buffer
    window.__wpPlayHealth = health;
  } catch {}
}

// endedBy: 'playing' (recovered), 'loadstart' (a new src), 'swap' (the element went away),
// 'hidden' / 'pagehide'. The rest says whether the stall was a freeze at all: the time spent
// paused inside it (it stays open until 'playing'), how far the playhead and the frames moved,
// and what had arrived by the end (the 10-23 / 10-26 stalls: 95-230 s with 4-10 s in hand).
function finishStall(recovered: boolean, endedBy: StallEnd) {
  const st = cur.stall;
  if (!st) return;
  cur.stall = null;
  const rec = st.rec,
    now = Date.now(),
    v = st.v;
  rec.durationMs = Math.max(0, now - st.at);
  rec.recovered = recovered;
  rec.endedBy = endedBy;
  rec.pausedMs = st.pausedMs + (st.pausedAt ? now - st.pausedAt : 0);
  try {
    rec.posMoved = Math.round((v.currentTime - st.pos) * 100) / 100;
    rec.aheadAtEnd = Math.round(bufferAhead(v.buffered, v.currentTime) * 100) / 100;
    const f = framesOf(v);
    if (f !== null && st.frames !== null) rec.framesDuring = f - st.frames;
  } catch {}
  if (stallWorthPosting(rec.durationMs)) post(rec);
}

function hook(v: HTMLVideoElement) {
  v.addEventListener('waiting', () => {
    if (cur.v !== v || cur.stall) return;
    const ahead = bufferAhead(v.buffered, v.currentTime);
    const rate = ingestRate(cur.samples);
    const rec: StallRow = baseRecord('stall', v);
    rec.aheadAtStall = Math.round(ahead * 100) / 100;
    rec.ingestRate = rate;
    const sinceSeek = cur.lastSeekAt ? Date.now() - cur.lastSeekAt : null;
    rec.sinceSeekMs = sinceSeek !== null && sinceSeek <= SEEK_WINDOW_MS ? sinceSeek : null;
    rec.hint = classifyStall(ahead, rate);
    if (cur.loadAt) rec.sinceLoadMs = Date.now() - cur.loadAt;
    const now = Date.now();
    rec.phase = stallPhase(rec.sinceSeekMs, starting(now));
    const shape = bufferShape(v.buffered, v.currentTime);
    rec.ranges = shape.ranges;
    if (shape.gapAhead !== null) rec.gapAhead = shape.gapAhead;
    rec.readyState = v.readyState;
    rec.networkState = v.networkState;
    cur.stall = {
      at: now,
      rec,
      v,
      pos: v.currentTime,
      frames: framesOf(v),
      pausedMs: 0,
      pausedAt: 0
    };
    cur.lastStallAt = now;
    cur.lastStallKind = rec.phase === 'play' ? rec.hint : rec.phase;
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
    if (!cur.playedAt) cur.playedAt = Date.now();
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
    if (cur.v !== v) return;
    cur.lastSeekAt = Date.now();
    cur.seekSinceSample = true;
    // the ring's frontier is pos+ahead: across a backward seek past what's buffered behind the
    // playhead it read about -12x for the next 30 s, and call.js shed every member's call
    // video and audio for a group rewind (review 2026-10-10). Ingest restarts from here.
    cur.samples = [];
  });
  v.addEventListener('error', () => {
    if (cur.v !== v) return;
    const rec: ErrorRow = baseRecord('error', v);
    rec.errorCode = v.error?.code || 0;
    post(rec);
  });
}

// Continuous delivery sample: one "sample" record every SAMPLE_EVERY_MS while a media
// element exists — including paused (group waits) and mid-stall, where frontier growth
// is exactly the recovery signal the stall records can't see. Fully idle screens
// (paused, frontier parked, no seek) refresh the baseline but emit nothing.
function maybeSample(v: HTMLVideoElement | null) {
  if (!v) return;
  const now = Date.now();
  const ls = cur.lastSample;
  if (ls && now - ls.t < SAMPLE_EVERY_MS) return;
  const ahead = bufferAhead(v.buffered, v.currentTime);
  const frontier = v.currentTime + ahead;
  const seeked = cur.seekSinceSample;
  cur.lastSample = { t: now, frontier };
  cur.seekSinceSample = false;
  if (kindOf(v) === 'none') return;
  if (v.paused && ls && !seeked && Math.abs(frontier - ls.frontier) < 0.5) return;
  const rec: SampleRow = baseRecord('sample', v);
  rec.ahead = Math.round(ahead * 100) / 100;
  rec.rate = ls ? deltaRate(ls.t, ls.frontier, now, frontier) : null;
  rec.sinceLastMs = ls ? now - ls.t : null;
  rec.paused = v.paused;
  rec.seeked = seeked;
  rec.readyState = v.readyState;
  rec.playbackRate = Math.round((v.playbackRate || 0) * 100) / 100;
  try {
    const q = v.getVideoPlaybackQuality();
    rec.droppedFrames = q.droppedVideoFrames;
    rec.totalFrames = q.totalVideoFrames;
  } catch {}
  // The buffer numbers above are already frozen; the probe just delays the POST ≤5 s.
  probeLatency(() => {
    const pm = probeMs();
    if (pm !== null) rec.probeMs = pm;
    if (probeConn) rec.probeConn = probeConn;
    postSample(rec);
  });
}

function tick() {
  const v = movieVideo();
  if (v !== cur.v) {
    finishStall(false, 'swap'); // old element died mid-stall
    cur.v = v;
    cur.samples = [];
    cur.lastSeekAt = 0;
    cur.lastStallAt = 0;
    cur.lastStallKind = '';
    cur.lastSample = null;
    cur.seekSinceSample = false;
    cur.loadAt = v ? Date.now() : 0;
    cur.playedAt = v && !v.paused ? Date.now() : 0;
    if (v && !v.dataset.wpTelHooked) {
      v.dataset.wpTelHooked = '1';
      hook(v);
    }
  }
  if (v) refreshItem();
  maybeSample(v);
  publishHealth(v);
  if (!v || v.paused || cur.stall) return; // ring samples only while playing normally —
  // a stall must not pollute its own context
  cur.samples.push({ t: Date.now(), pos: v.currentTime, ahead: bufferAhead(v.buffered, v.currentTime) });
  if (cur.samples.length > RING_MAX) cur.samples.shift();
}

// ---- startup trace (see telemetry/trace.ts) ----
const TRACE_MAX = 30,
  RES_LIST_MAX = 40;
let trace: Trace | null = null,
  tracesSent = 0;
const perfNow = () => performance.now();
function startTrace(trigger: string, t0: number) {
  if (trace) finishTrace('superseded');
  trace = {
    t0,
    wall: Date.now(),
    trigger,
    marks: {},
    res: [],
    segs: 0,
    hidden0: !!document.hidden
  };
}
function mark(name: MarkName, tAbs: number) {
  if (!trace || tAbs < trace.t0 - 50) return;
  addMark(trace.marks, name, Math.max(0, tAbs - trace.t0));
}
function finishTrace(reason: TraceEnd) {
  const tr = trace;
  trace = null;
  if (!tr || tracesSent >= TRACE_MAX) return;
  tracesSent++;
  const rec: StartupRow = baseRecord('startup', movieVideo());
  rec.trigger = tr.trigger;
  rec.reason = reason;
  rec.startHidden = tr.hidden0;
  rec.durationMs = Math.round(perfNow() - tr.t0);
  rec.marks = tr.marks;
  rec.res = resString(tr.res);
  send(rec);
}
function onResource(e: RequestEntry) {
  // Another site's request is left out whole: its path can hold a secret (a GIF search has the host's
  // KLIPY key in it), and this row is kept on the server.
  if (!isFrom(e.name, [BASE, jellyfinUrl()])) return;
  const path = normPath(e.name),
    m = resMark(path);
  // No request starts a trace (the room says when: 'trace'), and one seen during a trace is a
  // mark like any other.
  if (m === null || e.initiatorType === 'img') return;
  if (!trace || e.startTime < trace.t0 - 50) return;
  if (m) {
    mark(`${m}_s`, e.startTime);
    mark(`${m}_e`, e.responseEnd || e.startTime);
  }
  if (m === 'seg' && ++trace.segs > 3) return; // the first few segments tell the story
  if (trace.res.length < RES_LIST_MAX) {
    trace.res.push({
      p: m || path,
      s: Math.round(e.startTime - trace.t0),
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
// What only the party room knows (room.js tel(): a 'wp-tel' event on window, {op, trigger, t}):
//   bind   its <video> was added or removed: hooked now (a tick can be 1 s off, past its loadstart)
//   trace  a load began (trigger room-item | room-reload): done on 'playing'
//   ready  it sent tl-ready (a mark)
//   held   the timeline is paused: this load won't play yet (traceDone)
//   needclick  ready for a start but for a click: the browser won't start sound here yet (a mark)
const readTel = shape({ op: text }, { trigger: text, t: number });
function onTel(e: Event) {
  const d = 'detail' in e ? readTel(e.detail) : undefined;
  if (!d) return;
  const t = d.t ?? perfNow();
  if (d.op === 'bind') {
    tick();
    traceTick();
  } else if (d.op === 'trace') startTrace(d.trigger || 'room', t);
  else if (d.op === 'ready') mark('tlready', t);
  else if (d.op === 'needclick') mark('needclick', t);
  else if (d.op === 'held' && trace) trace.held = true;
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
  else mark('shown', perfNow()); // a trace that began in a background tab: when it came to the front
});

setInterval(tick, SAMPLE_MS);
