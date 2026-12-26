import { PROBE_BAD_TICKET_CODE } from '../shared/limits.gen.ts';

export const PROBE = {
  everyMs: 20,
  bytes: 160,
  quietMs: 2000,
  openMs: 10000,
  lateMs: 150,
  backlog: 50,
  retryMs: [0, 500, 1000, 2000, 5000, 10000],
  giveUp: 30,
  minWindowMs: 5000,
  maxWindowMs: 120000,
  badTicketCode: PROBE_BAD_TICKET_CODE
};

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

export interface RelayWindow {
  gapMs?: number;
  lost?: number;
  reopens?: number;
}

export type ToProbe = { cmd: 'start'; url: string; ticket: string } | { cmd: 'take'; id: string } | { cmd: 'stop' };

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
function probeWorker(probe: typeof PROBE, summary: typeof summarize) {
  let ws: WebSocket | null = null,
    url = '',
    ticket = '',
    on = false;
  let seq = 0,
    gotSeq = 0,
    isOpen = false,
    since = 0,
    lastIn = 0,
    fails = 0;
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
      lost += n - gotSeq - 1;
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
  function closed(ev: CloseEvent | null) {
    ws = null;
    lost += seq - gotSeq;
    gotSeq = seq;
    if (!on) return;
    if (ev && ev.code === probe.badTicketCode) return end('ticket');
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
    if (t - windowAt > probe.maxWindowMs) take();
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
      lost++;
      return;
    }
    seq++;
    view.setUint32(0, seq);
    view.setFloat64(4, t);
    try {
      s.send(buf);
    } catch {}
  }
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
    ticket = pass;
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

export function workerSource(): string {
  return `(${probeWorker.toString()})(${JSON.stringify(PROBE)},${summarize.toString()});`;
}
