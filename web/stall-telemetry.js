/* Stall telemetry — answers WHY a playback stall happened, which the server's SyncPlay
 * log structurally cannot (its Buffer request is fired on the HTML5 `waiting` event and
 * carries position only). Captures buffer depth + ingest rate at each stall and posts one
 * JSONL-bound record per stall to the watchparty server's /telemetry endpoint. Also posts
 * a continuous "sample" record every 20s (buffer depth, frontier delta-rate, dropped
 * frames) so delivery is visible BETWEEN stalls — the 08-26 party forensics had to infer
 * whole phases from stall snapshots alone. Loaded by chat-overlay.js ensureTelemetry();
 * runs on ALL playback, not just SyncPlay. ES5 only — same constraint as chat-overlay.js. */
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

  // Frontier gain per wall second between two emitted samples (NOT the 1s ring): keeps
  // measuring through pauses and stalls, where catch-up is exactly the signal. Negative
  // means the frontier regressed — a seek flushed buffered media.
  function deltaRate(prevT, prevFrontier, nowT, nowFrontier) {
    if (prevT == null || nowT == null) return null;
    var wall = (nowT - prevT) / 1000;
    if (wall <= 0) return null;
    return Math.round((nowFrontier - prevFrontier) / wall * 100) / 100;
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

  // "Series S01E02 Title" for episodes, plain Name otherwise — from a Sessions DTO item.
  function pad2(n) { n = Number(n); return (n < 10 ? '0' : '') + n; }
  function itemLabel(it) {
    if (!it) return '';
    var name = String(it.Name || '');
    if (it.SeriesName) {
      var se = (it.ParentIndexNumber != null && it.IndexNumber != null)
        ? 'S' + pad2(it.ParentIndexNumber) + 'E' + pad2(it.IndexNumber) + ' ' : '';
      return (String(it.SeriesName) + ' ' + se + name).replace(/\s+/g, ' ').trim();
    }
    return name;
  }

  // The movie <video>: the first one that is NOT ours. The chat panel carries its own videos
  // (call self-view and tiles) and is usually built before the player, so it comes first in
  // the DOM; in the Theater layout those videos sit in the floating .wp-float instead.
  // Identical copy in chat-overlay.js, stall-telemetry.js and abr-lite.js.
  function movieVideo(doc) {
    var vs = (doc || document).getElementsByTagName('video');
    for (var i = 0; i < vs.length; i++) {
      if (!(vs[i].closest && vs[i].closest('.wp-panel, .wp-float'))) return vs[i];
    }
    return null;
  }

  var helpers = { bufferAhead: bufferAhead, movieVideo: movieVideo, ingestRate: ingestRate, deltaRate: deltaRate,
                  classifyStall: classifyStall, stripQuery: stripQuery, srcKind: srcKind,
                  itemLabel: itemLabel };
  if (typeof module !== 'undefined' && module.exports) { module.exports = helpers; }
  if (typeof window === 'undefined') return;   // node import stops here
  window.__WP_TELEMETRY_TEST__ = helpers;

  if (window.__wpTelStarted) return;
  window.__wpTelStarted = true;

  var SAMPLE_MS = 1000;
  var RING_MAX = 30;           // ~30 s of pre-stall context
  var MAX_EVENTS = 40;         // stall/error records per page load
  var MIN_GAP_MS = 1500;
  var SEEK_WINDOW_MS = 5000;   // a stall this soon after seeking gets sinceSeekMs stamped
  var SAMPLE_EVERY_MS = 20000; // continuous delivery samples; own budget below
  var MAX_SAMPLES = 720;       // ~4h of samples per page load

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

  var sent = 0, lastSentAt = 0, samplesSent = 0;
  function send(rec) {
    var body = JSON.stringify(rec);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(URL_, body)) return;
    } catch (e) {}
    try { fetch(URL_, { method: 'POST', body: body, keepalive: true }); } catch (e2) {}
  }
  function post(rec) {                          // stall/error events: capped + spaced
    var now = Date.now();
    if (sent >= MAX_EVENTS || now - lastSentAt < MIN_GAP_MS) return;
    sent++; lastSentAt = now;
    send(rec);
  }
  function postSample(rec) {                    // periodic samples: own budget, self-paced
    if (samplesSent >= MAX_SAMPLES) return;
    samplesSent++;
    send(rec);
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

  function deviceId() {
    try {
      var a = window.ApiClient;
      if (a && typeof a.deviceId === 'function') return String(a.deviceId() || '').slice(0, 256);
    } catch (e) {}
    return '';
  }

  // Item name: mediaSession metadata when the client set it, else what Jellyfin's own
  // Sessions API says this device is playing, refreshed at most once a minute. (Every
  // sample row 08-26..09-03 carried item:"" — Chrome never had mediaSession metadata.)
  var itemCache = { name: '', at: 0, pending: false };
  function refreshItem() {
    var now = Date.now();
    if (itemCache.pending || now - itemCache.at < 60000) return;
    var a = window.ApiClient;
    if (!a || typeof a.getSessions !== 'function' || typeof a.deviceId !== 'function') return;
    itemCache.pending = true;
    function settle(name) { itemCache.pending = false; itemCache.at = Date.now(); itemCache.name = name; }
    try {
      var dev = a.deviceId();
      a.getSessions({ DeviceId: dev }).then(function (list) {
        list = Array.isArray(list) ? list : [];
        var s = null, i;
        for (i = 0; i < list.length; i++) {
          if (list[i] && list[i].DeviceId === dev && list[i].NowPlayingItem) { s = list[i]; break; }
        }
        if (!s) for (i = 0; i < list.length; i++) { if (list[i] && list[i].NowPlayingItem) { s = list[i]; break; } }
        settle(s ? itemLabel(s.NowPlayingItem) : '');
      }, function () { settle(itemCache.name); });
    } catch (e) { settle(itemCache.name); }
  }
  function itemTitle() {
    try {
      var md = navigator.mediaSession && navigator.mediaSession.metadata;
      if (md && md.title) return String(md.title);
    } catch (e) {}
    return itemCache.name;
  }

  // Latency probe: a tiny no-cors GET to this server's /healthz, timed in-page. It rides
  // the same path the media does, so it is the viewer's real round trip rather than
  // navigator.connection's coarse guess. The sample reports the min of the last three
  // probes (the first one pays for connection setup).
  var probeRing = [];
  function probeLatency(cb) {
    var t0 = Date.now(), done = false;
    function finish() { if (!done) { done = true; cb(); } }
    if (typeof fetch !== 'function') { finish(); return; }
    var ctrl = null;
    try { ctrl = (typeof AbortController === 'function') ? new AbortController() : null; } catch (e) {}
    var timer = setTimeout(function () { try { if (ctrl) ctrl.abort(); } catch (e) {} finish(); }, 5000);
    try {
      fetch(BASE + '/healthz?p=' + t0, { cache: 'no-store', mode: 'no-cors',
                                         signal: ctrl ? ctrl.signal : undefined })
        .then(function () {
          clearTimeout(timer);
          probeRing.push(Date.now() - t0);
          if (probeRing.length > 3) probeRing.shift();
          finish();
        }, function () { clearTimeout(timer); finish(); });
    } catch (e2) { clearTimeout(timer); finish(); }
  }
  function probeMs() { return probeRing.length ? Math.min.apply(null, probeRing) : null; }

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
                deviceId: deviceId(),   // joins this row to its dashboard session card
                item: itemTitle(), src: stripQuery(v && v.currentSrc),
                srcKind: srcKind(v && v.currentSrc),
                pos: v ? Math.round(v.currentTime * 10) / 10 : 0 };
    connInfo(rec);
    return rec;
  }

  // ---- per-video tracking ----
  // Jellyfin web keeps at most one <video>; when the element is swapped (next episode,
  // quality change) the old one's listeners die with it and cur rebinds on the next tick.
  var cur = { v: null, samples: [], stall: null, lastSeekAt: 0,
              lastSample: null, seekSinceSample: false, lastStallAt: 0, lastStallKind: '' };

  // Movie health for call.js, which sheds call quality before the movie has to (plan
  // 2026-09-27 Task 4). A plain snapshot, rewritten every tick and on stall edges; nothing in
  // this file ever reads it back, so a consumer can't disturb the telemetry.
  function publishHealth(v) {
    try {
      window.__wpPlayHealth = {
        ahead: v ? Math.round(bufferAhead(v.buffered, v.currentTime) * 100) / 100 : 0,
        ingestRate: ingestRate(cur.samples),
        stalled: !!cur.stall,
        stalledAt: cur.lastStallAt,
        // 'seek' for a stall that began within SEEK_WINDOW_MS of a seek (SyncPlay scrubs and
        // corrections seek everyone at once), else classifyStall's verdict.
        stallKind: cur.lastStallKind,
        playing: !!(v && !v.paused),
        t: Date.now()
      };
    } catch (e) {}
  }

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
      cur.lastStallAt = cur.stall.at;
      cur.lastStallKind = rec.sinceSeekMs !== null ? 'seek' : rec.hint;
      publishHealth(v);
    });
    v.addEventListener('playing', function () {
      if (cur.v === v) { finishStall(true); publishHealth(v); }
    });
    v.addEventListener('seeking', function () {
      if (cur.v === v) { cur.lastSeekAt = Date.now(); cur.seekSinceSample = true; }
    });
    v.addEventListener('error', function () {
      if (cur.v !== v) return;
      var rec = baseRecord('error', v);
      var me = v.error;
      rec.errorCode = me && me.code ? me.code : 0;
      post(rec);
    });
  }

  // Continuous delivery sample: one "sample" record every SAMPLE_EVERY_MS while a media
  // element exists — including paused (group waits) and mid-stall, where frontier growth
  // is exactly the recovery signal the stall records can't see. Fully idle screens
  // (paused, frontier parked, no seek) refresh the baseline but emit nothing.
  function maybeSample(v) {
    if (!v) return;
    var now = Date.now();
    var ls = cur.lastSample;
    if (ls && now - ls.t < SAMPLE_EVERY_MS) return;
    var ahead = bufferAhead(v.buffered, v.currentTime);
    var frontier = v.currentTime + ahead;
    var seeked = cur.seekSinceSample;
    cur.lastSample = { t: now, frontier: frontier };
    cur.seekSinceSample = false;
    if (srcKind(v.currentSrc) === 'none') return;
    if (v.paused && ls && !seeked && Math.abs(frontier - ls.frontier) < 0.5) return;
    var rec = baseRecord('sample', v);
    rec.ahead = Math.round(ahead * 100) / 100;
    rec.rate = ls ? deltaRate(ls.t, ls.frontier, now, frontier) : null;
    rec.sinceLastMs = ls ? now - ls.t : null;
    rec.paused = !!v.paused;
    rec.seeked = !!seeked;
    rec.readyState = v.readyState;
    rec.playbackRate = Math.round((v.playbackRate || 0) * 100) / 100;
    try {
      var q = v.getVideoPlaybackQuality && v.getVideoPlaybackQuality();
      if (q) { rec.droppedFrames = q.droppedVideoFrames; rec.totalFrames = q.totalVideoFrames; }
    } catch (e) {}
    // The buffer numbers above are already frozen; the probe just delays the POST ≤5 s.
    probeLatency(function () {
      var pm = probeMs();
      if (pm !== null) rec.probeMs = pm;
      postSample(rec);
    });
  }

  function tick() {
    var v = movieVideo();
    if (v !== cur.v) {
      finishStall(false);                        // old element died mid-stall
      cur.v = v; cur.samples = []; cur.lastSeekAt = 0; cur.lastStallAt = 0; cur.lastStallKind = '';
      cur.lastSample = null; cur.seekSinceSample = false;
      if (v && !v.dataset.wpTelHooked) { v.dataset.wpTelHooked = '1'; hook(v); }
    }
    if (v) refreshItem();                         // throttled inside (1/min)
    maybeSample(v);
    publishHealth(v);
    if (!v || v.paused || cur.stall) return;      // ring samples only while playing normally —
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
