/* Call: the relay probe (watchparty/call/relayprobe.py says why it exists).
 * A part of call.js, loaded by it when the server offers the probe (call-ok's `probe`, while
 * /admin has it on); it shares window.__wpCallApp (C) with it.
 *
 * While I'm in a call, a Worker sends voice-sized packets at a voice's pace over a WebSocket to
 * the server, which sends each straight back. Each time call.js reports a pair's stats (every
 * 30 s) it asks here first, and what came back since the last time, and how late, rides that
 * same call-stats row (relay*, calltel.py): the direct call and the relay, over the same seconds.
 * A Worker, so a busy page (the movie, the chat) can't make the link look slow. */
import type { CallApp, ProbeOffer } from './call/app.ts';
import { workerSource } from './call/probe-worker.ts';
import type { ToProbe } from './call/probe-worker.ts';

type Taken = (stats: object | null) => void;

const TAKE_WAIT_MS = 500; // a Worker that doesn't answer a take this soon: the row goes without

function addTo(C: CallApp) {
  let worker: Worker | null = null,
    blob = '',
    askId = 0,
    last: object | null = null;
  const asks = new Map<string, Taken>();

  // Again on every call-ok: a resume brings a new ticket.
  function relayStart(p: ProbeOffer | null | undefined) {
    if (!p || typeof p.ticket !== 'string' || typeof p.path !== 'string' || !/^\/[\w/.-]{1,64}$/.test(p.path)) return;
    // __wpBase is this server's origin, or a path on this origin ('/prefix'); the worker needs it whole
    let base = (window.__wpBase || '').replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) base = location.origin + base;
    if (!worker) {
      try {
        blob = URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' }));
        worker = new Worker(blob);
      } catch (e) {
        C.reportError('relayprobe', e);
        relayStop();
        return;
      }
      last = null;
      worker.onmessage = heard;
      worker.onerror = function (e) {
        C.reportError('relayprobe', new Error(e.message || 'worker'));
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
      C.log('relay probe ended:', m.end);
      relayStop();
      last = stats; // its last numbers still go out, on the next row
    }
  }
  function relayStop() {
    if (worker) worker.terminate();
    if (blob) URL.revokeObjectURL(blob);
    worker = null;
    blob = '';
    last = null;
    for (const done of [...asks.values()]) done(null); // (rows waiting on it go out without)
  }
  // The numbers since the last take, for the call-stats row call.js is about to send: cb(stats),
  // or cb(null) when the probe isn't running, was asked a moment ago, or doesn't answer.
  function relayTake(cb: Taken) {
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

  C.relayStart = relayStart;
  C.relayStop = relayStop;
  C.relayTake = relayTake;
  (C.parts ??= {}).relayprobe = true;
}

if (window.__wpCallApp) addTo(window.__wpCallApp);
else throw new Error('call-relayprobe.js is a part of call.js, which loads it');
