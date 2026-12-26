import type { ProbeOffer } from './app.ts';
import { workerSource } from './probe-worker.ts';
import type { ToProbe } from './probe-worker.ts';
import { log, reportError } from './state.ts';

type Taken = (stats: object | null) => void;

const TAKE_WAIT_MS = 500;

let worker: Worker | null = null,
  blob = '',
  askId = 0,
  last: object | null = null;
const asks = new Map<string, Taken>();

export function relayStart(p: ProbeOffer | null | undefined): void {
  if (!p || typeof p.ticket !== 'string' || typeof p.path !== 'string' || !/^\/[\w/.-]{1,64}$/.test(p.path)) return;
  // A Worker made from text has no base URL: it needs the whole address.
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
    last = stats;
  }
}
export function relayStop(): void {
  if (worker) worker.terminate();
  if (blob) URL.revokeObjectURL(blob);
  worker = null;
  blob = '';
  last = null;
  for (const done of [...asks.values()]) done(null);
}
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
