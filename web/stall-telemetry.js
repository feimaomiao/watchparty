/* Stall telemetry — answers WHY a playback stall happened, which the server's SyncPlay
 * log structurally cannot (its Buffer request is fired on the HTML5 `waiting` event and
 * carries position only). Captures buffer depth + ingest rate at each stall and posts one
 * JSONL-bound record per stall to the watchparty server's /telemetry endpoint.
 * Loaded by chat-overlay.js ensureTelemetry(); runs on ALL playback, not just SyncPlay.
 * ES5 only — same constraint as chat-overlay.js. */
(function () {
  'use strict';

  // ---- pure helpers (node-tested in test-telemetry-logic.js) ----

  // Seconds of buffered media ahead of position t, from the TimeRanges-like `buffered`.
  // The 0.25 s start slack matches how browsers report a range that begins a keyframe
  // after the current position.
  function bufferAhead(buffered, t) {
    try {
      for (var i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= t + 0.25 && t < buffered.end(i)) {
          return Math.max(0, buffered.end(i) - t);
        }
      }
    } catch (e) {}
    return 0;
  }

  // Buffered-content seconds gained per wall second across the sample window. 1.0 means
  // the network exactly kept up with realtime; <1 means the buffer was draining.
  // Samples are {t: wall ms, pos: currentTime s, ahead: bufferAhead s}; pos+ahead is the
  // absolute buffered frontier, so the rate is immune to playback advancing.
  function ingestRate(samples) {
    if (!samples || samples.length < 2) return null;
    var a = samples[0], b = samples[samples.length - 1];
    var wall = (b.t - a.t) / 1000;
    if (wall <= 0) return null;
    return Math.round(((b.pos + b.ahead) - (a.pos + a.ahead)) / wall * 100) / 100;
  }

  // The convenience verdict; raw numbers ride along so a reader can overrule it.
  function classifyStall(ahead, rate) {
    if (ahead >= 2) return 'not-network';        // stalled WITH data in hand: decode/seek/render
    if (rate !== null && rate < 0.9) return 'network-starved';
    if (rate === null) return 'unknown';
    return 'transient';                          // buffer ran dry but ingest had been keeping up
  }

  // Stream URLs carry api_key — the query string must never leave the page.
  function stripQuery(src) {
    return String(src || '').split('?')[0].slice(0, 200);
  }

  function srcKind(src) {
    var s = String(src || '');
    if (s.indexOf('blob:') === 0) return 'mse-hls';      // hls.js / MSE (transcode or remux)
    if (/\.m3u8/.test(s)) return 'hls-native';
    if (s) return 'progressive';                          // DirectPlay <video src=…>
    return 'none';
  }

  var helpers = { bufferAhead: bufferAhead, ingestRate: ingestRate,
                  classifyStall: classifyStall, stripQuery: stripQuery, srcKind: srcKind };
  if (typeof module !== 'undefined' && module.exports) { module.exports = helpers; }
  if (typeof window === 'undefined') return;   // node import stops here
  window.__WP_TELEMETRY_TEST__ = helpers;

  if (window.__wpTelStarted) return;
  window.__wpTelStarted = true;

  var SAMPLE_MS = 1000;
  var RING_MAX = 30;           // ~30 s of pre-stall context
  var MAX_EVENTS = 40;         // per page load
  var MIN_GAP_MS = 1500;
  var SEEK_WINDOW_MS = 5000;   // a stall this soon after seeking gets sinceSeekMs stamped

  function ownScriptBase() {
    try {
      var s = document.currentScript;
      var src = (s && s.src) || '';
      if (!src) {
        var all = document.querySelectorAll('script[src]');
        for (var i = 0; i < all.length; i++) {
          if (/stall-telemetry\.js(\?|$)/.test(all[i].src)) { src = all[i].src; break; }
        }
      }
      return src ? src.replace(/\/[^\/]*(\?.*)?$/, '') : '';
    } catch (e) { return ''; }
  }
  var BASE = (window.__WATCHPARTY_BASE || ownScriptBase() || '').replace(/\/+$/, '');
  if (!BASE) return;   // nowhere to send — do nothing rather than guess an origin
  var URL_ = BASE + '/telemetry';

  var sent = 0, lastSentAt = 0;
  function post(rec) {
    var now = Date.now();
    if (sent >= MAX_EVENTS || now - lastSentAt < MIN_GAP_MS) return;
    sent++; lastSentAt = now;
    var body = JSON.stringify(rec);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(URL_, body)) return;
    } catch (e) {}
    try { fetch(URL_, { method: 'POST', body: body, keepalive: true }); } catch (e2) {}
  }

  function userName() {
    try {
      var a = window.ApiClient;
      if (a && a._currentUser && a._currentUser.Name) return a._currentUser.Name;
    } catch (e) {}
    try {
      var creds = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}');
      var srv = (creds.Servers || [])[0] || {};
      return srv.UserName || '';
    } catch (e2) { return ''; }
  }

  function itemTitle() {
    try {
      var md = navigator.mediaSession && navigator.mediaSession.metadata;
      return (md && md.title) ? String(md.title) : '';
    } catch (e) { return ''; }
  }

  function connInfo(rec) {
    try {
      var c = navigator.connection;
      if (!c) return;
      if (typeof c.downlink === 'number') rec.downlink = c.downlink;
      if (typeof c.rtt === 'number') rec.rtt = c.rtt;
      if (c.effectiveType) rec.effectiveType = String(c.effectiveType);
    } catch (e) {}
  }

  function baseRecord(type, v) {
    var rec = { type: type, ts: new Date().toISOString(), user: userName(),
                item: itemTitle(), src: stripQuery(v && v.currentSrc),
                srcKind: srcKind(v && v.currentSrc),
                pos: v ? Math.round(v.currentTime * 10) / 10 : 0 };
    connInfo(rec);
    return rec;
  }

  // ---- per-video tracking ----
  // Jellyfin web keeps at most one <video>; when the element is swapped (next episode,
  // quality change) the old one's listeners die with it and cur rebinds on the next tick.
  var cur = { v: null, samples: [], stall: null, lastSeekAt: 0 };

  function finishStall(recovered) {
    var st = cur.stall;
    if (!st) return;
    cur.stall = null;
    var rec = st.rec;
    rec.durationMs = Math.max(0, Date.now() - st.at);
    rec.recovered = !!recovered;
    post(rec);
  }

  function hook(v) {
    v.addEventListener('waiting', function () {
      if (cur.v !== v || cur.stall) return;
      var ahead = bufferAhead(v.buffered, v.currentTime);
      var rate = ingestRate(cur.samples);
      var rec = baseRecord('stall', v);
      rec.aheadAtStall = Math.round(ahead * 100) / 100;
      rec.ingestRate = rate;
      var sinceSeek = cur.lastSeekAt ? Date.now() - cur.lastSeekAt : null;
      rec.sinceSeekMs = (sinceSeek !== null && sinceSeek <= SEEK_WINDOW_MS) ? sinceSeek : null;
      rec.hint = classifyStall(ahead, rate);
      cur.stall = { at: Date.now(), rec: rec };
    });
    v.addEventListener('playing', function () {
      if (cur.v === v) finishStall(true);
    });
    v.addEventListener('seeking', function () {
      if (cur.v === v) cur.lastSeekAt = Date.now();
    });
    v.addEventListener('error', function () {
      if (cur.v !== v) return;
      var rec = baseRecord('error', v);
      var me = v.error;
      rec.errorCode = me && me.code ? me.code : 0;
      post(rec);
    });
  }

  function tick() {
    var v = document.querySelector('video');
    if (v !== cur.v) {
      finishStall(false);                        // old element died mid-stall
      cur.v = v; cur.samples = []; cur.lastSeekAt = 0;
      if (v && !v.dataset.wpTelHooked) { v.dataset.wpTelHooked = '1'; hook(v); }
    }
    if (!v || v.paused || cur.stall) return;      // sample only while playing normally —
                                                  // a stall must not pollute its own context
    cur.samples.push({ t: Date.now(), pos: v.currentTime,
                       ahead: bufferAhead(v.buffered, v.currentTime) });
    if (cur.samples.length > RING_MAX) cur.samples.shift();
  }

  function flush() { finishStall(false); }
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flush();
  });

  setInterval(tick, SAMPLE_MS);
})();
