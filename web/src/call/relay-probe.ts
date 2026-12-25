// The relay probe (watchparty/call/relayprobe.py says why it exists). It runs only while the server offers it: call-ok's
// `probe`, which /admin turns on.
//
// While I'm in a call, a Worker sends voice-sized packets at a voice's pace over a WebSocket to
// the server, which sends each straight back. Each time the call reports a pair's stats (every
// 30 s, report.ts) it asks here first, and what came back since the last time, and how late, rides that
// same call-stats row (relay*, calltel.py): the direct call and the relay, over the same seconds.
// A Worker, so a busy page (the movie, the chat) can't make the link look slow.
import type { ProbeOffer } from './app.ts';
import { workerSource } from './probe-worker.ts';
import type { ToProbe } from './probe-worker.ts';
import { log, reportError } from './state.ts';

type Taken = (stats: object | null) => void;

const TAKE_WAIT_MS = 500; // a Worker that doesn't answer a take this soon: the row goes without

let worker: Worker | null = null,
  blob = '',
  askId = 0,
  last: object | null = null;
const asks = new Map<string, Taken>();

// Again on every call-ok: a resume brings a new ticket.
export function relayStart(p: ProbeOffer | null | undefined): void {
  if (!p || typeof p.ticket !== 'string' || typeof p.path !== 'string' || !/^\/[\w/.-]{1,64}$/.test(p.path)) return;
  // __wpBase is this server's origin, or a path on this origin ('/prefix'); the worker needs it whole
  let base = (window.__wpBase || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) base = location.origin + base;
  if (!worker) {
    try {
      blob = URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' }));
      worker = new Worker(blob);
    } catch (e) {
      reportError('relayprobe', e);
      relayStop();
      return;
    }
    last = null;
    worker.onmessage = heard;
    worker.onerror = function (e) {
      reportError('relayprobe', new Error(e.message || 'worker'));
      relayStop();
    };
  }
  tell(worker, { cmd: 'start', url: base.replace(/^http/, 'ws') + p.path, ticket: p.ticket });
}
function tell(w: Worker, m: ToProbe) {
  w.postMessage(m);
}
function heard(ev: MessageEvent) {
  const m: unknown = ev.data;
  if (typeof m !== 'object' || m === null || !('stats' in m)) return;
  const stats = typeof m.stats === 'object' ? m.stats : null;
  if ('id' in m && typeof m.id === 'string') asks.get(m.id)?.(stats);
  if ('end' in m) {
    log('relay probe ended:', m.end);
    relayStop();
    last = stats; // its last numbers still go out, on the next row
  }
}
export function relayStop(): void {
  if (worker) worker.terminate();
  if (blob) URL.revokeObjectURL(blob);
  worker = null;
  blob = '';
  last = null;
  for (const done of [...asks.values()]) done(null); // (rows waiting on it go out without)
}
// The numbers since the last take, for the call-stats row call.js is about to send: cb(stats),
// or cb(null) when the probe isn't running, was asked a moment ago, or doesn't answer.
export function relayTake(cb: Taken): void {
  if (!worker) {
    const was = last;
    last = null;
    cb(was);
    return;
  }
  const id = 'a' + ++askId;
  const timer = setTimeout(() => asks.get(id)?.(null), TAKE_WAIT_MS);
  asks.set(id, stats => {
    asks.delete(id);
    clearTimeout(timer);
    cb(stats);
  });
  tell(worker, { cmd: 'take', id });
}
