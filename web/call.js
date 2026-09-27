/* Watch-party voice/video call — an opt-in mesh of browser-to-browser WebRTC connections among
 * the members of a SyncPlay group. The watchparty server only INTRODUCES peers (call-join /
 * call-state / rtc relay over the chat socket); media, caps, pressure and every renegotiation
 * after the first go peer-to-peer over each pair's `ctl` data channel, so a chat-socket blip or
 * a server restart doesn't touch a call that's already up.
 *
 * Quality: each link's sender runs at min(my upload cap, the peer's download cap, adaptation).
 * Adaptation reads the MOVIE's health (window.__wpPlayHealth from stall-telemetry.js) and gives
 * way before abr-lite has to: camera first, audio keeps a 24 kbps floor. It never pauses, seeks
 * or touches Jellyfin quality.
 *
 * Spec: docs/superpowers/specs/2026-09-27-watchparty-call-design.md. ES5 only. */
(function () {
  'use strict';

  // ---- pure helpers (node-tested in test-call-logic.js) ----
  var VIDEO = [
    { name: 'off', h: 0, fps: 0, bps: 0 },
    { name: 'low', h: 360, fps: 15, bps: 150000 },
    { name: 'med', h: 540, fps: 24, bps: 500000 },
    { name: 'high', h: 720, fps: 30, bps: 1200000 }       // 720p is the ceiling (user, 09-27)
  ];
  var AUDIO = [24000, 32000, 64000];                        // Opus; index 0 is the floor
  var MAX = { v: VIDEO.length - 1, a: AUDIO.length - 1 };
  var CALM_MS = 60000;                                      // one rung up per minute of room
  var STALE_MS = 5000;
  var STALL_HOLD_MS = 10000;

  function tierIndex(kind, value) {
    if (kind === 'v') {
      for (var i = 0; i < VIDEO.length; i++) if (VIDEO[i].name === value) return i;
      return -1;
    }
    return AUDIO.indexOf(value);
  }

  // RTCRtpEncodingParameters for a tier. Video never upscales: a 360p camera at "high" sends 360p.
  function encodingFor(kind, idx, srcHeight) {
    if (kind === 'a') return { active: true, maxBitrate: AUDIO[idx] };
    var t = VIDEO[idx];
    if (!t || !t.bps) return { active: false };
    var src = srcHeight > 0 ? srcHeight : 720;
    return { active: true, maxBitrate: t.bps, maxFramerate: t.fps,
             scaleResolutionDownBy: Math.max(1, src / t.h) };
  }

  function effectiveCap(myUp, peerDown, adapt) {
    return { v: Math.min(myUp.v, peerDown.v, adapt.v), a: Math.min(myUp.a, peerDown.a, adapt.a) };
  }

  // 0..3 from the movie's health. Keyed on the buffer DRAINING (ingest < 1x realtime), not on a
  // shallow buffer alone: DirectPlay parks ~30 s ahead and then grows at exactly 1.0x forever,
  // which is healthy. A thin buffer that is barely building (< 20 s at < 1.5x) is mild pressure.
  function pressureFromHealth(h, now) {
    if (!h || typeof h.t !== 'number' || now - h.t > STALE_MS) return 0;
    if (h.stalled || (h.stalledAt && now - h.stalledAt < STALL_HOLD_MS)) return 3;
    if (!h.playing || h.ingestRate === null || h.ingestRate === undefined) return 0;
    if (h.ingestRate < 1.0) return h.ahead < 60 ? 2 : (h.ahead < 120 ? 1 : 0);
    if (h.ahead < 20 && h.ingestRate < 1.5) return 1;
    return 0;
  }

  // The adaptation ceiling for a pressure level: the camera sheds first, audio last and never
  // below the floor.
  function shedOrder(p) {
    return [{ v: 3, a: 2 }, { v: 2, a: 2 }, { v: 1, a: 1 }, { v: 0, a: 0 }][Math.max(0, Math.min(3, p))];
  }

  function initialAdapt() { return { v: MAX.v, a: MAX.a, calmSince: null }; }

  // Down: straight to the ceiling. Up: one rung per CALM_MS of continuous room under the
  // ceiling, audio restored before video. Any drop restarts the clock.
  function nextTier(state, pressure, now) {
    var ceil = shedOrder(pressure);
    var v = Math.min(state.v, ceil.v), a = Math.min(state.a, ceil.a);
    if (v < state.v || a < state.a) return { v: v, a: a, calmSince: null };
    if (v >= ceil.v && a >= ceil.a) return { v: v, a: a, calmSince: null };
    var since = state.calmSince === null ? now : state.calmSince;
    if (now - since < CALM_MS) return { v: v, a: a, calmSince: since };
    if (a < ceil.a) a++; else v++;
    return { v: v, a: a, calmSince: now };
  }

  function newCallId() {
    var r = '';
    while (r.length < 10) r += Math.random().toString(36).slice(2);
    return 'c' + Date.now().toString(36) + '-' + r.slice(0, 10);
  }
  function isOfferer(myId, peerId) { return myId < peerId; }
  function isPolite(myId, peerId) { return myId < peerId; }

  function gridLayout(n) {
    if (n <= 0) return { cols: 0, rows: 0, scroll: false };
    if (n === 1) return { cols: 1, rows: 1, scroll: false };
    if (n === 2) return { cols: 1, rows: 2, scroll: false };
    if (n <= 4) return { cols: 2, rows: 2, scroll: false };
    return { cols: 2, rows: Math.ceil(n / 2), scroll: true };
  }

  var DEFAULT_CAPS = { up: { v: 'high', a: 64000 }, down: { v: 'high', a: 64000 } };
  function parseCaps(json) {
    var raw = null;
    try { raw = JSON.parse(json); } catch (e) { raw = null; }
    var out = { up: {}, down: {} };
    var dirs = ['up', 'down'];
    for (var i = 0; i < dirs.length; i++) {
      var d = dirs[i], src = (raw && typeof raw === 'object' && raw[d] && typeof raw[d] === 'object') ? raw[d] : {};
      out[d].v = tierIndex('v', src.v) >= 0 ? src.v : DEFAULT_CAPS[d].v;
      out[d].a = tierIndex('a', src.a) >= 0 ? src.a : DEFAULT_CAPS[d].a;
    }
    return out;
  }
  function capsIdx(caps) {
    return { up: { v: tierIndex('v', caps.up.v), a: tierIndex('a', caps.up.a) },
             down: { v: tierIndex('v', caps.down.v), a: tierIndex('a', caps.down.a) } };
  }

  var helpers = { VIDEO: VIDEO, AUDIO: AUDIO, tierIndex: tierIndex, encodingFor: encodingFor,
                  effectiveCap: effectiveCap, pressureFromHealth: pressureFromHealth,
                  shedOrder: shedOrder, initialAdapt: initialAdapt, nextTier: nextTier,
                  newCallId: newCallId, isOfferer: isOfferer, isPolite: isPolite,
                  gridLayout: gridLayout, parseCaps: parseCaps, capsIdx: capsIdx };
  if (typeof module !== 'undefined' && module.exports) { module.exports = helpers; }
  if (typeof window === 'undefined') return;   // node import stops here
  window.__WP_CALL_TEST__ = helpers;

  if (window.__wpCallStarted) return;
  window.__wpCallStarted = true;

  // ---- browser half (Task 6) ----
})();
