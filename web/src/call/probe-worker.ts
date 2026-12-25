// The relay probe's Worker: its program as text (workerSource), the numbers it makes, and what it says and hears.

export const PROBE = {
  everyMs: 20, // a voice sends a packet this often
  bytes: 160, // each this big: ~64 kbps each way
  quietMs: 2000, // nothing back for this long: reopen the socket, as a relayed call would
  openMs: 10000, // a socket still not open after this long is given up on
  lateMs: 150, // this much later than the window's median: a voice would have skipped it
  backlog: 50, // this many packets still unsent in the socket: skip, don't queue more
  retryMs: [0, 500, 1000, 2000, 5000, 10000], // before each reopen (the last one repeats)
  giveUp: 30, // reopens in a row with nothing back (~5 min): stop until the next call-ok
  minWindowMs: 5000, // asked again sooner than this (several pairs report at once): no numbers
  maxWindowMs: 120000 // nobody asked for this long (alone in the call): start counting afresh
};

/** One window's numbers, as they ride a call-stats row (calltel.py). With no packet back, only the first four. */
export interface RelayStats {
  relayN: number;
  relayGapMs: number;
  relayLost: number;
  relayReopens: number;
  relayP50?: number;
  relayP95?: number;
  relayP99?: number;
  relayMax?: number;
  relayLate?: number;
}

/** What happened besides the round trips: the longest wait between two arrivals, sent but never back, reopens. */
export interface RelayWindow {
  gapMs?: number;
  lost?: number;
  reopens?: number;
}

export type ToProbe = { cmd: 'start'; url: string; ticket: string } | { cmd: 'take'; id: string } | { cmd: 'stop' };

/** rtts: each returned packet's round trip in ms (any order). */
export function summarize(rtts: readonly number[], w: RelayWindow, lateMs: number): RelayStats {
  const s = rtts.slice().sort((a, b) => a - b);
  const n = s.length;
  const out: RelayStats = {
    relayN: n,
    relayGapMs: Math.round(w.gapMs || 0),
    relayLost: w.lost || 0,
    relayReopens: w.reopens || 0
  };
  if (!n) return out;
  const pct = (p: number) => s[Math.max(0, Math.ceil(p * n) - 1)] ?? 0;
  out.relayP50 = Math.round(pct(0.5));
  out.relayP95 = Math.round(pct(0.95));
  out.relayP99 = Math.round(pct(0.99));
  out.relayMax = Math.round(pct(1));
  const limit = pct(0.5) + lateMs;
  out.relayLate = s.filter(ms => ms > limit).length;
  return out;
}

// The Worker's whole program. It gets there as text, so it may use nothing of this file but its arguments: a name
// from outside would be missing there, or be another one after bundling.
// In: ToProbe. Out: {id, stats} answering a take (stats null: asked too soon) / {end: why, stats} when it gives up.
function probeWorker(probe: typeof PROBE, summary: typeof summarize) {
  let ws: WebSocket | null = null,
    url = '',
    ticket = '',
    on = false;
  let seq = 0, // packets sent, ever (each carries its number and when it left)
    gotSeq = 0, // the last one that came back (TCP keeps the order)
    isOpen = false, // this socket: open (the ticket sent)? since when / asked for when
    since = 0,
    lastIn = 0, // when a packet last came back (kept across sockets: a reopen is a gap too)
    fails = 0; // sockets in a row that ended with nothing back
  // the window: what happened since the numbers were last taken
  let rtts: number[] = [],
    gap = 0,
    lost = 0,
    reopens = 0,
    windowAt = 0;
  let sendTimer: number | undefined, retryTimer: number | undefined;
  const buf = new ArrayBuffer(probe.bytes),
    view = new DataView(buf);
  function now() {
    return performance.now();
  }
  function open() {
    if (!on) return;
    let s: WebSocket;
    try {
      s = new WebSocket(url);
    } catch {
      closed(null);
      return;
    }
    ws = s;
    isOpen = false;
    since = now();
    s.binaryType = 'arraybuffer';
    s.onopen = function () {
      if (ws !== s) return;
      isOpen = true;
      since = now();
      s.send(ticket);
    };
    s.onmessage = function (ev) {
      const data: unknown = ev.data;
      if (ws !== s || !(data instanceof ArrayBuffer) || data.byteLength < 12) return;
      const t = now(),
        dv = new DataView(data),
        n = dv.getUint32(0);
      if (n <= gotSeq || n > seq) return;
      lost += n - gotSeq - 1; // skipped on the way (the server's rate limit)
      gotSeq = n;
      rtts.push(t - dv.getFloat64(4));
      gap = Math.max(gap, t - lastIn);
      lastIn = t;
      fails = 0;
    };
    s.onclose = function (ev) {
      if (ws === s) closed(ev);
    };
  }
  // The socket is gone (or given up on): what it still owed is lost; open the next one.
  function closed(ev: CloseEvent | null) {
    ws = null;
    lost += seq - gotSeq;
    gotSeq = seq;
    if (!on) return;
    if (ev && ev.code === 4401) return end('ticket'); // the server doesn't know my ticket (it restarted)
    if (++fails > probe.giveUp) return end('unreachable');
    reopens++;
    retryTimer = setTimeout(open, probe.retryMs[Math.min(fails, probe.retryMs.length) - 1]);
  }
  function drop(s: WebSocket) {
    s.onclose = null;
    try {
      s.close();
    } catch {}
  }
  function tick() {
    const s = ws,
      t = now();
    if (t - windowAt > probe.maxWindowMs) take(); // (nobody asks: don't pile up)
    if (!s) return;
    const silent = isOpen ? seq > gotSeq && t - Math.max(lastIn, since) > probe.quietMs : t - since > probe.openMs;
    if (silent) {
      // silent, or still not open: don't wait for the browser to notice (it can take minutes)
      drop(s);
      closed(null);
      return;
    }
    if (!isOpen || s.readyState !== 1) return;
    if (s.bufferedAmount > probe.backlog * probe.bytes) {
      lost++; // the socket isn't taking them: this one is skipped
      return;
    }
    seq++;
    view.setUint32(0, seq);
    view.setFloat64(4, t);
    try {
      s.send(buf);
    } catch {}
  }
  // The window's numbers, and a new window.
  function take() {
    const t = now();
    const out = summary(rtts, { gapMs: Math.max(gap, t - lastIn), lost, reopens }, probe.lateMs);
    rtts = [];
    gap = 0;
    lost = 0;
    reopens = 0;
    windowAt = t;
    return out;
  }
  function stop() {
    on = false;
    clearInterval(sendTimer);
    clearTimeout(retryTimer);
    const s = ws;
    ws = null;
    if (s) drop(s);
  }
  function end(why: string) {
    const last = take();
    stop();
    postMessage({ end: why, stats: last });
  }
  function start(to: string, pass: string) {
    url = to;
    ticket = pass; // (already running: the next socket uses the new one)
    if (on) return;
    on = true;
    fails = 0;
    lastIn = windowAt = now();
    sendTimer = setInterval(tick, probe.everyMs);
    open();
  }
  onmessage = function (ev) {
    const m: unknown = ev.data;
    if (typeof m !== 'object' || m === null || !('cmd' in m)) return;
    if (m.cmd === 'stop') stop();
    else if (m.cmd === 'take' && 'id' in m)
      postMessage({ id: m.id, stats: on && now() - windowAt >= probe.minWindowMs ? take() : null });
    else if (m.cmd === 'start' && 'url' in m && 'ticket' in m) start(String(m.url), String(m.ticket));
  };
}

/** The text the page starts the Worker from. */
export function workerSource(): string {
  return `(${probeWorker.toString()})(${JSON.stringify(PROBE)},${summarize.toString()});`;
}
