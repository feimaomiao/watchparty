/* ABR-lite — adaptive bitrate for Jellyfin's web player on top of the deep-buffer patch.
 * Jellyfin serves a single-variant HLS playlist, so hls.js has no ladder of its own; the only
 * knob that changes the outcome on a starving link is the video bitrate. This module watches
 * what the browser can see (per-fragment wire throughput and the REAL bytes-per-second of the
 * fragments it received, plus buffer depth) and, when a stall is coming anyway, steps the
 * quality down through jellyfin-web's own quality-change path (playbackManager
 * .setMaxStreamingBitrate — the same call the OSD quality menu makes; it persists the choice
 * and restarts the stream at the current position). Every switch flushes the whole bank and
 * costs a 1–2 s black while ffmpeg restarts, so:
 *   DOWN only on: tte (projected time-to-empty < 90 s with the pipe at/below the content rate),
 *                 thin (after settling, bank < 30 s and pipe < 1.3× rate — ingest ≈ 1× never
 *                 builds a bank), starving (stalled now with pipe < rate). Then a pre-buffer
 *                 hold (pause until the NEW stream has ≥ 2 fragments / ≥ 6 s) — never in SyncPlay
 *                 (a pause there pauses the group).
 *   UP only opportunistically: when the bank is deep and the 25th-percentile pipe has sat ≥ 2×
 *                 the target for 90 s the rung is RECOMMENDED; it is APPLIED while paused, on a
 *                 seek that lands outside the bank, or at the start of the next item — never
 *                 mid-play. Upgrades are capped at the quality the viewer had before we lowered
 *                 it (kept in localStorage `wp_abr`), and Auto is restored if that is what they had.
 * Needs window.__jfPM (playbackManager, exposed by bin/jellyfin-web-buffer-patch.sh v3) —
 * without it this script is inert. Rules were measured first in
 * ops/scripts/rescued/jellyfin-hls-harness (LOG 2026-09-05). ES5 only. */
(function () {
  'use strict';

  // jellyfin-web's fixed quality options (bps), descending.
  var LADDER = [120e6, 80e6, 60e6, 40e6, 20e6, 15e6, 10e6, 8e6, 6e6, 4e6, 3e6, 2e6, 1.5e6, 1e6, 720e3, 420e3];
  var P = {
    ladder: LADDER,
    floorBps: 420e3,
    tteMin: 90,
    aheadMax: 150,
    thinAhead: 30,
    minHeadroom: 1.3,
    settle: 40,
    downCooldown: 60,
    maxDownPerSession: 4,
    downHeadroom: 0.8,
    upCooldown: 300,
    upWindow: 90,
    upMinAhead: 180,
    upFactor: 2.0,
    upKeep: 1.5,
    tpWindow: 45,
    slopeWindow: 60,
    prebuffer: 6,
    prebufferFrags: 2,
    prebufferMax: 12,
    prebufferAbort: 30,
    startApplyWithin: 8,
    recMaxAgeMs: 20 * 60000
  };

  // ---- pure helpers (node-tested in test-abr-logic.js) ----
  function median(a) {
    if (!a || !a.length) return null;
    var b = a.slice().sort(function (x, y) {
      return x - y;
    });
    return b[Math.floor(b.length / 2)];
  }
  function pct(a, p) {
    if (!a || !a.length) return null;
    var b = a.slice().sort(function (x, y) {
      return x - y;
    });
    return b[Math.min(b.length - 1, Math.floor(b.length * p))];
  }
  function bufferAhead(buffered, t) {
    try {
      for (var i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= t + 0.25 && t < buffered.end(i)) return Math.max(0, buffered.end(i) - t);
      }
    } catch (e) {}
    return 0;
  }
  function inBuffered(buffered, t) {
    try {
      for (var i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= t && t <= buffered.end(i)) return true;
      }
    } catch (e) {}
    return false;
  }
  // Highest rung <= pipe*headroom that is also below the current ceiling; the floor if none fits.
  function stepDownTarget(ladder, pipeBps, headroom, currentBps, floorBps) {
    var lim = pipeBps * headroom,
      best = null;
    if (lim >= currentBps) return null; // the pipe supports the current ceiling: not a step-down case
    for (var i = 0; i < ladder.length; i++) {
      var r = ladder[i];
      if (r < currentBps && r <= lim && r >= floorBps) {
        best = r;
        break;
      } // ladder is descending
    }
    if (best === null) best = floorBps;
    return best < currentBps ? best : null;
  }
  // Highest rung <= min(cap, p25/upFactor) that is above the current ceiling (one jump, not one rung).
  // Every rung at or above the SOURCE bitrate is the same stream (a copy), so once the pipe carries
  // the source the answer is the viewer's original ceiling, not some intermediate rung.
  function stepUpTarget(ladder, p25Bps, upFactor, currentBps, capBps, sourceBps) {
    var lim = Math.min(capBps, p25Bps / upFactor);
    if (capBps > currentBps && (capBps <= lim || (sourceBps > 0 && lim >= sourceBps))) return capBps;
    for (var i = 0; i < ladder.length; i++) {
      var r = ladder[i];
      if (r <= lim && r > currentBps && r <= capBps) return r;
    }
    return null;
  }
  // The decision. st: {ahead, tp, cr, drain, sinceSwitch, sinceStart, waitedRecently, currentBps,
  // capBps, paused, downCount, upSamples (bps[] over upWindow)}. Returns null or
  // {action: 'down'|'recommend', targetBps, reason, extra}. st.sourceBps (optional) = the item's bitrate.
  function decide(st, p) {
    p = p || P;
    var a = st.ahead,
      tp = st.tp,
      cr = st.cr;
    var headroom = tp && cr ? tp / cr : null;
    var tte = st.drain > 0.05 && a != null ? a / st.drain : Infinity;
    if (!st.paused && tp && cr && st.downCount < p.maxDownPerSession && st.sinceSwitch > p.downCooldown) {
      var starving = a != null && a < 8 && st.waitedRecently && headroom < 1.0;
      var thin =
        a != null && a < p.thinAhead && headroom < p.minHeadroom && Math.min(st.sinceSwitch, st.sinceStart) > p.settle;
      var doomed = tte < p.tteMin && a < p.aheadMax && st.drain > 0.05 && headroom < 1.05;
      if (starving || thin || doomed) {
        var target = stepDownTarget(p.ladder, tp, p.downHeadroom, st.currentBps, p.floorBps);
        if (target !== null) {
          return {
            action: 'down',
            targetBps: target,
            reason: starving ? 'starving' : doomed ? 'tte' : 'thin',
            extra: {
              tte: tte === Infinity ? null : Math.round(tte),
              headroom: Math.round(headroom * 100) / 100,
              drain: Math.round(st.drain * 100) / 100
            }
          };
        }
      }
    }
    if (st.capBps > st.currentBps && st.sinceSwitch > p.upCooldown && a != null && a >= p.upMinAhead) {
      var p25 = pct(st.upSamples, 0.25);
      if (st.upSamples && st.upSamples.length >= 3 && p25) {
        var up = stepUpTarget(p.ladder, p25, p.upFactor, st.currentBps, st.capBps, st.sourceBps || 0);
        if (up !== null)
          return {
            action: 'recommend',
            targetBps: up,
            reason: 'up',
            extra: { p25: Math.round(p25), n: st.upSamples.length }
          };
      }
    }
    return null;
  }
  // A standing recommendation (in a group it waits for the next item's start) is withdrawn only once
  // the pipe stops carrying it: p25 under upKeep x the rung over >= 3 samples. Fewer samples keep it:
  // near an item's end the bank holds the rest and nothing is fetched. 10-30: it was dropped every
  // time a tick didn't re-recommend (bank under upMinAhead at the end, p25 dipping), so three Show A
  // episodes ran at 720 kbps on a ~3 Mbps pipe with up to 600 s banked, and none started higher.
  function keepRecommendation(recBps, upSamples, p) {
    if (!recBps) return false;
    if (!upSamples || upSamples.length < 3) return true;
    return pct(upSamples, 0.25) >= recBps * p.upKeep;
  }
  // The recommendation after this tick: a higher proposal replaces the standing one; a lower one only
  // once the standing one is withdrawn (10-30: it flapped 1000 <-> 1500 every 2-4 s around p25/2).
  function nextRecommendation(standing, proposed, upSamples, p) {
    if (proposed && (!standing || proposed > standing)) return proposed;
    if (standing && keepRecommendation(standing, upSamples, p)) return standing;
    return proposed || null;
  }
  // The viewer picked a quality by hand: the ceiling isn't the one we last set (lineage.setBps). Then
  // the lineage is theirs to drop -- it capped upgrades at the old quality, or pushed a lowered pick
  // back up (review 2026-10-10 #12). Rungs are >= 420 kbps apart, so 1 kbps of slack is plenty.
  function manualChange(lineage, curBps) {
    return !!(lineage && lineage.setBps && curBps > 0 && Math.abs(curBps - lineage.setBps) > 1000);
  }

  // The movie <video>: the first one that is NOT ours. The chat panel carries its own videos
  // (call self-view and tiles) and is usually built before the player, so it comes first in
  // the DOM; in the Theater layout those videos sit in the floating .wp-float instead.
  // A quality switch restarts the stream. In a SyncPlay group jellyfin-web reports the restart as
  // Buffer and only sends Ready from the player's 'playing' event, so a restart while PAUSED leaves
  // the whole group stuck in Waiting until someone forces Play (09-29: both paused up-switches in a
  // group wedged it; the mid-play down-switch recovered in 2 s). Outside a group, anything goes.
  function mayRestart(syncplay, paused) {
    return !(syncplay && paused);
  }
  // After the restart the new stream plays. Re-pause only a viewer who WAS paused -- the old guess
  // from the switch's direction paused every up-switch, including up-on-seek mid-movie -- and
  // never in a SyncPlay group, where pm.pause() is the GROUP's pause (an up-at-start, which fires
  // while playing, paused the whole party a few seconds into the episode).
  function pauseAfterRestart(wasPaused, syncplay) {
    return !!wasPaused && !syncplay;
  }

  // Identical copy in chat-overlay.js, stall-telemetry.js and abr-lite.js.
  function movieVideo(doc) {
    var vs = (doc || document).getElementsByTagName('video');
    for (var i = 0; i < vs.length; i++) {
      if (!(vs[i].closest && vs[i].closest('.wp-panel, .wp-float'))) return vs[i];
    }
    return null;
  }

  // Per-fragment throughput samples {t, bps, shared} since t0, as bps. shared: loaded while a party
  // copy downloaded alongside the stream (local-copy.js, window.__wpLcShare) -- that fragment shared
  // the connection, so its rate says nothing about the pipe; left out of every decision.
  function cleanBps(samples, t0) {
    var out = [];
    for (var i = 0; i < samples.length; i++) if (samples[i].t >= t0 && !samples[i].shared) out.push(samples[i].bps);
    return out;
  }

  var helpers = {
    median: median,
    movieVideo: movieVideo,
    cleanBps: cleanBps,
    pct: pct,
    bufferAhead: bufferAhead,
    inBuffered: inBuffered,
    stepDownTarget: stepDownTarget,
    stepUpTarget: stepUpTarget,
    decide: decide,
    mayRestart: mayRestart,
    pauseAfterRestart: pauseAfterRestart,
    keepRecommendation: keepRecommendation,
    nextRecommendation: nextRecommendation,
    manualChange: manualChange,
    P: P,
    LADDER: LADDER
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = helpers;
  }
  if (typeof window === 'undefined') return; // node import stops here
  window.__WP_ABR_TEST__ = helpers;
  if (window.__wpAbrStarted) return;
  window.__wpAbrStarted = true;

  // ---- browser half ----
  function ownScriptBase() {
    try {
      var s = document.currentScript,
        src = (s && s.src) || '';
      if (!src) {
        var all = document.querySelectorAll('script[src]');
        for (var i = 0; i < all.length; i++) {
          if (/abr-lite\.js(\?|$)/.test(all[i].src)) {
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
  var TEL = BASE ? BASE + '/telemetry' : null;
  var posted = 0,
    MAX_POSTS = 60;
  function nowS() {
    return Date.now() / 1000;
  }
  function userName() {
    try {
      var a = window.ApiClient;
      if (a && a._currentUser && a._currentUser.Name) return a._currentUser.Name;
    } catch (e) {}
    return '';
  }
  function deviceId() {
    try {
      var a = window.ApiClient;
      if (a && typeof a.deviceId === 'function') return String(a.deviceId() || '').slice(0, 256);
    } catch (e) {}
    return '';
  }
  // in a party (window.__wpHost, the overlay's: see chat-overlay.js)
  function inSyncPlay() {
    try {
      var h = window.__wpHost;
      return !!(h && h.group());
    } catch (e) {
      return false;
    }
  }
  function post(action, fields) {
    if (!TEL || posted >= MAX_POSTS) return;
    posted++;
    var rec = {
      type: 'abr',
      action: action,
      ts: new Date().toISOString(),
      user: userName(),
      deviceId: deviceId(),
      syncplay: inSyncPlay(),
      item: cur.itemName || ''
    };
    for (var k in fields)
      if (fields.hasOwnProperty(k) && fields[k] !== undefined && fields[k] !== null) rec[k] = fields[k];
    var body = JSON.stringify(rec);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(TEL, body)) return;
    } catch (e) {}
    try {
      fetch(TEL, { method: 'POST', body: body, keepalive: true });
    } catch (e2) {}
  }
  function log() {
    try {
      if (window.__wpAbrDebug) console.debug.apply(console, ['[abr-lite]'].concat([].slice.call(arguments)));
    } catch (e) {}
  }

  // lineage: the quality the viewer had before we first lowered it (survives item changes / reloads)
  function loadLineage() {
    try {
      return JSON.parse(localStorage.getItem('wp_abr') || 'null');
    } catch (e) {
      return null;
    }
  }
  function saveLineage(l) {
    try {
      if (l) localStorage.setItem('wp_abr', JSON.stringify(l));
      else localStorage.removeItem('wp_abr');
    } catch (e) {}
  }

  var pm = null;
  var cur = {
    h: null,
    itemId: null,
    itemName: '',
    startT: 0,
    lastSwitch: -1e9,
    downCount: 0,
    tp: [],
    frags: [],
    aheadHist: [],
    lastWait: -1e9,
    switching: false,
    recommended: null,
    hold: null,
    appliedAtStart: false,
    v: null,
    playT: null
  };

  function currentBps() {
    try {
      return pm.getMaxStreamingBitrate() || 0;
    } catch (e) {
      return 0;
    }
  }
  // playbackManager.currentMediaSource(player) THROWS without the player argument ("player cannot be null") —
  // the first real-client run read the source as unknown and upgraded to 20 Mbps instead of the original ceiling.
  function sourceBps() {
    try {
      var ms = pm.currentMediaSource(pm.getCurrentPlayer());
      return (ms && ms.Bitrate) || 0;
    } catch (e) {
      return 0;
    }
  }
  function isAuto() {
    try {
      return !!pm.enableAutomaticBitrateDetection();
    } catch (e) {
      return false;
    }
  }
  function tpSince(sec) {
    return cleanBps(cur.tp, nowS() - sec);
  }
  function shareBusy() {
    try {
      return !!(window.__wpLcShare && window.__wpLcShare());
    } catch (e) {
      return false;
    }
  }
  function contentRate() {
    var fr = cur.frags.slice(-10),
      by = 0,
      du = 0;
    for (var i = 0; i < fr.length; i++) {
      by += fr[i].bytes;
      du += fr[i].dur;
    }
    return du > 0 ? (by * 8) / du : null;
  }

  function bindHls(h) {
    if (!h || h.__wpAbrBound) return;
    h.__wpAbrBound = true;
    try {
      h.on('hlsFragLoaded', function (e, d) {
        try {
          var st = d.frag.stats,
            dt = (st.loading.end - st.loading.start) / 1000,
            bytes = st.loaded || st.total;
          if (dt > 0 && bytes > 0) {
            cur.tp.push({ t: nowS(), bps: (bytes * 8) / dt, shared: shareBusy() });
            if (cur.tp.length > 400) cur.tp.shift();
          }
        } catch (err) {}
      });
      h.on('hlsFragBuffered', function (e, d) {
        try {
          cur.frags.push({ bytes: d.frag.stats.total, dur: d.frag.duration });
          if (cur.frags.length > 60) cur.frags.shift();
        } catch (err) {}
      });
    } catch (e) {}
  }

  function applyBitrate(bps, why, extra) {
    if (cur.switching) return false;
    var mv = movieVideo();
    if (!mayRestart(inSyncPlay(), !!(mv && mv.paused))) return false; // would wedge the group
    var from = currentBps();
    var lineage = loadLineage();
    if (why === 'down' && !lineage) lineage = { origBps: from, origAuto: isAuto(), loweredAt: Date.now() };
    if (why === 'down') {
      lineage.recommended = null;
      saveLineage(lineage);
    } // the pipe just failed the rung below it
    cur.switching = true;
    cur.lastSwitch = nowS();
    cur.recommended = null;
    var restoreAuto = why !== 'down' && lineage && lineage.origAuto && bps >= lineage.origBps;
    log('switch', why, from, '->', bps, restoreAuto ? '(auto)' : '', extra);
    post(why, {
      reason: extra && extra.reason,
      fromKbps: Math.round(from / 1000),
      toKbps: Math.round(bps / 1000),
      pipeKbps: extra && extra.tp ? Math.round(extra.tp / 1000) : undefined,
      contentKbps: extra && extra.cr ? Math.round(extra.cr / 1000) : undefined,
      headroom: extra && extra.headroom,
      tte: extra && extra.tte,
      ahead: extra && extra.ahead,
      pos: extra && extra.pos,
      restoreAuto: !!restoreAuto
    });
    try {
      if (restoreAuto) pm.setMaxStreamingBitrate({ enableAutomaticBitrateDetection: true });
      else pm.setMaxStreamingBitrate({ maxBitrate: bps });
    } catch (e) {
      cur.switching = false;
      log('switch failed', e);
      return false;
    }
    if (lineage) {
      lineage.setBps = bps;
      saveLineage(lineage);
    } // what manualChange compares against
    if (why !== 'down' && lineage && bps >= lineage.origBps) saveLineage(null); // back where the viewer had it
    if (why === 'down') cur.downCount++;
    var prevH = cur.h,
      wantHold = why === 'down' && !inSyncPlay();
    var rePause = pauseAfterRestart(!!(mv && mv.paused), inSyncPlay());
    // the new hls instance appears asynchronously (PlaybackInfo → new stream); watch for it
    var t0 = nowS(),
      iv = setInterval(function () {
        var p = null,
          h = null;
        try {
          p = pm.getCurrentPlayer();
          h = p && p._hlsPlayer;
        } catch (e) {}
        if ((h && h !== prevH) || nowS() - t0 > 20) {
          clearInterval(iv);
          cur.switching = false;
          if (h && h !== prevH) {
            if (wantHold) startHold(h, t0);
            else if (rePause && cur.hold === null) {
              try {
                pm.pause();
              } catch (e) {}
            } // an upgrade applied while paused stays paused
          }
        }
      }, 200);
    return true;
  }

  // Pre-buffer hold after a step-down: pause until the NEW stream has banked a little, so the
  // viewer sees one spinner instead of a cluster of stutters (measured: 2 stutters → 1 hold).
  function startHold(h, tSwitch) {
    var v = movieVideo();
    if (!v) return;
    var fr0 = 0,
      firstFrag = null,
      t0 = nowS();
    try {
      pm.pause();
    } catch (e) {}
    cur.hold = { t0: t0 };
    var counted = 0;
    h.on('hlsFragBuffered', function () {
      counted++;
    });
    var iv = setInterval(function () {
      var ah = counted >= 1 ? bufferAhead(v.buffered, v.currentTime) : 0;
      if (counted >= 1 && firstFrag === null) firstFrag = nowS();
      var done =
        (counted >= P.prebufferFrags && ah >= P.prebuffer) ||
        (firstFrag !== null && nowS() - firstFrag > P.prebufferMax) ||
        nowS() - t0 > P.prebufferAbort;
      if (!done) return;
      clearInterval(iv);
      cur.hold = null;
      post('hold', { holdS: Math.round((nowS() - t0) * 10) / 10, ahead: Math.round(ah * 10) / 10, frags: counted });
      try {
        pm.unpause();
      } catch (e) {}
    }, 200);
  }

  function onSeeking() {
    // a group seek already sends everyone through Waiting; don't stack a stream restart on it
    var v = cur.v;
    if (!v || !cur.recommended || cur.switching || cur.hold || inSyncPlay()) return;
    if (inBuffered(v.buffered, v.currentTime)) {
      log('seek inside bank, keep rung');
      return;
    }
    applyBitrate(cur.recommended.targetBps, 'up', { reason: 'up-on-seek', pos: Math.round(v.currentTime) });
  }

  function tick() {
    if (!pm) {
      pm = window.__jfPM || null;
      if (!pm) return;
    }
    var p = null,
      h = null;
    try {
      p = pm.getCurrentPlayer();
      h = p && p._hlsPlayer;
    } catch (e) {}
    var v = movieVideo();
    if (v !== cur.v) {
      if (v && !v.dataset.wpAbrHooked) {
        v.dataset.wpAbrHooked = '1';
        v.addEventListener('seeking', onSeeking);
        v.addEventListener('waiting', function () {
          cur.lastWait = nowS();
        });
      }
      cur.v = v;
    }
    if (!h || !v) return; // no HLS session (DirectPlay / native / idle): inert
    var itemId = null;
    try {
      var it = pm.currentItem(p);
      itemId = it && it.Id;
      cur.itemName = it ? String(it.Name || '') : '';
    } catch (e) {}
    if (h !== cur.h) {
      // new hls instance: our switch, a seek-restart, or a new item
      var newItem = itemId !== cur.itemId;
      cur.h = h;
      cur.tp = [];
      cur.frags = [];
      cur.aheadHist = [];
      cur.startT = nowS();
      cur.recommended = null;
      cur.playT = null;
      if (newItem) {
        cur.itemId = itemId;
        cur.downCount = 0;
        cur.appliedAtStart = false;
        cur.lastSwitch = -1e9;
      }
      bindHls(h);
    }
    var t = nowS(),
      a = bufferAhead(v.buffered, v.currentTime);
    if (cur.playT === null && !v.paused) cur.playT = t;
    cur.aheadHist.push({ t: t, ahead: a });
    if (cur.aheadHist.length > 200) cur.aheadHist.shift();
    if (cur.switching || cur.hold) return;
    var curBps = currentBps(),
      lineage = loadLineage();
    if (lineage && !lineage.setBps && curBps > 0) {
      lineage.setBps = curBps;
      saveLineage(lineage);
    } // saved before setBps existed
    if (manualChange(lineage, curBps)) {
      post('manual', { fromKbps: Math.round(lineage.setBps / 1000), toKbps: Math.round(curBps / 1000) });
      saveLineage(null);
      lineage = null;
      cur.recommended = null;
    }
    var capBps = lineage ? lineage.origBps : curBps; // upgrades only back to where the viewer had it
    // start of a new item while a recommendation from the last one is pending → apply once, early (cheap)
    // (in a group the window opens when the item actually starts PLAYING: a group start sits paused or
    // Waiting for 5-19 s, and a restart while paused would wedge it)
    var startRef = inSyncPlay() ? cur.playT : cur.startT;
    // (a recommendation the pipe last carried over recMaxAgeMs ago -- another night, maybe another
    // network -- is not applied blind: the new item earns its own)
    if (
      !cur.appliedAtStart &&
      lineage &&
      lineage.recommended &&
      lineage.recommended > curBps &&
      startRef !== null &&
      !(lineage.recAt && Date.now() - lineage.recAt > P.recMaxAgeMs) &&
      t - startRef < P.startApplyWithin &&
      mayRestart(inSyncPlay(), !!v.paused)
    ) {
      cur.appliedAtStart = true;
      var rec = lineage.recommended;
      lineage.recommended = null;
      saveLineage(lineage);
      applyBitrate(rec, 'up', { reason: 'up-at-start' });
      return;
    }
    var old = null;
    for (var i = 0; i < cur.aheadHist.length; i++) {
      if (cur.aheadHist[i].t <= t - P.slopeWindow) old = cur.aheadHist[i];
    }
    var slope = old ? (a - old.ahead) / (t - old.t) : 0;
    var tps = tpSince(P.tpWindow),
      tp = median(tps),
      cr = contentRate();
    var st = {
      ahead: a,
      tp: tp,
      cr: cr,
      drain: -slope,
      sinceSwitch: t - cur.lastSwitch,
      sinceStart: t - cur.startT,
      waitedRecently: t - cur.lastWait < 10,
      currentBps: curBps,
      capBps: capBps,
      paused: !!v.paused,
      downCount: cur.downCount,
      upSamples: tpSince(P.upWindow),
      sourceBps: sourceBps()
    };
    var d = decide(st, P);
    if (d && d.action === 'down') {
      applyBitrate(d.targetBps, 'down', {
        reason: d.reason,
        tp: tp,
        cr: cr,
        headroom: d.extra.headroom,
        tte: d.extra.tte,
        ahead: Math.round(a),
        pos: Math.round(v.currentTime)
      });
      return;
    }
    var standing = cur.recommended ? cur.recommended.targetBps : (lineage && lineage.recommended) || null;
    if (standing && standing <= curBps) standing = null; // reached
    var p25 = pct(st.upSamples, 0.25);
    var target = nextRecommendation(standing, d ? d.targetBps : null, st.upSamples, P);
    if (target !== standing) {
      post(target ? 'recommend' : 'withdraw', {
        toKbps: Math.round((target || standing) / 1000),
        fromKbps: Math.round(curBps / 1000),
        pipeKbps: p25 ? Math.round(p25 / 1000) : undefined,
        ahead: Math.round(a)
      });
    }
    cur.recommended = target ? { targetBps: target, at: t } : null;
    if (lineage) {
      var seen = target && st.upSamples.length >= 3 && (!lineage.recAt || Date.now() - lineage.recAt > 60000);
      if ((lineage.recommended || null) !== target || seen) {
        lineage.recommended = target;
        if (target && (seen || !lineage.recAt)) lineage.recAt = Date.now(); // the pipe last carried it
        saveLineage(lineage);
      }
    }
    // in a group the rung is kept in the lineage and applied at the start of the next item instead;
    // solo it's applied while paused, on fresh evidence only (this tick recommended it)
    if (d && target && v.paused && !inSyncPlay())
      applyBitrate(target, 'up', { reason: 'up-paused', pos: Math.round(v.currentTime) });
  }
  setInterval(tick, 2000);

  // For local-copy.js, which paces a download alongside the stream: the pipe (median of the clean
  // samples of the last PIPE_WINDOW s; the last such value while none come in -- a shared spell has
  // only shared ones) and the content rate, both bps, null until known.
  var PIPE_WINDOW = 120,
    lastPipe = null;
  window.__wpAbr = {
    pipeBps: function () {
      var m = median(tpSince(PIPE_WINDOW));
      if (m) lastPipe = m;
      return lastPipe;
    },
    contentBps: function () {
      return contentRate();
    }
  };
})();
