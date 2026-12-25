// The relay probe (web/src/call/probe-worker.ts): its summary, and its Worker's program run here against a
// made-up clock and made-up sockets. Then the page's part as it is served (in web/dist/call.js), with
// the program it really pastes. Run: node tests/web/test-relayprobe-logic.ts
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { CallForTests } from '../../web/src/call/api.ts';
import { PROBE, summarize, workerSource } from '../../web/src/call/probe-worker.ts';
import type { RelayStats, ToProbe } from '../../web/src/call/probe-worker.ts';
import type { relayStart, relayTake } from '../../web/src/call/relay-probe.ts';
import { dict } from '../../web/src/shared/dict.ts';
import toolchain from '../toolchain.ts';
import { there } from './typed.ts';

let failures = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
function yes(name: string, cond: boolean, detail?: unknown) {
  if (!cond) {
    failures++;
    console.error(`FAIL ${name}${detail === undefined ? '' : ': ' + JSON.stringify(detail)}`);
  } else console.log(`ok  ${name}`);
}

// ---- summarize ----
eq('nothing came back', summarize([], { gapMs: 30000.4, lost: 3, reopens: 2 }, 150), {
  relayN: 0,
  relayGapMs: 30000,
  relayLost: 3,
  relayReopens: 2
});
const hundred: number[] = [];
for (let i = 100; i >= 1; i--) hundred.push(i); // 1..100 ms, out of order
eq('percentiles are nearest-rank', summarize(hundred, { gapMs: 20 }, 150), {
  relayN: 100,
  relayGapMs: 20,
  relayLost: 0,
  relayReopens: 0,
  relayP50: 50,
  relayP95: 95,
  relayP99: 99,
  relayMax: 100,
  relayLate: 0
});
eq('one packet', summarize([33.4], { gapMs: 7.6 }, 150).relayP99, 33);
const spiky = hundred.map(v => 30 + (v > 97 ? 400 : 0)); // three of a hundred held back
eq('late = more than lateMs over the median', summarize(spiky, {}, 150).relayLate, 3);
eq('exactly lateMs over is not late', summarize([30, 30, 30, 180], {}, 150).relayLate, 0);
eq('the input is left as it was', hundred[0], 100);

// ---- the Worker's program, on a made-up clock ----
interface Packet {
  n: number;
  at: number;
  bytes: number;
  raw: ArrayBuffer;
}
class FakeSocket {
  readonly url: string;
  readyState = 0;
  bufferedAmount = 0;
  readonly sent: (string | Packet)[] = []; // the ticket (a string), then the packets
  echoed = 0; // packets already sent back
  closedByPage = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(url: string) {
    this.url = url;
  }
  get packets(): Packet[] {
    return this.sent.filter(x => typeof x !== 'string');
  }
  send(d: string | ArrayBuffer) {
    if (typeof d === 'string') {
      this.sent.push(d);
      return;
    }
    const dv = new DataView(d);
    this.sent.push({ n: dv.getUint32(0), at: dv.getFloat64(4), bytes: d.byteLength, raw: d.slice(0) });
  }
  close() {
    this.readyState = 3;
    this.closedByPage = true;
  }
}
/** How long a packet takes to come back (null: it never does). */
type Trip = (pk: Packet) => number | null;
interface Timer {
  id: number;
  fn: () => void;
  ms: number;
  at: number;
  every: boolean;
}
function world(src = workerSource()) {
  let t = 0,
    ids = 1,
    timers: Timer[] = [];
  const sockets: FakeSocket[] = [],
    posted: { id?: string; end?: string; stats: RelayStats | null }[] = [];
  const timer =
    (every: boolean) =>
    (fn: () => void, ms = 0) => {
      timers.push({ id: ids, fn, ms, at: t + ms, every });
      return ids++;
    };
  function clear(id: number) {
    timers = timers.filter(x => x.id !== id);
  }
  const sandbox = {
    performance: { now: () => t },
    setInterval: timer(true),
    setTimeout: timer(false),
    clearInterval: clear,
    clearTimeout: clear,
    postMessage: (m: (typeof posted)[number]) => posted.push(m),
    // (the program puts its own here)
    onmessage: (ev: { data: ToProbe }): void => {
      throw new Error('nothing hears ' + ev.data.cmd);
    },
    WebSocket: class extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    },
    ArrayBuffer,
    DataView
  };
  vm.createContext(sandbox);
  // exactly what relayStart() pastes into the Worker
  vm.runInContext(src, sandbox);
  const cmd = (m: ToProbe) => sandbox.onmessage({ data: m });
  return {
    sockets,
    posted,
    cmd,
    get timers() {
      return timers;
    },
    last: () => there(sockets.at(-1)),
    open(s: FakeSocket) {
      s.readyState = 1;
      there(s.onopen)();
    },
    // let `ms` pass
    run(ms: number, rtt: Trip) {
      const end = t + ms;
      for (;;) {
        const due = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        const s = sockets.at(-1);
        let back: { at: number; pk: Packet } | null = null;
        if (s?.readyState === 1) {
          const pk = s.packets[s.echoed];
          const d = pk ? rtt(pk) : null;
          if (pk && d !== null && pk.at + d <= end) back = { at: Math.max(t, pk.at + d), pk };
        }
        if (s && back && (!due || back.at <= due.at)) {
          t = back.at;
          s.echoed++;
          there(s.onmessage)({ data: back.pk.raw });
          continue;
        }
        if (!due) break;
        t = due.at;
        if (due.every) due.at += due.ms;
        else clear(due.id);
        due.fn();
      }
      t = end;
    },
    // what call.js does before each stats row: ask for the numbers since the last time
    take() {
      const id = 'a' + ids;
      cmd({ cmd: 'take', id });
      const m = posted.at(-1);
      return m?.id === id ? m.stats : undefined;
    }
  };
}
const steady = () => 30;

// a steady link
let w = world();
w.cmd({ cmd: 'start', url: 'wss://wp.example/probe/ws', ticket: 'T1' });
eq('one socket, to the address it was given', [w.sockets.length, w.last().url], [1, 'wss://wp.example/probe/ws']);
w.run(1000, steady);
eq('nothing is sent before the socket opens', w.last().sent, []);
w.open(w.last());
w.run(1000, steady);
eq('the ticket goes first', w.last().sent[0], 'T1');
eq('then a 160-byte packet every 20 ms', [w.last().sent.length - 1, w.last().packets[0]?.bytes], [50, 160]);
eq(
  'numbered from 1, each stamped with when it left',
  w
    .last()
    .packets.slice(0, 3)
    .map(x => [x.n, x.at]),
  [
    [1, 1020],
    [2, 1040],
    [3, 1060]
  ]
);
w.run(28000, steady);
eq('it says nothing until asked', w.posted, []);
let s = there(w.take());
eq('a steady link: every round trip is the link', [s.relayP50, s.relayP99, s.relayMax, s.relayLate], [30, 30, 30, 0]);
eq('nothing lost, nothing reopened', [s.relayLost, s.relayReopens], [0, 0]);
yes('the wait for the socket to open is the first gap', s.relayGapMs >= 1000 && s.relayGapMs < 1100, s.relayGapMs);
eq('asked again at once (another pair reports in the same second): no numbers', w.take(), null);
w.run(30000, steady);
s = there(w.take());
eq('the next window: 1500 packets, 20 ms apart', [s.relayN, s.relayGapMs, s.relayP50], [1500, 20, 30]);

// packets held back, then delivered in a burst (what TCP does after a lost packet)
w.run(30000, pk => (pk.n % 500 === 0 ? 900 : 30)); // every 500th takes 900 ms...
s = there(w.take());
// ...and holds back everything behind it: the ones sent during those 900 ms all come back late
yes('a held-back packet shows in the worst 1% and the gap', there(s.relayMax) >= 900 && s.relayGapMs >= 890, s);
yes('and the packets queued behind it count as late', there(s.relayLate) > 30 && there(s.relayLate) < 150, s.relayLate);
eq('but none is lost and the socket stays', [s.relayLost, s.relayReopens, w.sockets.length], [0, 0, 1]);

// nobody asks (alone in the call, no pair to report): it doesn't pile up
w.run(PROBE.maxWindowMs + 30000, steady);
s = there(w.take());
yes('a window nobody took is dropped, not kept growing', s.relayN > 1400 && s.relayN <= 1500, s.relayN);

// the link goes silent: reopened after quietMs, what was in flight is lost
w = world();
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'T1' });
w.open(w.last());
w.run(5000, steady);
w.run(2500, () => null); // silence
eq(
  'a silent socket is closed by the page and a new one opened at once',
  [w.sockets.length, w.sockets[0]?.closedByPage],
  [2, true]
);
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'T2' }); // (a resume's call-ok brought a new ticket)
eq('a new ticket opens no extra socket', w.sockets.length, 2);
w.run(3000, steady); // the new socket takes 3 s to open (nothing is sent meanwhile)
eq('nothing sent on a socket that is not open', w.last().sent, []);
w.open(w.last());
w.run(19500, steady);
s = there(w.take());
eq('the new socket says the new ticket', w.last().sent[0], 'T2');
eq('one reopen', s.relayReopens, 1);
yes('the packets sent into the silence are lost (2 s of them)', s.relayLost >= 99 && s.relayLost <= 102, s.relayLost);
yes('the gap covers the silence and the reopening', s.relayGapMs >= 5500 && s.relayGapMs < 5700, s.relayGapMs);
eq('round trips of what did come back are unharmed', [s.relayP50, s.relayMax], [30, 30]);
eq('numbers carry on across sockets', w.last().packets[0]?.n, there(w.sockets[0]?.packets.at(-1)).n + 1);

// a socket that never opens, again and again: waits grow, then it stops for good
w = world();
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'T1' });
w.run(PROBE.openMs + 100, steady);
eq('given up on after openMs, and the next asked for', [w.sockets.length, w.sockets[0]?.closedByPage], [2, true]);
for (let i = 0; i < 200 && !w.posted.some(m => m.end); i++) {
  const sock = w.last();
  if (sock.readyState === 0) {
    sock.readyState = 3;
    there(sock.onclose)({ code: 1006 }); // refused at once (the probe was switched off: a 404)
  }
  w.run(there(PROBE.retryMs.at(-1)) + 10, steady);
}
const ended = there(w.posted.at(-1)),
  numbers = there(ended.stats);
eq('after giveUp tries it ends, saying why', [w.posted.length, ended.end], [1, 'unreachable']);
eq('one socket per try', w.sockets.length, PROBE.giveUp + 1);
yes('with its last numbers: nothing came back', numbers.relayN === 0 && numbers.relayGapMs > 1000, ended);
const n = w.sockets.length;
w.run(60000, steady);
eq('and nothing runs afterwards', [w.sockets.length, w.timers.length], [n, 0]);
eq('asked after it ended: no numbers', w.take(), null);

// a ticket the server doesn't know (it restarted): no retry
w = world();
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'old' });
w.open(w.last());
w.run(100, steady);
w.last().readyState = 3;
there(w.last().onclose)({ code: 4401 });
eq('ends at once', w.posted.at(-1)?.end, 'ticket');
w.run(60000, steady);
eq('no second socket', [w.sockets.length, w.timers.length], [1, 0]);
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'new' }); // the resume's call-ok starts it again
w.open(w.last());
w.run(100, steady);
eq('a later start runs it again with the new ticket', [w.sockets.length, w.last().sent[0]], [2, 'new']);

// the socket isn't taking packets: skipped, not queued
w = world();
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'T1' });
w.open(w.last());
w.run(1000, steady);
w.last().bufferedAmount = (PROBE.backlog + 1) * PROBE.bytes;
const before = w.last().sent.length;
w.run(1000, steady);
eq('nothing more is queued while the socket is full', w.last().sent.length, before);
w.last().bufferedAmount = 0;
w.run(28000, steady);
s = there(w.take());
eq('the skipped ones count as lost, with no reopen', [s.relayLost, s.relayReopens], [50, 0]);

// stop
w = world();
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'T1' });
w.open(w.last());
w.run(500, steady);
w.cmd({ cmd: 'stop' });
eq('stop closes the socket and every timer', [w.last().closedByPage, w.timers.length], [true, 0]);
w.run(60000, steady);
eq('and posts nothing more', w.posted, []);

// ---- the page's part, as served: the bundle's Worker program is text cut out of the bundle ----
interface CallWindow {
  __wpBase: string;
  addEventListener: () => void;
  dispatchEvent: () => void;
  __wpCall?: Pick<CallForTests, 'attach'>;
  __WP_CALL_TEST__?: { relayStart: typeof relayStart; relayTake: typeof relayTake };
}
{
  const texts: string[] = [],
    workers: FakeWorker[] = [],
    errors: string[] = [];
  let ended = 0;
  class FakeWorker {
    readonly said: ToProbe[] = [];
    onmessage: ((ev: { data: object }) => void) | null = null;
    constructor() {
      workers.push(this);
    }
    postMessage(m: ToProbe) {
      this.said.push(m);
    }
    terminate() {
      ended++;
    }
  }
  class FakeBlob {
    readonly text: string;
    constructor(parts: string[]) {
      this.text = parts.join('');
    }
  }
  // call.js whole, on a page that has nothing of a call but what it asks for as it loads
  const nothing = () => {};
  const kept = { getItem: () => null, setItem: nothing, removeItem: nothing };
  const window: CallWindow = { __wpBase: '/watch/', addEventListener: nothing, dispatchEvent: nothing };
  const page = {
    window,
    document: { addEventListener: nothing },
    navigator: dict(),
    localStorage: kept,
    sessionStorage: kept,
    Event: function () {},
    location: { origin: 'https://wp.example' },
    URL: { createObjectURL: (b: FakeBlob) => 'blob:' + texts.push(b.text), revokeObjectURL() {} },
    Blob: FakeBlob,
    Worker: FakeWorker,
    console,
    setTimeout,
    clearTimeout
  };
  const file = path.join(toolchain.WEB_DIST, 'call.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), page, { filename: file });
  const C = there(window.__WP_CALL_TEST__);
  // (what goes wrong in the call is told the server: state.ts reportError)
  there(window.__wpCall).attach(m => errors.push(JSON.stringify(m)));
  C.relayStart({ path: 'https://elsewhere/', ticket: 'T1' });
  Reflect.apply(C.relayStart, undefined, [{ path: '/probe/ws' }]);
  eq('served: an offer it can make nothing of starts nothing', workers.length, 0);
  C.relayStart({ path: '/probe/ws', ticket: 'T1' });
  const worker = there(workers[0]),
    start = there(worker.said[0]);
  eq('served: the Worker is told where, on this server', start, {
    cmd: 'start',
    url: 'wss://wp.example/watch/probe/ws',
    ticket: 'T1'
  });
  w = world(there(texts[0]));
  w.cmd(start);
  w.open(w.last());
  w.run(30000, steady);
  s = there(w.take());
  eq('served: its program runs on its own', [s.relayN > 1400, s.relayP50, s.relayLost], [true, 30, 0]);

  const got: (object | null)[] = [];
  const hear = (data: object) => there(worker.onmessage)({ data });
  C.relayTake(x => got.push(x));
  const take = there(worker.said[1]);
  hear({ id: take.cmd === 'take' && take.id, stats: s });
  eq('served: a take gets the numbers', got, [s]);
  C.relayTake(x => got.push(x));
  C.relayStart({ path: '/probe/ws', ticket: 'T2' });
  const again = there(worker.said[3]);
  eq(
    'served: a new ticket goes to the same Worker',
    [workers.length, again.cmd === 'start' && again.ticket],
    [1, 'T2']
  );
  hear({ end: 'ticket', stats: { relayN: 7 } });
  eq('served: when it ends, a row waiting on it goes out without', [got.length, got[1], ended], [2, null, 1]);
  C.relayTake(x => got.push(x));
  C.relayTake(x => got.push(x));
  eq('served: its last numbers go on the next row, once', got.slice(2), [{ relayN: 7 }, null]);
  eq('served: no errors', errors, []);
}

if (failures) {
  console.error(`${failures} FAILED`);
  process.exit(1);
}
console.log('all ok');
