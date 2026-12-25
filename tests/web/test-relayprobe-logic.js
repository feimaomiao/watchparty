// The relay probe (web/src/call/probe-worker.ts): its summary, and its Worker's program run here against a
// made-up clock and made-up sockets. Then the page's part as it is served (in web/dist/call.js), with
// the program it really pastes. Run: node tests/web/test-relayprobe-logic.js
'use strict';
const fs = require('fs'),
  path = require('path'),
  vm = require('vm');
const { WEB_DIST } = require('../toolchain.ts');
const p = require('../../web/src/call/probe-worker.ts');
let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
function yes(name, cond, detail) {
  if (!cond) {
    failures++;
    console.error(`FAIL ${name}${detail === undefined ? '' : ': ' + JSON.stringify(detail)}`);
  } else console.log(`ok  ${name}`);
}

// ---- summarize ----
eq('nothing came back', p.summarize([], { gapMs: 30000.4, lost: 3, reopens: 2 }, 150), {
  relayN: 0,
  relayGapMs: 30000,
  relayLost: 3,
  relayReopens: 2
});
const hundred = [];
for (let i = 100; i >= 1; i--) hundred.push(i); // 1..100 ms, out of order
eq('percentiles are nearest-rank', p.summarize(hundred, { gapMs: 20 }, 150), {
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
eq('one packet', p.summarize([33.4], { gapMs: 7.6 }, 150).relayP99, 33);
const spiky = hundred.map(v => 30 + (v > 97 ? 400 : 0)); // three of a hundred held back
eq('late = more than lateMs over the median', p.summarize(spiky, {}, 150).relayLate, 3);
eq('exactly lateMs over is not late', p.summarize([30, 30, 30, 180], {}, 150).relayLate, 0);
eq('the input is left as it was', hundred[0], 100);

// ---- the Worker's program, on a made-up clock ----
function world(src) {
  const w = { t: 0, timers: [], sockets: [], posted: [], ids: 1 };
  function timer(every) {
    return (fn, ms) => {
      w.timers.push({ id: w.ids, fn, ms: ms || 0, at: w.t + (ms || 0), every });
      return w.ids++;
    };
  }
  function clear(id) {
    w.timers = w.timers.filter(x => x.id !== id);
  }
  function FakeSocket(url) {
    this.url = url;
    this.readyState = 0;
    this.bufferedAmount = 0;
    this.sent = []; // the ticket (a string), then {n, at} per packet
    this.echoed = 0; // packets already sent back
    w.sockets.push(this);
  }
  FakeSocket.prototype.send = function (d) {
    if (typeof d === 'string') return this.sent.push(d);
    const dv = new DataView(d);
    this.sent.push({ n: dv.getUint32(0), at: dv.getFloat64(4), bytes: d.byteLength, raw: d.slice(0) });
  };
  FakeSocket.prototype.close = function () {
    this.readyState = 3;
    this.closedByPage = true;
  };
  const sandbox = {
    performance: { now: () => w.t },
    setInterval: timer(true),
    setTimeout: timer(false),
    clearInterval: clear,
    clearTimeout: clear,
    postMessage: m => w.posted.push(m),
    WebSocket: FakeSocket,
    ArrayBuffer,
    DataView
  };
  vm.createContext(sandbox);
  // exactly what relayStart() pastes into the Worker
  vm.runInContext(src || p.workerSource(), sandbox);
  w.cmd = m => sandbox.onmessage({ data: m });
  w.last = () => w.sockets[w.sockets.length - 1];
  w.open = s => {
    s.readyState = 1;
    s.onopen();
  };
  // let `ms` pass; `rtt(packet)` = how long each packet takes to come back (null: it never does)
  w.run = (ms, rtt) => {
    const end = w.t + ms;
    for (;;) {
      const due = w.timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      const s = w.last();
      let back = null;
      if (rtt && s && s.readyState === 1) {
        const pk = s.sent.slice(1)[s.echoed];
        const d = pk ? rtt(pk) : null;
        if (pk && d !== null && pk.at + d <= end) back = { at: Math.max(w.t, pk.at + d), pk };
      }
      if (back && (!due || back.at <= due.at)) {
        w.t = back.at;
        s.echoed++;
        s.onmessage({ data: back.pk.raw });
        continue;
      }
      if (!due) break;
      w.t = due.at;
      if (due.every) due.at += due.ms;
      else clear(due.id);
      due.fn();
    }
    w.t = end;
  };
  // what call.js does before each stats row: ask for the numbers since the last time
  w.take = () => {
    w.cmd({ cmd: 'take', id: 'a' + w.ids });
    const m = w.posted[w.posted.length - 1];
    return m && m.id === 'a' + w.ids ? m.stats : undefined;
  };
  return w;
}
const steady = () => 30;

// a steady link
let w = world();
w.cmd({ cmd: 'start', url: 'wss://wp.example/probe/ws', ticket: 'T1' });
eq('one socket, to the address it was given', [w.sockets.length, w.sockets[0].url], [1, 'wss://wp.example/probe/ws']);
w.run(1000, steady);
eq('nothing is sent before the socket opens', w.sockets[0].sent, []);
w.open(w.sockets[0]);
w.run(1000, steady);
eq('the ticket goes first', w.sockets[0].sent[0], 'T1');
eq('then a 160-byte packet every 20 ms', [w.sockets[0].sent.length - 1, w.sockets[0].sent[1].bytes], [50, 160]);
eq(
  'numbered from 1, each stamped with when it left',
  w.sockets[0].sent.slice(1, 4).map(x => [x.n, x.at]),
  [
    [1, 1020],
    [2, 1040],
    [3, 1060]
  ]
);
w.run(28000, steady);
eq('it says nothing until asked', w.posted, []);
let s = w.take();
eq('a steady link: every round trip is the link', [s.relayP50, s.relayP99, s.relayMax, s.relayLate], [30, 30, 30, 0]);
eq('nothing lost, nothing reopened', [s.relayLost, s.relayReopens], [0, 0]);
yes('the wait for the socket to open is the first gap', s.relayGapMs >= 1000 && s.relayGapMs < 1100, s.relayGapMs);
eq('asked again at once (another pair reports in the same second): no numbers', w.take(), null);
w.run(30000, steady);
s = w.take();
eq('the next window: 1500 packets, 20 ms apart', [s.relayN, s.relayGapMs, s.relayP50], [1500, 20, 30]);

// packets held back, then delivered in a burst (what TCP does after a lost packet)
w.run(30000, pk => (pk.n % 500 === 0 ? 900 : 30)); // every 500th takes 900 ms...
s = w.take();
// ...and holds back everything behind it: the ones sent during those 900 ms all come back late
yes('a held-back packet shows in the worst 1% and the gap', s.relayMax >= 900 && s.relayGapMs >= 890, s);
yes('and the packets queued behind it count as late', s.relayLate > 30 && s.relayLate < 150, s.relayLate);
eq('but none is lost and the socket stays', [s.relayLost, s.relayReopens, w.sockets.length], [0, 0, 1]);

// nobody asks (alone in the call, no pair to report): it doesn't pile up
w.run(p.PROBE.maxWindowMs + 30000, steady);
s = w.take();
yes('a window nobody took is dropped, not kept growing', s.relayN > 1400 && s.relayN <= 1500, s.relayN);

// the link goes silent: reopened after quietMs, what was in flight is lost
w = world();
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'T1' });
w.open(w.last());
w.run(5000, steady);
w.run(2500, () => null); // silence
eq(
  'a silent socket is closed by the page and a new one opened at once',
  [w.sockets.length, w.sockets[0].closedByPage],
  [2, true]
);
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'T2' }); // (a resume's call-ok brought a new ticket)
eq('a new ticket opens no extra socket', w.sockets.length, 2);
w.run(3000, steady); // the new socket takes 3 s to open (nothing is sent meanwhile)
eq('nothing sent on a socket that is not open', w.last().sent, []);
w.open(w.last());
w.run(19500, steady);
s = w.take();
eq('the new socket says the new ticket', w.last().sent[0], 'T2');
eq('one reopen', s.relayReopens, 1);
yes('the packets sent into the silence are lost (2 s of them)', s.relayLost >= 99 && s.relayLost <= 102, s.relayLost);
yes('the gap covers the silence and the reopening', s.relayGapMs >= 5500 && s.relayGapMs < 5700, s.relayGapMs);
eq('round trips of what did come back are unharmed', [s.relayP50, s.relayMax], [30, 30]);
eq('numbers carry on across sockets', w.last().sent[1].n, w.sockets[0].sent[w.sockets[0].sent.length - 1].n + 1);

// a socket that never opens, again and again: waits grow, then it stops for good
w = world();
w.cmd({ cmd: 'start', url: 'wss://x/probe/ws', ticket: 'T1' });
w.run(p.PROBE.openMs + 100, steady);
eq('given up on after openMs, and the next asked for', [w.sockets.length, w.sockets[0].closedByPage], [2, true]);
for (let i = 0; i < 200 && !w.posted.some(m => m.end); i++) {
  const sock = w.last();
  if (sock.readyState === 0) {
    sock.readyState = 3;
    sock.onclose({ code: 1006 }); // refused at once (the probe was switched off: a 404)
  }
  w.run(p.PROBE.retryMs[p.PROBE.retryMs.length - 1] + 10, steady);
}
const ended = w.posted[w.posted.length - 1];
eq('after giveUp tries it ends, saying why', [w.posted.length, ended.end], [1, 'unreachable']);
eq('one socket per try', w.sockets.length, p.PROBE.giveUp + 1);
yes('with its last numbers: nothing came back', ended.stats.relayN === 0 && ended.stats.relayGapMs > 1000, ended);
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
w.last().onclose({ code: 4401 });
eq('ends at once', w.posted[w.posted.length - 1].end, 'ticket');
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
w.last().bufferedAmount = (p.PROBE.backlog + 1) * p.PROBE.bytes;
const before = w.last().sent.length;
w.run(1000, steady);
eq('nothing more is queued while the socket is full', w.last().sent.length, before);
w.last().bufferedAmount = 0;
w.run(28000, steady);
s = w.take();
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
{
  const made = { texts: [], workers: [], ended: 0, errors: [] };
  function FakeWorker(url) {
    this.url = url;
    this.said = [];
    made.workers.push(this);
  }
  FakeWorker.prototype.postMessage = function (m) {
    this.said.push(m);
  };
  FakeWorker.prototype.terminate = () => made.ended++;
  // call.js whole, on a page that has nothing of a call but what it asks for as it loads
  const nothing = () => {};
  const kept = { getItem: () => null, setItem: nothing, removeItem: nothing };
  const window = { __wpBase: '/watch/', addEventListener: nothing, dispatchEvent: nothing };
  const page = {
    window,
    document: { addEventListener: nothing },
    navigator: {},
    localStorage: kept,
    sessionStorage: kept,
    Event: function () {},
    location: { origin: 'https://wp.example' },
    URL: { createObjectURL: b => 'blob:' + made.texts.push(b.text), revokeObjectURL() {} },
    Blob: function (parts) {
      this.text = parts.join('');
    },
    Worker: FakeWorker,
    console,
    setTimeout,
    clearTimeout
  };
  const file = path.join(WEB_DIST, 'call.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), page, { filename: file });
  const C = window.__WP_CALL_TEST__;
  // (what goes wrong in the call is told the server: state.ts reportError)
  window.__wpCall.attach(m => made.errors.push(JSON.stringify(m)));
  C.relayStart({ path: 'https://elsewhere/', ticket: 'T1' });
  C.relayStart({ path: '/probe/ws' });
  eq('served: an offer it can make nothing of starts nothing', made.workers.length, 0);
  C.relayStart({ path: '/probe/ws', ticket: 'T1' });
  const start = made.workers[0].said[0];
  eq('served: the Worker is told where, on this server', start, {
    cmd: 'start',
    url: 'wss://wp.example/watch/probe/ws',
    ticket: 'T1'
  });
  w = world(made.texts[0]);
  w.cmd(start);
  w.open(w.last());
  w.run(30000, steady);
  s = w.take();
  eq('served: its program runs on its own', [s.relayN > 1400, s.relayP50, s.relayLost], [true, 30, 0]);

  const got = [];
  C.relayTake(x => got.push(x));
  made.workers[0].onmessage({ data: { id: made.workers[0].said[1].id, stats: s } });
  eq('served: a take gets the numbers', got, [s]);
  C.relayTake(x => got.push(x));
  C.relayStart({ path: '/probe/ws', ticket: 'T2' });
  eq('served: a new ticket goes to the same Worker', [made.workers.length, made.workers[0].said[3].ticket], [1, 'T2']);
  made.workers[0].onmessage({ data: { end: 'ticket', stats: { relayN: 7 } } });
  eq('served: when it ends, a row waiting on it goes out without', [got.length, got[1], made.ended], [2, null, 1]);
  C.relayTake(x => got.push(x));
  C.relayTake(x => got.push(x));
  eq('served: its last numbers go on the next row, once', got.slice(2), [{ relayN: 7 }, null]);
  eq('served: no errors', made.errors, []);
}

if (failures) {
  console.error(`${failures} FAILED`);
  process.exit(1);
}
console.log('all ok');
