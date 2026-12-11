/* Call: the relay probe (watchparty/call/relayprobe.py says why it exists).
 * A part of call.js, loaded by it when the server offers the probe (call-ok's `probe`, while
 * /admin has it on); it shares window.__wpCallApp (C) with it. ES5 only.
 *
 * While I'm in a call, a Worker sends voice-sized packets at a voice's pace over a WebSocket to
 * the server, which sends each straight back. Each time call.js reports a pair's stats (every
 * 30 s) it asks here first, and what came back since the last time, and how late, rides that
 * same call-stats row (relay*, calltel.py): the direct call and the relay, over the same seconds.
 * A Worker, so a busy page (the movie, the chat) can't make the link look slow. */
(function () {
  'use strict';
  var PROBE = {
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

  // One window's numbers. rtts: each returned packet's round trip in ms (any order).
  // w: {gapMs: the longest wait between two arrivals, lost: sent but never back, reopens}.
  function summarize(rtts, w, lateMs) {
    var s = rtts.slice().sort(function (a, b) {
      return a - b;
    });
    var n = s.length;
    var out = { relayN: n, relayGapMs: Math.round(w.gapMs || 0), relayLost: w.lost || 0, relayReopens: w.reopens || 0 };
    if (!n) return out;
    function pct(p) {
      return Math.round(s[Math.max(0, Math.ceil(p * n) - 1)]);
    }
    out.relayP50 = pct(0.5);
    out.relayP95 = pct(0.95);
    out.relayP99 = pct(0.99);
    out.relayMax = Math.round(s[n - 1]);
    var late = 0,
      limit = s[Math.max(0, Math.ceil(0.5 * n) - 1)] + lateMs;
    for (var i = n - 1; i >= 0 && s[i] > limit; i--) late++;
    out.relayLate = late;
    return out;
  }

  // The Worker's whole program: it is pasted into the Worker as text (relayStart, below), after
  // PROBE and summarize, so it may use nothing else from this file.
  // In: {cmd: 'start', url, ticket} / {cmd: 'take', id} / {cmd: 'stop'}.
  // Out: {id, stats} answering a take (stats null: asked too soon) / {end: why, stats} when it gives up.
  function probeWorker() {
    var ws = null,
      url = null,
      ticket = null,
      on = false;
    var seq = 0, // packets sent, ever (each carries its number and when it left)
      gotSeq = 0, // the last one that came back (TCP keeps the order)
      isOpen = false, // this socket: open (the ticket sent)? since when / asked for when
      since = 0,
      lastIn = 0, // when a packet last came back (kept across sockets: a reopen is a gap too)
      fails = 0; // sockets in a row that ended with nothing back
    // the window: what happened since the numbers were last taken
    var rtts = [],
      gap = 0,
      lost = 0,
      reopens = 0,
      windowAt = 0;
    var sendTimer = null,
      retryTimer = null;
    var buf = new ArrayBuffer(PROBE.bytes),
      view = new DataView(buf);
    function now() {
      return performance.now();
    }
    function open() {
      retryTimer = null;
      if (!on) return;
      var s;
      try {
        s = new WebSocket(url);
      } catch (e) {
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
        if (ws !== s || typeof ev.data === 'string' || ev.data.byteLength < 12) return;
        var t = now(),
          dv = new DataView(ev.data),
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
    function closed(ev) {
      ws = null;
      lost += seq - gotSeq;
      gotSeq = seq;
      if (!on) return;
      if (ev && ev.code === 4401) return end('ticket'); // the server doesn't know my ticket (it restarted)
      if (++fails > PROBE.giveUp) return end('unreachable');
      reopens++;
      retryTimer = setTimeout(open, PROBE.retryMs[Math.min(fails, PROBE.retryMs.length) - 1]);
    }
    function tick() {
      var s = ws,
        t = now();
      if (t - windowAt > PROBE.maxWindowMs) take(); // (nobody asks: don't pile up)
      if (!s) return;
      var silent = isOpen ? seq > gotSeq && t - Math.max(lastIn, since) > PROBE.quietMs : t - since > PROBE.openMs;
      if (silent) {
        // silent, or still not open: don't wait for the browser to notice (it can take minutes)
        s.onclose = null;
        try {
          s.close();
        } catch (e) {}
        closed(null);
        return;
      }
      if (!isOpen || s.readyState !== 1) return;
      if (s.bufferedAmount > PROBE.backlog * PROBE.bytes) {
        lost++; // the socket isn't taking them: this one is skipped
        return;
      }
      seq++;
      view.setUint32(0, seq);
      view.setFloat64(4, t);
      try {
        s.send(buf);
      } catch (e) {}
    }
    // The window's numbers, and a new window.
    function take() {
      var t = now();
      var out = summarize(rtts, { gapMs: Math.max(gap, t - lastIn), lost: lost, reopens: reopens }, PROBE.lateMs);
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
      var s = ws;
      ws = null;
      if (s) {
        s.onclose = null;
        try {
          s.close();
        } catch (e) {}
      }
    }
    function end(why) {
      var last = take();
      stop();
      postMessage({ end: why, stats: last });
    }
    onmessage = function (ev) {
      var m = ev.data || {};
      if (m.cmd === 'stop') return stop();
      if (m.cmd === 'take')
        return postMessage({ id: m.id, stats: on && now() - windowAt >= PROBE.minWindowMs ? take() : null });
      if (m.cmd !== 'start') return;
      url = m.url;
      ticket = m.ticket; // (already running: the next socket uses the new one)
      if (on) return;
      on = true;
      fails = 0;
      lastIn = windowAt = now();
      sendTimer = setInterval(tick, PROBE.everyMs);
      open();
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { PROBE: PROBE, summarize: summarize, probeWorker: probeWorker };
  }
  if (typeof window === 'undefined') return; // node import stops here

  var C = window.__wpCallApp;
  var log = C.log,
    own = C.own,
    reportError = C.reportError;
  var TAKE_WAIT_MS = 500; // a Worker that doesn't answer a take this soon: the row goes without
  var W = { worker: null, blob: null, asks: {}, askId: 0, last: null };

  // p: call-ok's `probe` ({path, ticket}). Again on every call-ok: a resume brings a new ticket.
  function relayStart(p) {
    if (!p || typeof p.ticket !== 'string' || !/^\/[\w\/.-]{1,64}$/.test(p.path || '')) return;
    // __wpBase is this server's origin, or a path on this origin ('/prefix'); the worker needs it whole
    var base = (window.__wpBase || '').replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) base = location.origin + base;
    if (!W.worker) {
      try {
        var src = 'var PROBE=' + JSON.stringify(PROBE) + ';var summarize=' + summarize + ';(' + probeWorker + ')();';
        W.blob = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
        W.worker = new Worker(W.blob);
      } catch (e) {
        reportError('relayprobe', e);
        relayStop();
        return;
      }
      W.last = null;
      W.worker.onmessage = function (ev) {
        var m = ev.data || {};
        if (m.id && own(W.asks, m.id)) W.asks[m.id](m.stats || null);
        if (m.end) {
          log('relay probe ended:', m.end);
          relayStop();
          W.last = m.stats || null; // its last numbers still go out, on the next row
        }
      };
      W.worker.onerror = function (e) {
        reportError('relayprobe', new Error((e && e.message) || 'worker'));
        relayStop();
      };
    }
    W.worker.postMessage({ cmd: 'start', url: base.replace(/^http/, 'ws') + p.path, ticket: p.ticket });
  }
  function relayStop() {
    if (W.worker) {
      try {
        W.worker.terminate();
      } catch (e) {}
    }
    if (W.blob) URL.revokeObjectURL(W.blob);
    W.worker = null;
    W.blob = null;
    W.last = null;
    for (var id in W.asks) if (own(W.asks, id)) W.asks[id](null); // (rows waiting on it go out without)
  }
  // The numbers since the last take, for the call-stats row call.js is about to send: cb(stats),
  // or cb(null) when the probe isn't running, was asked a moment ago, or doesn't answer.
  function relayTake(cb) {
    if (!W.worker) {
      var last = W.last;
      W.last = null;
      cb(last);
      return;
    }
    var id = 'a' + ++W.askId;
    var timer = setTimeout(function () {
      if (own(W.asks, id)) W.asks[id](null);
    }, TAKE_WAIT_MS);
    W.asks[id] = function (stats) {
      delete W.asks[id];
      clearTimeout(timer);
      cb(stats);
    };
    W.worker.postMessage({ cmd: 'take', id: id });
  }

  C.relayStart = relayStart;
  C.relayStop = relayStop;
  C.relayTake = relayTake;
  (C.parts = C.parts || {})['relayprobe'] = true;
})();
