/* Stall telemetry — answers WHY a playback stall happened, which the server's SyncPlay
 * log structurally cannot (its Buffer request is fired on the HTML5 `waiting` event and
 * carries position only). Captures buffer depth + ingest rate at each stall and posts one
 * JSONL-bound record per stall to the watchparty server's /telemetry endpoint. Also posts
 * a continuous "sample" record every 20s (buffer depth, frontier delta-rate, dropped
 * frames) so delivery is visible BETWEEN stalls — the 08-26 party forensics had to infer
 * whole phases from stall snapshots alone. Loaded by chat-overlay.js ensureTelemetry() and, on
 * the party room page, by room.js; runs on ALL playback, not just SyncPlay. In a room what jellyfin-web
 * can't tell it comes from window.__wpHost and 'wp-tel' events (see onTel).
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
    var a = samples[0],
      b = samples[samples.length - 1];
    var wall = (b.t - a.t) / 1000;
    if (wall <= 0) return null;
    return Math.round(((b.pos + b.ahead - (a.pos + a.ahead)) / wall) * 100) / 100;
  }

  // Frontier gain per wall second between two emitted samples (NOT the 1s ring): keeps
  // measuring through pauses and stalls, where catch-up is exactly the signal. Negative
  // means the frontier regressed — a seek flushed buffered media.
  function deltaRate(prevT, prevFrontier, nowT, nowFrontier) {
    if (prevT == null || nowT == null) return null;
    var wall = (nowT - prevT) / 1000;
    if (wall <= 0) return null;
    return Math.round(((nowFrontier - prevFrontier) / wall) * 100) / 100;
  }

  // The convenience verdict; raw numbers ride along so a reader can overrule it.
  function classifyStall(ahead, rate) {
    if (ahead >= 2) return 'not-network'; // stalled WITH data in hand: decode/seek/render
    if (rate !== null && rate < 0.9) return 'network-starved';
    if (rate === null) return 'unknown';
    return 'transient'; // buffer ran dry but ingest had been keeping up
  }

  // A new item is still starting: the SyncPlay queue changed / a stream (re)started (traceAt)
  // or the element began loading a new src (loadAt), and it hasn't played SETTLE_MS since that
  // load. Capped at MAX_MS so a real outage at startup still counts eventually. Jellyfin REUSES
  // the <video> across episodes, so without this the new item's first stall inherited the old
  // item's ingest history and read as 'network-starved' (call.js then shed every camera at
  // every episode change; telemetry 2026-10-05 22:51, 22:54, 23:16).
  var STARTUP_SETTLE_MS = 8000,
    STARTUP_MAX_MS = 60000;
  function inStartup(now, loadAt, playedAt, traceAt) {
    var fresh = function (t) {
      return !!t && now - t >= 0 && now - t < STARTUP_MAX_MS;
    };
    if (fresh(traceAt) && !(playedAt > traceAt && now - playedAt >= STARTUP_SETTLE_MS)) return true;
    if (!fresh(loadAt)) return false;
    return !(playedAt >= loadAt) || now - playedAt < STARTUP_SETTLE_MS;
  }

  // Stream URLs carry api_key — the query string must never leave the page.
  function stripQuery(src) {
    return String(src || '')
      .split('?')[0]
      .slice(0, 200);
  }

  // isCopy(src): is this blob: a party copy (local-copy.js) rather than hls.js's MediaSource? A copy
  // plays the whole file from disk; counted as 'mse-hls' it read as a 1400 s HLS buffer (2026-10-27).
  function srcKind(src, isCopy) {
    var s = String(src || '');
    if (s.indexOf('blob:') === 0) return isCopy && isCopy(s) ? 'copy' : 'mse-hls'; // else hls.js / MSE (transcode or remux)
    if (/\.m3u8/.test(s)) return 'hls-native';
    if (s) return 'progressive'; // DirectPlay <video src=…>
    return 'none';
  }

  // "Series S01E02 Title" for episodes, plain Name otherwise — from a Sessions DTO item.
  function pad2(n) {
    n = Number(n);
    return (n < 10 ? '0' : '') + n;
  }
  function itemLabel(it) {
    if (!it) return '';
    var name = String(it.Name || '');
    if (it.SeriesName) {
      var se =
        it.ParentIndexNumber != null && it.IndexNumber != null
          ? 'S' + pad2(it.ParentIndexNumber) + 'E' + pad2(it.IndexNumber) + ' '
          : '';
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

  // ---- startup trace helpers ----
  // Where an item change spends its time, per viewer: one "startup" record from the trigger
  // (SyncPlay NextItem / NewPlaylist, or a PlaybackInfo request when solo) until the item
  // plays. Requests come from Resource Timing (passive: nothing of Jellyfin's is wrapped).
  // A request URL as a short, id-free path: no origin, no query (api_key), ids -> ":id".
  function normPath(url) {
    var p = String(url || '')
      .split('?')[0]
      .replace(/^[a-z]+:\/\/[^\/]*/i, '');
    p = p.replace(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi, ':id');
    return p.slice(0, 60);
  }
  // The mark a request stands for, '' for a request worth listing but unnamed, null for noise.
  var RES_RULES = [
    [/\/PlaybackInfo$/i, 'pbinfo'],
    [/\/SyncPlay\/Ready$/i, 'ready'],
    [/\/SyncPlay\/Buffering$/i, 'buffer'],
    [/\/Sessions\/Playing\/Stopped$/i, 'stopped'],
    [/\/Sessions\/Playing\/Progress$/i, null],
    [/\/Sessions\/Playing$/i, 'started'],
    [/\/Videos\/ActiveEncodings/i, 'encdel'],
    [/\/master\.m3u8$/i, 'master'],
    [/\/main\.m3u8$/i, 'main'],
    [/\/hls1\/.*\/-?\d+\.(mp4|m4s|ts)$/i, 'seg'],
    [/\/Videos\/:id\/stream(\.\w+)?$/i, 'stream'],
    [/\/MediaSegments\//i, 'mseg'],
    [/\/Intros$/i, 'intros'],
    [/\/Subtitles\//i, 'subs'],
    [/\/Images\//i, null],
    [/\/(telemetry|healthz)$/i, null],
    [/^\/web\//i, null] // jellyfin-web's own static chunks
  ];
  function resMark(path) {
    for (var i = 0; i < RES_RULES.length; i++) if (RES_RULES[i][0].test(path)) return RES_RULES[i][1];
    return '';
  }
  // First occurrence wins: "when did this FIRST happen" is the question.
  function addMark(marks, name, ms) {
    if (!(name in marks) && ms >= 0 && ms === ms) marks[name] = Math.round(ms);
    return marks;
  }
  var TRACE_MAX_MS = 60000;
  // Solo: done once playing. SyncPlay: done once this viewer said Ready AND played after the
  // group's Unpause. A group that never starts (a wedge) posts at the 60 s cap. A party room's load
  // into a paused room (held) won't play until someone presses play: it's over once it could.
  function traceDone(tr, nowMs) {
    if (nowMs - tr.t0 > TRACE_MAX_MS) return 'timeout';
    var m = tr.marks;
    if (tr.held && 'vcan' in m) return 'paused';
    if (tr.syncplay ? 'ready_e' in m && 'vplay_u' in m : 'vplay' in m) return 'done';
    return '';
  }
  function resString(list) {
    var out = '';
    for (var i = 0; i < list.length; i++) {
      var piece = list[i].p + '@' + list[i].s + '+' + list[i].d;
      if (out.length + piece.length + 1 > 1800) break;
      out += (out ? ';' : '') + piece;
    }
    return out;
  }

  // Not the player's: jellyfin-web asks PlaybackInfo by XHR (local-copy.js rewrites it there), while
  // local-copy.js plans the copy ahead with fetch() -- which started a trace that no playback ever
  // finished: a 60 s 'timeout' after every episode played from a copy (2026-10-27, 10 of them).
  function ownRequest(mark, initiatorType) {
    return mark === 'pbinfo' && initiatorType === 'fetch';
  }
  // A 'waiting' this short nobody saw: the item change itself (0-1 ms, 'waiting' just before the
  // next loadstart), the last frames of an episode (77-253 ms) and decoder blips on a copy (5-42 ms);
  // telemetry 2026-10-20..27. Each still spent one of the page's MAX_EVENTS.
  var STALL_MIN_MS = 300;
  // The buffer already holds the rest of the item: nothing is left to fetch, so ingest 0 there
  // is not a drain (call.js). Half a second of slack for a duration that rounds past the last frame.
  function reachesEnd(pos, ahead, duration) {
    return isFinite(duration) && duration > 0 && pos + ahead >= duration - 0.5;
  }
  function stallWorthPosting(durationMs) {
    return durationMs >= STALL_MIN_MS;
  }
  // What the viewer was doing when the stall began. 'startup' rows are the item's first buffering
  // (77 of 255 stalls 10-06..10-30 began < 2 s after the load, 75 of them hint 'unknown').
  function stallPhase(sinceSeekMs, isStarting) {
    return sinceSeekMs !== null ? 'seek' : isStarting ? 'startup' : 'play';
  }
  // The buffer at the playhead: how many ranges, and the hole (s) between the playhead and the range
  // bufferAhead counted (it takes one starting up to 0.25 s later), null when none holds it. A
  // 'not-network' stall "with 5 s in hand" can be a playhead parked at such a gap.
  function bufferShape(buffered, t) {
    var out = { ranges: 0, gapAhead: null };
    try {
      out.ranges = buffered.length;
      for (var i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= t + 0.25 && t < buffered.end(i)) {
          out.gapAhead = Math.round(Math.max(0, buffered.start(i) - t) * 1000) / 1000;
          break;
        }
      }
    } catch (e) {}
    return out;
  }

  // The connection a request to this server went on, from its Resource Timing entry: 'n' a new one
  // had to be opened, 'r' the one already there was reused, '' the entry doesn't say. A probe goes out
  // every sample, so a viewer whose browser keeps dropping its connections (Chrome closes every
  // HTTP/2 one when the OS reports a network change) shows as a run of 'n' where others show 'r'.
  // (local-copy.js has a copy for its download cuts: keep them the same.)
  function connKind(entry) {
    if (!entry || !(entry.connectEnd > 0)) return '';
    return entry.connectEnd > entry.connectStart ? 'n' : 'r';
  }

  var helpers = {
    bufferAhead: bufferAhead,
    movieVideo: movieVideo,
    ingestRate: ingestRate,
    deltaRate: deltaRate,
    connKind: connKind,
    classifyStall: classifyStall,
    stripQuery: stripQuery,
    srcKind: srcKind,
    ownRequest: ownRequest,
    stallWorthPosting: stallWorthPosting,
    reachesEnd: reachesEnd,
    itemLabel: itemLabel,
    normPath: normPath,
    resMark: resMark,
    addMark: addMark,
    traceDone: traceDone,
    resString: resString,
    inStartup: inStartup,
    stallPhase: stallPhase,
    bufferShape: bufferShape
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = helpers;
  }
  if (typeof window === 'undefined') return; // node import stops here
  window.__WP_TELEMETRY_TEST__ = helpers;

  if (window.__wpTelStarted) return;
  window.__wpTelStarted = true;

  var SAMPLE_MS = 1000;
  var RING_MAX = 30; // ~30 s of pre-stall context
  var MAX_EVENTS = 40; // stall/error records per page load
  var MIN_GAP_MS = 1500;
  var SEEK_WINDOW_MS = 5000; // a stall this soon after seeking gets sinceSeekMs stamped
  var SAMPLE_EVERY_MS = 20000; // continuous delivery samples; own budget below
  var MAX_SAMPLES = 720; // ~4h of samples per page load

  function ownScriptBase() {
    try {
      var s = document.currentScript;
      var src = (s && s.src) || '';
      if (!src) {
        var all = document.querySelectorAll('script[src]');
        for (var i = 0; i < all.length; i++) {
          if (/stall-telemetry\.js(\?|$)/.test(all[i].src)) {
            src = all[i].src;
            break;
          }
        }
      }
      return src ? src.replace(/\/[^\/]*(\?.*)?$/, '') : '';
    } catch (e) {
      return '';
    }
  }
  var BASE = (window.__WATCHPARTY_BASE || ownScriptBase() || '').replace(/\/+$/, '');
  if (!BASE) return; // nowhere to send — do nothing rather than guess an origin
  var URL_ = BASE + '/telemetry';

  var sent = 0,
    lastSentAt = 0,
    samplesSent = 0;
  function send(rec) {
    var body = JSON.stringify(rec);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(URL_, body)) return;
    } catch (e) {}
    try {
      fetch(URL_, { method: 'POST', body: body, keepalive: true });
    } catch (e2) {}
  }
  function post(rec) {
    // stall/error events: capped + spaced
    var now = Date.now();
    if (sent >= MAX_EVENTS || now - lastSentAt < MIN_GAP_MS) return;
    sent++;
    lastSentAt = now;
    send(rec);
  }
  function postSample(rec) {
    // periodic samples: own budget, self-paced
    if (samplesSent >= MAX_SAMPLES) return;
    samplesSent++;
    send(rec);
  }

  // The party room page (window.__wpHost, kind 'room'), read at call time; null on any other page.
  function roomHost() {
    try {
      var h = window.__wpHost;
      return h && h.kind === 'room' ? h : null;
    } catch (e) {
      return null;
    }
  }

  function userName() {
    var room = roomHost();
    if (room) {
      try {
        return String(room.user() || '');
      } catch (e0) {
        return '';
      }
    } // (no ApiClient there)
    try {
      var a = window.ApiClient;
      if (a && a._currentUser && a._currentUser.Name) return a._currentUser.Name;
    } catch (e) {}
    try {
      var creds = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}');
      var srv = (creds.Servers || [])[0] || {};
      return srv.UserName || '';
    } catch (e2) {
      return '';
    }
  }

  function deviceId() {
    try {
      var room = roomHost(),
        a = room ? room.apiClient() : window.ApiClient;
      if (a && typeof a.deviceId === 'function') return String(a.deviceId() || '').slice(0, 256);
    } catch (e) {}
    return '';
  }

  // Item name: mediaSession metadata when the client set it; else the patched player's own
  // playbackManager (window.__jfPM, no network); else what Jellyfin's Sessions API says this
  // device is playing, at most once a minute -- only without __jfPM: a playing session in
  // /Sessions is ~670 KB to build (2026-09-28). (Every sample row 08-26..09-03 carried item:""
  // -- Chrome never had mediaSession metadata.)
  var itemCache = { name: '', at: 0, pending: false };
  function localItem() {
    var pm = window.__jfPM;
    if (!pm) return null;
    try {
      var it = pm.currentItem(pm.getCurrentPlayer());
      return it ? itemLabel(it) : null;
    } catch (e) {
      return null;
    }
  }
  // The page this runs in (window.__wpHost, see chat-overlay.js), read at call time: its party and
  // what's on (undefined: it can't tell). None: neither.
  function hostNowItem() {
    try {
      var h = window.__wpHost;
      return h ? h.nowItem() : undefined;
    } catch (e) {
      return null;
    }
  }
  function inParty() {
    try {
      var h = window.__wpHost;
      return !!(h && h.group());
    } catch (e) {
      return false;
    }
  }
  function refreshItem() {
    var now = Date.now();
    if (window.__jfPM) {
      var local = localItem();
      if (local !== null) {
        itemCache.name = local;
        itemCache.at = now;
      }
      return;
    }
    var it = hostNowItem();
    if (it !== undefined) {
      // the page knows (local-copy.js, the room): no /Sessions (~670 KB a poll)
      if (it) {
        itemCache.name = itemLabel(it);
        itemCache.at = now;
      }
      return;
    }
    if (itemCache.pending || now - itemCache.at < 60000) return;
    var a = window.ApiClient;
    if (!a || typeof a.getSessions !== 'function' || typeof a.deviceId !== 'function') return;
    itemCache.pending = true;
    function settle(name) {
      itemCache.pending = false;
      itemCache.at = Date.now();
      itemCache.name = name;
    }
    try {
      var dev = a.deviceId();
      a.getSessions({ DeviceId: dev }).then(
        function (list) {
          list = Array.isArray(list) ? list : [];
          var s = null,
            i;
          for (i = 0; i < list.length; i++) {
            if (list[i] && list[i].DeviceId === dev && list[i].NowPlayingItem) {
              s = list[i];
              break;
            }
          }
          if (!s)
            for (i = 0; i < list.length; i++) {
              if (list[i] && list[i].NowPlayingItem) {
                s = list[i];
                break;
              }
            }
          settle(s ? itemLabel(s.NowPlayingItem) : '');
        },
        function () {
          settle(itemCache.name);
        }
      );
    } catch (e) {
      settle(itemCache.name);
    }
  }
  function itemTitle() {
    try {
      // (the room's session carries the bare Name: its nowItem makes the "Series S01E02 Title" label)
      var md = !roomHost() && navigator.mediaSession && navigator.mediaSession.metadata;
      if (md && md.title) return String(md.title);
    } catch (e) {}
    return itemCache.name;
  }

  // Latency probe: a tiny no-cors GET to this server's /healthz, timed in-page. It rides
  // the same path the media does, so it is the viewer's real round trip rather than
  // navigator.connection's coarse guess. The sample reports the min of the last three
  // probes (the first one pays for connection setup).
  // The probe's Resource Timing entry also says which connection it rode (connKind; the server
  // sends Timing-Allow-Origin so the Jellyfin page may read it): probeConn, '' when unknown.
  var probeRing = [],
    probeConn = '';
  function probeLatency(cb) {
    var t0 = Date.now(),
      done = false,
      po = null,
      answered = false,
      url = BASE + '/healthz?p=' + t0,
      abs = url;
    function finish() {
      if (!done) {
        done = true;
        try {
          if (po) po.disconnect();
        } catch (e) {}
        cb();
      }
    }
    if (typeof fetch !== 'function') {
      finish();
      return;
    }
    probeConn = '';
    try {
      abs = new URL(url, location.href).href;
      po = new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (en) {
          if (en.name === abs) {
            probeConn = connKind(en);
            if (answered) finish();
          }
        });
      });
      po.observe({ type: 'resource' });
    } catch (e0) {
      po = null;
    }
    var ctrl = null;
    try {
      ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    } catch (e) {}
    var timer = setTimeout(function () {
      try {
        if (ctrl) ctrl.abort();
      } catch (e) {}
      finish();
    }, 5000);
    try {
      fetch(url, { cache: 'no-store', mode: 'no-cors', signal: ctrl ? ctrl.signal : undefined }).then(
        function () {
          clearTimeout(timer);
          probeRing.push(Date.now() - t0);
          if (probeRing.length > 3) probeRing.shift();
          answered = true;
          if (probeConn || !po) finish();
          else setTimeout(finish, 300); // (the entry follows the answer by a moment)
        },
        function () {
          clearTimeout(timer);
          finish();
        }
      );
    } catch (e2) {
      clearTimeout(timer);
      finish();
    }
  }
  function probeMs() {
    return probeRing.length ? Math.min.apply(null, probeRing) : null;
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

  function isCopy(src) {
    try {
      var lc = window.__wpLocalCopy;
      return !!(lc && lc.isCopyUrl && lc.isCopyUrl(src));
    } catch (e) {
      return false;
    }
  }
  // What the page says this <video> is when its src can't ({kind, hereS, end}; only the room defines
  // source, for a movie in pieces: hls.js on a blob, whose buffer and duration say nothing of the disk
  // behind them), else null.
  function hostSource(v) {
    try {
      var h = window.__wpHost;
      return v && h && h.source ? h.source(v) : null;
    } catch (e) {
      return null;
    }
  }
  function kindOf(v) {
    var s = hostSource(v);
    return s ? s.kind : srcKind(v && v.currentSrc, isCopy);
  }

  function baseRecord(type, v) {
    if (roomHost()) refreshItem(); // (a copy can start inside the 1 s tick that names the item)
    var rec = {
      type: type,
      ts: new Date().toISOString(),
      user: userName(),
      deviceId: deviceId(), // joins this row to its dashboard session card
      item: itemTitle(),
      src: stripQuery(v && v.currentSrc),
      srcKind: kindOf(v),
      pos: v ? Math.round(v.currentTime * 10) / 10 : 0,
      hidden: !!document.hidden
    };
    var hs = hostSource(v);
    if (hs) rec.hereS = hs.hereS;
    connInfo(rec);
    return rec;
  }

  // ---- per-video tracking ----
  // Jellyfin web keeps at most one <video>; when the element is swapped (next episode,
  // quality change) the old one's listeners die with it and cur rebinds on the next tick.
  var cur = {
    v: null,
    samples: [],
    stall: null,
    lastSeekAt: 0,
    lastSample: null,
    seekSinceSample: false,
    lastStallAt: 0,
    lastStallKind: '',
    loadAt: 0,
    playedAt: 0
  };
  function starting(now) {
    return inStartup(now, cur.loadAt, cur.playedAt, trace ? trace.wall : 0);
  }
  // The SyncPlay group's last state (the socket's StateUpdate, see onSocketMessage), '' outside one.
  var groupState = '';
  function framesOf(v) {
    try {
      var q = v.getVideoPlaybackQuality && v.getVideoPlaybackQuality();
      return q ? q.totalVideoFrames : null;
    } catch (e) {
      return null;
    }
  }
  // A new src on the same element (next episode, quality change, abr-lite restart): its ingest
  // history, stall verdict, last sample, seek and item name belong to the old stream -- as on an
  // element swap (tick). The first sample after an episode change used to compute its rate
  // across the two streams (-134x), and the old item's name rode the new one's first minute.
  function newLoad() {
    cur.samples = [];
    cur.lastStallAt = 0;
    cur.lastStallKind = '';
    cur.lastSample = null;
    cur.seekSinceSample = false;
    cur.lastSeekAt = 0;
    cur.loadAt = Date.now();
    cur.playedAt = 0;
    itemCache.name = '';
    itemCache.at = 0;
  }

  // Movie health for call.js, which sheds call quality before the movie has to (plan
  // 2026-09-27 Task 4). A plain snapshot, rewritten every tick and on stall edges; nothing in
  // this file ever reads it back, so a consumer can't disturb the telemetry.
  function publishHealth(v) {
    try {
      var ahead = v ? bufferAhead(v.buffered, v.currentTime) : 0,
        hs = hostSource(v);
      window.__wpPlayHealth = {
        ahead: Math.round(ahead * 100) / 100,
        // call.js: nothing left to fetch (a movie still converting: its duration ends where that has got to)
        toEnd: !!v && reachesEnd(v.currentTime, ahead, hs && hs.end > 0 ? hs.end : v.duration),
        ingestRate: ingestRate(cur.samples),
        stalled: !!cur.stall,
        stalledAt: cur.lastStallAt,
        // 'seek' for a stall that began within SEEK_WINDOW_MS of a seek (SyncPlay scrubs and
        // corrections seek everyone at once), else classifyStall's verdict.
        stallKind: cur.lastStallKind,
        starting: starting(Date.now()), // call.js: an item starting up is not a network verdict
        playing: !!(v && !v.paused),
        srcKind: kindOf(v), // call.js reads DirectPlay's buffer differently
        t: Date.now()
      };
      if (hs) window.__wpPlayHealth.hereS = hs.hereS; // call.js: what's on disk, past the 60 s buffer
    } catch (e) {}
  }

  // endedBy: 'playing' (recovered), 'loadstart' (a new src), 'swap' (the element went away),
  // 'hidden' / 'pagehide'. The rest says whether the stall was a freeze at all: the time spent
  // paused inside it (it stays open until 'playing'), how far the playhead and the frames moved,
  // and what had arrived by the end (the 10-23 / 10-26 stalls: 95-230 s with 4-10 s in hand).
  function finishStall(recovered, endedBy) {
    var st = cur.stall;
    if (!st) return;
    cur.stall = null;
    var rec = st.rec,
      now = Date.now(),
      v = st.v;
    rec.durationMs = Math.max(0, now - st.at);
    rec.recovered = !!recovered;
    rec.endedBy = endedBy;
    rec.pausedMs = st.pausedMs + (st.pausedAt ? now - st.pausedAt : 0);
    if (st.groupStates.length) rec.groupStates = st.groupStates.join('>');
    try {
      rec.posMoved = Math.round((v.currentTime - st.pos) * 100) / 100;
      rec.aheadAtEnd = Math.round(bufferAhead(v.buffered, v.currentTime) * 100) / 100;
      var f = framesOf(v);
      if (f !== null && st.frames !== null) rec.framesDuring = f - st.frames;
    } catch (e) {}
    if (stallWorthPosting(rec.durationMs)) post(rec);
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
      rec.sinceSeekMs = sinceSeek !== null && sinceSeek <= SEEK_WINDOW_MS ? sinceSeek : null;
      rec.hint = classifyStall(ahead, rate);
      if (cur.loadAt) rec.sinceLoadMs = Date.now() - cur.loadAt;
      var now = Date.now();
      rec.phase = stallPhase(rec.sinceSeekMs, starting(now));
      var shape = bufferShape(v.buffered, v.currentTime);
      rec.ranges = shape.ranges;
      if (shape.gapAhead !== null) rec.gapAhead = shape.gapAhead;
      rec.readyState = v.readyState;
      rec.networkState = v.networkState;
      if (groupState && inParty()) rec.groupState = groupState;
      cur.stall = {
        at: now,
        rec: rec,
        v: v,
        pos: v.currentTime,
        frames: framesOf(v),
        pausedMs: 0,
        pausedAt: 0,
        groupStates: []
      };
      cur.lastStallAt = now;
      cur.lastStallKind = rec.phase === 'play' ? rec.hint : rec.phase;
      publishHealth(v);
    });
    v.addEventListener('pause', function () {
      if (cur.v === v && cur.stall && !cur.stall.pausedAt) cur.stall.pausedAt = Date.now();
    });
    v.addEventListener('play', function () {
      var st = cur.stall;
      if (cur.v === v && st && st.pausedAt) {
        st.pausedMs += Date.now() - st.pausedAt;
        st.pausedAt = 0;
      }
    });
    v.addEventListener('playing', function () {
      if (cur.v !== v) return;
      if (!cur.playedAt) cur.playedAt = Date.now();
      finishStall(true, 'playing');
      publishHealth(v);
    });
    v.addEventListener('loadstart', function () {
      if (cur.v === v) {
        finishStall(false, 'loadstart');
        newLoad();
        publishHealth(v);
      }
    });
    v.addEventListener('seeking', function () {
      if (cur.v !== v) return;
      cur.lastSeekAt = Date.now();
      cur.seekSinceSample = true;
      // the ring's frontier is pos+ahead: across a backward seek past what's buffered behind the
      // playhead it read about -12x for the next 30 s, and call.js shed every member's call
      // video and audio for a SyncPlay rewind (review 2026-10-10). Ingest restarts from here.
      cur.samples = [];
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
    if (kindOf(v) === 'none') return;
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
      if (q) {
        rec.droppedFrames = q.droppedVideoFrames;
        rec.totalFrames = q.totalVideoFrames;
      }
    } catch (e) {}
    // The buffer numbers above are already frozen; the probe just delays the POST ≤5 s.
    probeLatency(function () {
      var pm = probeMs();
      if (pm !== null) rec.probeMs = pm;
      if (probeConn) rec.probeConn = probeConn;
      postSample(rec);
    });
  }

  function tick() {
    var v = movieVideo();
    if (v !== cur.v) {
      finishStall(false, 'swap'); // old element died mid-stall
      cur.v = v;
      cur.samples = [];
      cur.lastSeekAt = 0;
      cur.lastStallAt = 0;
      cur.lastStallKind = '';
      cur.lastSample = null;
      cur.seekSinceSample = false;
      cur.loadAt = v ? Date.now() : 0;
      cur.playedAt = v && !v.paused ? Date.now() : 0;
      if (v && !v.dataset.wpTelHooked) {
        v.dataset.wpTelHooked = '1';
        hook(v);
      }
    }
    if (v) refreshItem(); // throttled inside (1/min)
    maybeSample(v);
    publishHealth(v);
    if (!v || v.paused || cur.stall) return; // ring samples only while playing normally —
    // a stall must not pollute its own context
    cur.samples.push({ t: Date.now(), pos: v.currentTime, ahead: bufferAhead(v.buffered, v.currentTime) });
    if (cur.samples.length > RING_MAX) cur.samples.shift();
  }

  // ---- startup trace (see the helpers) ----
  var trace = null,
    tracesSent = 0,
    TRACE_MAX = 30,
    RES_LIST_MAX = 40;
  function perfNow() {
    try {
      return performance.now();
    } catch (e) {
      return Date.now();
    }
  }
  function startTrace(trigger, syncplay, t0) {
    if (trace) finishTrace('superseded');
    trace = {
      t0: t0,
      wall: Date.now(),
      trigger: trigger,
      syncplay: !!syncplay,
      marks: {},
      res: [],
      unpaused: false,
      segs: 0,
      hidden0: !!document.hidden
    };
  }
  function mark(name, tAbs) {
    if (!trace || tAbs < trace.t0 - 50) return;
    addMark(trace.marks, name, Math.max(0, tAbs - trace.t0));
  }
  function finishTrace(reason) {
    var tr = trace;
    trace = null;
    if (!tr || tracesSent >= TRACE_MAX) return;
    tracesSent++;
    var rec = baseRecord('startup', movieVideo());
    rec.trigger = tr.trigger;
    rec.syncplay = tr.syncplay;
    rec.reason = reason;
    rec.startHidden = tr.hidden0;
    rec.durationMs = Math.round(perfNow() - tr.t0);
    rec.marks = tr.marks;
    rec.res = resString(tr.res);
    send(rec);
  }
  function onResource(e) {
    var path = normPath(e.name),
      m = resMark(path),
      room = roomHost();
    // A room asks PlaybackInfo by fetch too, as its local-copy.js does, so no request starts a trace
    // there (the room says when: 'trace'), and one seen during a trace is a mark like any other.
    if (m === null || e.initiatorType === 'img' || (!room && ownRequest(m, e.initiatorType))) return;
    if (!trace && m === 'pbinfo' && !room) startTrace('pbinfo', inParty(), e.startTime);
    if (!trace || e.startTime < trace.t0 - 50) return;
    if (m) {
      mark(m + '_s', e.startTime);
      mark(m + '_e', e.responseEnd || e.startTime);
    }
    if (m === 'seg' && ++trace.segs > 3) return; // the first few segments tell the story
    if (trace.res.length < RES_LIST_MAX) {
      trace.res.push({
        p: m || path,
        s: Math.round(e.startTime - trace.t0),
        d: Math.round((e.responseEnd || e.startTime) - e.startTime)
      });
    }
  }
  try {
    var po = new PerformanceObserver(function (list) {
      var es = list.getEntries();
      for (var i = 0; i < es.length; i++) {
        try {
          onResource(es[i]);
        } catch (e) {}
      }
    });
    try {
      po.observe({ type: 'resource' });
    } catch (e1) {
      po.observe({ entryTypes: ['resource'] });
    }
  } catch (e) {}
  // The Jellyfin socket: SyncPlay's queue change starts the clock; the group's state changes
  // and Unpause land as marks. A second listener only — Jellyfin's own handler is untouched.
  var QUEUE_REASONS = { NextItem: 1, PreviousItem: 1, NewPlaylist: 1, SetCurrentItem: 1 };
  function onSocketMessage(ev) {
    var t = perfNow(),
      msg = null;
    try {
      msg = JSON.parse(ev.data);
    } catch (e) {
      return;
    }
    if (!msg || !msg.Data) return;
    if (msg.MessageType === 'SyncPlayGroupUpdate') {
      var d = msg.Data,
        inner = d.Data || {};
      if (d.Type === 'PlayQueue' && QUEUE_REASONS[inner.Reason]) startTrace(inner.Reason, true, t);
      else if (d.Type === 'StateUpdate' && inner.State) {
        groupState = String(inner.State).toLowerCase().slice(0, 12);
        mark('st_' + groupState, t);
        if (cur.stall && cur.stall.groupStates.length < 6) cur.stall.groupStates.push(groupState);
      }
    } else if (msg.MessageType === 'SyncPlayCommand' && msg.Data.Command === 'Unpause' && trace && !trace.unpaused) {
      trace.unpaused = true;
      mark('unpause', t);
    }
  }
  function hookSocket() {
    try {
      var a = window.ApiClient,
        ws = a && a._webSocket;
      if (ws && !ws.__wpTrHooked) {
        ws.__wpTrHooked = true;
        ws.addEventListener('message', onSocketMessage);
      }
    } catch (e) {}
  }
  function hookTraceVideo(v) {
    function on(evName, markName) {
      v.addEventListener(evName, function () {
        mark(markName, perfNow());
      });
    }
    on('loadstart', 'vload');
    on('loadedmetadata', 'vmeta');
    on('canplay', 'vcan');
    on('waiting', 'vwait');
    v.addEventListener('playing', function () {
      var t = perfNow();
      mark('vplay', t);
      if (trace && trace.unpaused) mark('vplay_u', t);
    });
  }
  function traceTick() {
    hookSocket();
    var v = movieVideo();
    if (v && !v.dataset.wpTrHooked) {
      v.dataset.wpTrHooked = '1';
      hookTraceVideo(v);
    }
    if (trace) {
      var r = traceDone(trace, perfNow());
      if (r) finishTrace(r);
    }
  }
  setInterval(traceTick, 250);
  // What only the party room knows (room.js tel(): a 'wp-tel' event on window, {op, trigger, t}):
  //   bind   its <video> was added or removed: hooked now (a tick can be 1 s off, past its loadstart)
  //   trace  a load began (trigger room-item | room-reload). Never a SyncPlay trace: nothing there
  //          sends SyncPlay's marks, so it's done on 'playing'
  //   ready  it sent tl-ready (a mark)
  //   held   the timeline is paused: this load won't play yet (traceDone)
  //   needclick  ready for a start but for a click: the browser won't start sound here yet (a mark)
  function onTel(e) {
    if (!roomHost()) return;
    var d = e.detail || {},
      t = typeof d.t === 'number' ? d.t : perfNow();
    if (d.op === 'bind') {
      tick();
      traceTick();
    } else if (d.op === 'trace') startTrace(String(d.trigger || 'room'), false, t);
    else if (d.op === 'ready') mark('tlready', t);
    else if (d.op === 'needclick') mark('needclick', t);
    else if (d.op === 'held' && trace) trace.held = true;
  }
  window.addEventListener('wp-tel', onTel);

  function flush(why) {
    finishStall(false, why);
    if (trace) finishTrace('pagehide');
  }
  // Only the browser's own pagehide (a PageTransitionEvent at the document): jellyfin-web fires
  // its own bubbling "pagehide" at every in-app navigation (same guard as call.js).
  window.addEventListener('pagehide', function (e) {
    if (e.target !== document || (typeof PageTransitionEvent === 'function' && !(e instanceof PageTransitionEvent)))
      return;
    flush('pagehide');
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flush('hidden');
    else mark('shown', perfNow()); // a trace that began in a background tab: when it came to the front
  });

  setInterval(tick, SAMPLE_MS);
})();
