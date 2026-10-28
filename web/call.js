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
    { name: 'high', h: 720, fps: 30, bps: 1200000 },      // the ceiling whenever a movie may be on (user, 09-27)
    // pure call only: the call IS the main screen (user, 10-10). 3.5 Mbps is the least that held
    // 1080 lines at 30 fps from a noisy webcam-like 1080p source (3.0 Mbps stayed at 720; 10-10)
    { name: 'full', h: 1080, fps: 30, bps: 3500000 }
  ];
  var AUDIO = [24000, 32000, 64000];                        // Opus; index 0 is the floor
  var MAX = { v: VIDEO.length - 1, a: AUDIO.length - 1 };
  var MOVIE_V = 3;              // what a viewer receives at most outside pure call: 720p
  var CALM_MS = 10000;                                      // one step up per 10 s of room (~40 s floor->full)
  var STALE_MS = 5000;
  var STALL_HOLD_MS = 10000;
  var BLIP_MS = 30000;          // a squeeze shorter than this comes straight back after CALM_MS
  var REFRESH_MS = 5000;        // pressure + receive caps are re-sent this often (soft state)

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
  // The smallest video tier that fills the biggest picture actually on screen (height in DEVICE
  // pixels = CSS px x devicePixelRatio), by what each tier really DELIVERS — measured 2026-09-28
  // from a 1280x720 camera, 20 s steady state: 'low' (150 kbps cap) settles at ~180 lines (the
  // encoder shrinks the picture to keep its frame rate), 'med' ramps to 540, 'high' gives 720.
  // So a 330 px sidebar tile (~181 px tall) gets 'low' on a regular screen and 'med' on Retina
  // (362 device px) — never 720p, which is what every call used to send.
  // 'high' gives the 720 lines it is named for; past 720 device px only 'full' (1080) is sharper.
  // ceil = the viewer's receive ceiling (receiveCeil): MOVIE_V, or MAX.v in pure call; anything
  // else (missing, or an array index from .map) reads as MOVIE_V.
  var DELIVERS = [0, 200, 600, 720];                         // per tier index: lines it really gives
  function ceilOf(ceil) { return ceil > MOVIE_V ? Math.min(ceil, MAX.v) : MOVIE_V; }
  function tierForDisplay(devicePx, ceil) {
    var top = ceilOf(ceil);
    if (!(devicePx > 0)) return 1;                           // nothing shown: the smallest live tier
    for (var i = 1; i < DELIVERS.length && i < top; i++) if (DELIVERS[i] >= devicePx) return i;
    return top;
  }
  // Per person (setDisplayHeights): a camera that is NOT on this screen at all (outside the
  // viewer's rotation, 0 / missing) is not sent — tier 'off'. One that is on screen but tucked
  // away (video area collapsed) reports a small positive height and keeps the smallest live tier,
  // so showing it again is instant. Picture-in-picture (Infinity) gets the viewer's ceiling.
  function displayTier(devicePx, ceil) {
    if (devicePx === Infinity) return ceilOf(ceil);
    if (!(devicePx > 0)) return 0;
    return tierForDisplay(devicePx, ceil);
  }
  // What a viewer may receive at most: 720p, or 1080p while they are in pure call (the call is
  // their main screen; outside it a movie may be on, and 720p is the rule there).
  function receiveCeil(pure) { return pure ? MAX.v : MOVIE_V; }

  // 0..3 from the movie's health. Keyed on the buffer DRAINING (ingest < 1x realtime), not on a
  // shallow buffer alone: DirectPlay parks ~30 s ahead and then grows at exactly 1.0x forever,
  // which is healthy. A thin buffer that is barely building (< 20 s at < 1.5x) is mild pressure.
  function pressureFromHealth(h, now) {
    if (!h || typeof h.t !== 'number' || now - h.t > STALE_MS) return 0;
    // A new item / stream starting up (stall-telemetry's window: until it has played 8 s, at
    // most 60 s) is not a verdict on the link, and nobody is watching the movie yet: the
    // cameras keep their quality through every episode change.
    if (h.starting) return 0;
    // A party copy plays from this browser's own disk, and a buffer that already reaches the end
    // of the item has nothing left to fetch: neither drains for want of network. Read as a drain
    // (ingest 0, ahead = the time left) they shed the cameras for the last ~2 min of every episode
    // played from a copy (telemetry 2026-10-20 05:32-05:34Z: pressure 1 under 120 s, 2 under 60 s).
    if (h.srcKind === 'copy' || h.toEnd) return 0;
    // Only a network-shaped stall counts. A stall right after a seek (SyncPlay scrubs and
    // corrections seek everyone at once), at startup ('unknown': no ingest history yet) or with
    // data in hand ('not-network') says nothing about the link, and would otherwise turn every
    // camera off for minutes. Older telemetry without a kind counts as network.
    var netStall = !h.stallKind || h.stallKind === 'network-starved' || h.stallKind === 'transient';
    if (netStall && (h.stalled || (h.stalledAt && now - h.stalledAt < STALL_HOLD_MS))) return 3;
    if (!h.playing || h.ingestRate === null || h.ingestRate === undefined) return 0;
    // DirectPlay (a plain <video src>) paces its own download: a byte-sized read-ahead that a
    // high-bitrate scene shrinks to a few seconds while ingest reads 0.75-1.0x — healthy, and it
    // held alice's calls at 360p ~40% of the time (telemetry 2026-09-30: healthy DirectPlay sat
    // < 5 s ahead 67 times, < 2 s twice). There only a nearly-dry, still-draining buffer counts.
    if (h.srcKind === 'progressive') return h.ahead < 2 && h.ingestRate < 1.0 ? 2 : 0;
    if (h.ingestRate < 1.0) return h.ahead < 60 ? 2 : (h.ahead < 120 ? 1 : 0);
    if (h.ahead < 20 && h.ingestRate < 1.5) return 1;
    return 0;
  }

  // The adaptation ceiling for a pressure level: the camera sheds first, audio last and never
  // below the floor.
  function shedOrder(p) {
    return [{ v: MAX.v, a: 2 }, { v: 2, a: 2 }, { v: 1, a: 1 }, { v: 0, a: 0 }][Math.max(0, Math.min(3, p))];
  }

  function initialAdapt() { return { v: MAX.v, a: MAX.a, calmSince: null, downAt: null }; }
  // What a new link assumes its receiver wants until their first caps arrive: the 720p movie
  // ceiling. Assuming 1080p made every join and reconnect send 'full' and raise the camera for
  // CAPTURE_HOLD_MS before the real ask came in.
  function initialPeerDown() { return { v: MOVIE_V, a: MAX.a }; }

  // Down: straight to the ceiling. Up: after CALM_MS of continuous room under the ceiling.
  // A short squeeze (the first drop came < BLIP_MS before the room did) returns to the ceiling
  // in ONE step: one stall must not cost minutes of camera. A long one climbs back: audio in
  // one step (it is tiny next to video), then video one rung per CALM_MS. Any drop restarts
  // the clock. downAt = when this squeeze began (cleared back at full).
  function nextTier(state, pressure, now) {
    var ceil = shedOrder(pressure);
    var v = Math.min(state.v, ceil.v), a = Math.min(state.a, ceil.a);
    var downAt = state.downAt === undefined ? null : state.downAt;
    if (v < state.v || a < state.a) return { v: v, a: a, calmSince: null, downAt: downAt === null ? now : downAt };
    if (v >= ceil.v && a >= ceil.a) {
      return { v: v, a: a, calmSince: null, downAt: v >= MAX.v && a >= MAX.a ? null : downAt };
    }
    var since = state.calmSince === null ? now : state.calmSince;
    if (now - since < CALM_MS) return { v: v, a: a, calmSince: since, downAt: downAt };
    if (downAt !== null && since - downAt <= BLIP_MS) {
      return { v: ceil.v, a: ceil.a, calmSince: null, downAt: ceil.v >= MAX.v && ceil.a >= MAX.a ? null : downAt };
    }
    if (a < ceil.a) a = ceil.a; else v++;
    return { v: v, a: a, calmSince: now, downAt: downAt };
  }

  // A reload drops the call (pagehide leaves); the reloaded tab rejoins the SAME room if the
  // page went away in a call no more than REJOIN_MS ago. mark = {room, cam, t} from pagehide.
  var REJOIN_MS = 120000;
  function rejoinPlan(mark, room, now) {
    if (!mark || !room || mark.room !== room || typeof mark.t !== 'number') return null;
    if (now < mark.t || now - mark.t > REJOIN_MS) return null;
    return { cam: !!mark.cam };
  }

  function newCallId() {
    var r = '';
    while (r.length < 10) r += Math.random().toString(36).slice(2);
    return 'c' + Date.now().toString(36) + '-' + r.slice(0, 10);
  }
  function isOfferer(myId, peerId) { return myId < peerId; }
  // The data channel rides the media path: when ICE is down it can still report "open" while
  // every message into it vanishes. Only a CONNECTED pair uses it; recovery goes via the server.
  function sigRoute(ctlState, connState) { return ctlState === 'open' && connState === 'connected' ? 'ctl' : 'ws'; }
  function isPolite(myId, peerId) { return myId < peerId; }

  var DEFAULT_CAPS = { up: { v: 'full', a: 64000 }, down: { v: 'full', a: 64000 } };
  var CAPS_VER = 2;             // saved since 'full' exists; before it, 'high' was the top on offer
  function parseCaps(json) {
    var raw = null;
    try { raw = JSON.parse(json); } catch (e) { raw = null; }
    var out = { up: {}, down: {} };
    var dirs = ['up', 'down'], old = !(raw && typeof raw === 'object' && raw.ver === CAPS_VER);
    for (var i = 0; i < dirs.length; i++) {
      var d = dirs[i], src = (raw && typeof raw === 'object' && raw[d] && typeof raw[d] === 'object') ? raw[d] : {};
      out[d].v = tierIndex('v', src.v) >= 0 ? src.v : DEFAULT_CAPS[d].v;
      // a 'high' picked before 1080p existed meant "the most there is", not "720p, no more"
      if (old && out[d].v === 'high') out[d].v = 'full';
      out[d].a = tierIndex('a', src.a) >= 0 ? src.a : DEFAULT_CAPS[d].a;
    }
    return out;
  }
  function capsJson(caps) { return JSON.stringify({ ver: CAPS_VER, up: caps.up, down: caps.down }); }
  // A choice made in Settings now (no version on it): validated, but never a legacy one -- read
  // as legacy, every 'high' (720p) was "migrated" to 'full' (1080p).
  function capsFromUi(caps) { return parseCaps(capsJson(caps || {})); }

  // The camera's capture height: 720p, raised to 1080p while some link is being sent 'full' and
  // dropped back CAPTURE_HOLD_MS after the last one (a pure-call viewer resizing a window or
  // rotating speakers doesn't make the camera flap). fullAt = when a link last wanted 'full'.
  var CAPTURE_HOLD_MS = 30000;
  // ...and while call photos are on for everyone (2026-10-13): a photo is then a frame the camera
  // already delivers -- no restart, so no black frames to wait out and no flash when it goes back.
  // Every link still gets its own tier (encodingFor scales down from the camera's height), so only
  // this machine pays for it -- not while its movie is under pressure. A camera that goes beyond
  // 1080p is still raised for the photo itself (capturePhoto).
  function holdForPhotos(photos, members, pressure) { return !!photos && photosAllOn(members) && !(pressure > 0); }
  function captureTarget(anyFull, fullAt, now) {
    if (anyFull) return { h: 1080, fullAt: now };
    return { h: fullAt !== null && fullAt !== undefined && now - fullAt < CAPTURE_HOLD_MS ? 1080 : 720, fullAt: fullAt === undefined ? null : fullAt };
  }

  // A photo's size: the biggest picture the camera offers at the stream's CURRENT aspect ratio
  // (so the call's picture doesn't flip to 4:3 for a moment), at most max (4K). null when the
  // camera can't do meaningfully better than what it's already sending (or doesn't say).
  // cur = track.getSettings(); caps = track.getCapabilities().
  function photoSize(cur, caps, max) {
    if (!cur || !(cur.width > 0) || !(cur.height > 0)) return null;
    var cw = caps && caps.width && caps.width.max, ch = caps && caps.height && caps.height.max;
    if (!(cw > 0) || !(ch > 0)) return null;
    var aspect = cur.width / cur.height;
    var h = Math.min(ch, max.h, cw / aspect, max.w / aspect);
    h = Math.floor(h / 2) * 2;
    var w = Math.floor(h * aspect / 2) * 2;
    if (h <= cur.height * 1.05) return null;
    return { w: w, h: h };
  }
  // Which frame becomes the photo (2026-10-12: photos came out all black). A camera restarted at
  // a bigger size first sends black frames, then dark ones while its exposure settles, and the
  // first frame of the new size used to be taken. Now: a frame of about the wanted size (sized)
  // that isn't black, once its brightness has settled (within STILL.steady of the frame before)
  // or STILL.settleMs after the size arrived; past STILL.maxMs, whatever the camera gives.
  // luma: the frame's mean brightness 0..255, null where it can't be measured (taken as fine).
  var STILL = { black: 12, steady: 0.08, settleMs: 1500, maxMs: 4000 };
  function stillPick(st, sized, luma, now) {
    st = st || { t0: now, sizedAt: null, luma: null };
    var next = { t0: st.t0, sizedAt: st.sizedAt === null && sized ? now : st.sizedAt, luma: luma };
    var take = now - st.t0 >= STILL.maxMs;
    if (!take && sized) {
      if (luma === null) take = true;
      else if (luma >= STILL.black) {
        take = (st.luma !== null && Math.abs(luma - st.luma) <= Math.max(3, STILL.steady * st.luma)) ||
               now - next.sizedAt >= STILL.settleMs;
      }
    }
    return { st: next, take: take };
  }
  function capsIdx(caps) {
    return { up: { v: tierIndex('v', caps.up.v), a: tierIndex('a', caps.up.a) },
             down: { v: tierIndex('v', caps.down.v), a: tierIndex('a', caps.down.a) } };
  }

  // ---- call telemetry (reported over the chat socket; the admin page's Calls section) ----
  // Cumulative counters for one pair out of an RTCStatsReport's values (an array). The
  // connection in use comes from transport.selectedCandidatePairId, falling back to the
  // nominated succeeded pair (WebKit may not expose the former). Candidate TYPES only —
  // never addresses. avSkewMs: how far this person's voice plays ahead (+) or behind (-) their
  // picture here, from each receiver's estimatedPlayoutTimestamp (sender time now playing; Chrome
  // reports it only for an audio+video pair that shares a stream, i.e. one it lip-syncs).
  function collectStats(list) {
    var byId = {}, i, s, pairId = null, pair = null, aPlay = null, vPlay = null;
    var c = { inV: 0, inA: 0, outV: 0, outA: 0, recv: 0, lost: 0, jitterMs: null, level: 0,
              inH: null, inFps: null, outH: null, outFps: null, rttMs: null, cand: null, candRemote: null,
              avSkewMs: null, vFrames: null, aPkts: null };
    for (i = 0; i < list.length; i++) byId[list[i].id] = list[i];
    for (i = 0; i < list.length; i++) {
      s = list[i];
      if (s.type === 'inbound-rtp') {
        c.recv += s.packetsReceived || 0;
        c.lost += Math.max(0, s.packetsLost || 0);
        if (s.kind === 'video') {
          c.inV += s.bytesReceived || 0;
          if (s.frameHeight) c.inH = s.frameHeight;
          if (s.framesPerSecond) c.inFps = s.framesPerSecond;
          if (typeof s.framesDecoded === 'number') c.vFrames = s.framesDecoded;
          if (s.estimatedPlayoutTimestamp > 0) vPlay = s.estimatedPlayoutTimestamp;
        } else if (s.kind === 'audio') {
          c.inA += s.bytesReceived || 0;
          if (typeof s.jitter === 'number') c.jitterMs = Math.round(s.jitter * 1000);
          if (typeof s.audioLevel === 'number') c.level = s.audioLevel;
          if (typeof s.packetsReceived === 'number') c.aPkts = (c.aPkts || 0) + s.packetsReceived;
          if (s.estimatedPlayoutTimestamp > 0) aPlay = s.estimatedPlayoutTimestamp;
        }
      } else if (s.type === 'outbound-rtp') {
        if (s.kind === 'video') {
          c.outV += s.bytesSent || 0;
          if (s.frameHeight) c.outH = s.frameHeight;
          if (s.framesPerSecond) c.outFps = s.framesPerSecond;
        } else if (s.kind === 'audio') c.outA += s.bytesSent || 0;
      } else if (s.type === 'transport' && s.selectedCandidatePairId) {
        pairId = s.selectedCandidatePairId;
      }
    }
    pair = pairId ? byId[pairId] || null : null;
    if (!pair) {
      for (i = 0; i < list.length; i++) {
        s = list[i];
        if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded' &&
            (!pair || (s.bytesReceived || 0) > (pair.bytesReceived || 0))) pair = s;
      }
    }
    if (pair) {
      if (typeof pair.currentRoundTripTime === 'number') c.rttMs = Math.round(pair.currentRoundTripTime * 1000);
      var lc = byId[pair.localCandidateId], rc = byId[pair.remoteCandidateId];
      c.cand = (lc && lc.candidateType) || null;
      c.candRemote = (rc && rc.candidateType) || null;
    }
    if (aPlay !== null && vPlay !== null) c.avSkewMs = Math.round(aPlay - vPlay);
    return c;
  }
  // Rates between two collectStats() samples dtMs apart. A counter that went DOWN means the
  // pair was rebuilt in between: count from zero rather than report a negative rate.
  function statsDelta(prev, cur, dtMs) {
    var d = function (k) { var a = cur[k] || 0, b = (prev && prev[k]) || 0; return a >= b ? a - b : a; };
    var kbps = function (bytes) { return dtMs > 0 ? Math.round(bytes * 8 / dtMs) : 0; };   // bytes*8/ms = kbps
    var recv = d('recv'), lost = d('lost');
    return { inKbps: kbps(d('inV') + d('inA')), outKbps: kbps(d('outV') + d('outA')),
             inAudioKbps: kbps(d('inA')), outAudioKbps: kbps(d('outA')),
             lossPct: recv + lost > 0 ? Math.round(lost * 1000 / (recv + lost)) / 10 : 0 };
  }

  // Lip sync backstop (2026-10-12). Once a person's audio and video share a stream (attachLocal),
  // the browser re-aligns them every second by itself; this is for when that still fails. One
  // stats sample a second; only samples with a skew and a MOVING picture count (a camera that's
  // off or frozen reads as no answer, not as drift). AV.n bad samples in a row -> rebuild that
  // pair (a reload, for just that one person), at most once per AV.gapMs.
  // Audio in DTX (withDtx) sends next to nothing in silence and its playout estimate stands still:
  // a sample counts only while the sound flows too (AV.aPkts packets since the last, ~1 s), and one
  // in silence is skipped, not a reset (sampleStats).
  var AV = { badMs: 400, n: 30, gapMs: 300000, aPkts: 40 };
  function avWatch(st, skewMs, moving, now) {
    var healAt = st ? st.healAt : null;
    if (!moving || typeof skewMs !== 'number') return { n: 0, healAt: healAt, heal: false };
    var n = Math.abs(skewMs) > AV.badMs ? (st ? st.n : 0) + 1 : 0;
    if (n >= AV.n && (healAt === null || now - healAt >= AV.gapMs)) return { n: 0, healAt: now, heal: true };
    return { n: n, healAt: healAt, heal: false };
  }

  // Opus DTX for mesh audio (the SFU path sets dtx itself): `usedtx=1` in the Opus fmtp of the
  // description this side SENDS asks the other side's encoder to stop sending in silence (a call is
  // mostly silent: everyone listens to the movie; the voice gate already outputs near-silence).
  // It's a receive preference, so only this side -- which judges lip sync knowing it (sampleStats)
  // -- gets DTX; a peer on older code never receives it. No-op for a line that already says so.
  function withDtx(sdp) {
    if (typeof sdp !== 'string') return sdp;
    var nl = sdp.indexOf('\r\n') >= 0 ? '\r\n' : '\n', lines = sdp.split(nl), pts = {}, i, m;
    for (i = 0; i < lines.length; i++) if ((m = /^a=rtpmap:(\d+) opus\/48000/i.exec(lines[i]))) pts[m[1]] = false;
    for (i = 0; i < lines.length; i++) {
      m = /^a=fmtp:(\d+) (.*)$/.exec(lines[i]);
      if (!m || !(m[1] in pts)) continue;
      pts[m[1]] = true;
      if (!/(^|;)\s*usedtx=/.test(m[2])) lines[i] += ';usedtx=1';
    }
    for (i = lines.length - 1; i >= 0; i--) {
      m = /^a=rtpmap:(\d+) opus\/48000/i.exec(lines[i]);
      if (m && pts[m[1]] === false) lines.splice(i + 1, 0, 'a=fmtp:' + m[1] + ' usedtx=1');
    }
    return lines.join(nl);
  }
  function dtxDesc(d) { return d && d.sdp ? { type: d.type, sdp: withDtx(d.sdp) } : d; }

  // Everyone in the call (at least two people, grace included) has call photos on.
  function photosAllOn(members) {
    if (!members || members.length < 2) return false;
    for (var i = 0; i < members.length; i++) if (members[i].photos !== true) return false;
    return true;
  }

  var helpers = { VIDEO: VIDEO, AUDIO: AUDIO, MOVIE_V: MOVIE_V, tierIndex: tierIndex, encodingFor: encodingFor,
                  collectStats: collectStats, statsDelta: statsDelta, AV: AV, avWatch: avWatch, tierForDisplay: tierForDisplay, displayTier: displayTier,
                  receiveCeil: receiveCeil, effectiveCap: effectiveCap, pressureFromHealth: pressureFromHealth,
                  shedOrder: shedOrder, initialAdapt: initialAdapt, initialPeerDown: initialPeerDown, nextTier: nextTier,
                  newCallId: newCallId, isOfferer: isOfferer, isPolite: isPolite, sigRoute: sigRoute,
                  parseCaps: parseCaps, capsJson: capsJson, capsFromUi: capsFromUi, capsIdx: capsIdx, rejoinPlan: rejoinPlan,
                  captureTarget: captureTarget, holdForPhotos: holdForPhotos, photoSize: photoSize, STILL: STILL, stillPick: stillPick, photosAllOn: photosAllOn,
                  withDtx: withDtx };
  if (typeof module !== 'undefined' && module.exports) { module.exports = helpers; }
  if (typeof window === 'undefined') return;   // node import stops here
  window.__WP_CALL_TEST__ = helpers;

  if (window.__wpCallStarted) return;
  window.__wpCallStarted = true;

  // ---- browser half ----
  var GRACE_MS = 15000;          // ICE failed/disconnected this long -> the peer is gone
  var CONNECT_MS = 20000;        // a pair that never reached "connected" is rebuilt after this
  var RESTART_QUIET_MS = 5000;   // an offerer's fresh, still-connecting pc ignores restart requests
  var RECREATE_COOLDOWN_MS = 3000;
  var TICK_MS = 1000;
  var EMIT_COALESCE_MS = 40;     // the peers' getStats answers of one tick land within this
  var REPORT_MS = 30000;         // one call-stats report per pair this often
  var CAM = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
  var CAM_FULL = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
  // call photos (spec 2026-10-10): relayed by the server in base64 parts, never stored there
  var PHOTO_MAX = { w: 3840, h: 2160 };
  var PHOTO_PART = 192 * 1024;   // base64 chars per call-photo-part frame (server cap 256 KB)
  var PHOTO_WAIT_MS = 20000;     // a photo that hasn't arrived by then has failed
  var SFU_CONNECT_MS = 8000;     // LiveKit signaling + first media path, else the room goes mesh
  var SFU_STATS_MS = 5000;
  var SFU_RECONNECT_MS = 10000;  // LiveKit's own reconnecting this long -> give up on it (fresh token / fall back)

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  // Maps keyed by what other people choose (call ids, user names) have no prototype: a peer
  // called "constructor" or "hasOwnProperty" read Object's built-ins out of a plain {} and froze
  // every other member's call (review 2026-10-10). Iterate them with own(), never .hasOwnProperty.
  function dict() { return Object.create(null); }
  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  // the rejoin mark is per TAB (sessionStorage): a reload keeps it, another tab never sees it
  var REJOIN_KEY = 'wp_call_rejoin';
  function rejoinMark(v) {
    try { if (v) sessionStorage.setItem(REJOIN_KEY, JSON.stringify(v)); else sessionStorage.removeItem(REJOIN_KEY); } catch (e) {}
  }
  // One shot, once the room is known: the plan (and the mark is spent either way).
  function takeRejoin() {
    if (S.rejoinChecked || !S.lastRoom) return null;
    S.rejoinChecked = true;
    var mark = null;
    try { mark = JSON.parse(sessionStorage.getItem(REJOIN_KEY) || 'null'); } catch (e) {}
    rejoinMark(null);
    return S.inCall ? null : rejoinPlan(mark, S.lastRoom, Date.now());
  }
  function log() { try { if (window.__wpCallDebug) console.debug.apply(console, ['[call]'].concat([].slice.call(arguments))); } catch (e) {} }

  var S = {
    send: null, id: null, inCall: false, joining: null,
    local: null, mic: true, cam: false,
    // chosen devices (deviceId, '' = system default) and whether the chosen one was missing
    dev: { mic: lsGet('wp_dev_mic') || '', cam: lsGet('wp_dev_cam') || '', spk: lsGet('wp_dev_spk') || '' },
    devMiss: { mic: false, cam: false, spk: false },
    // the browser's own mic processing; echo cancellation off = the old "Headphones" setting
    proc: { ns: lsGet('wp_mic_ns') !== '0', agc: lsGet('wp_mic_agc') !== '0',
            ec: lsGet('wp_mic_ec') !== null ? lsGet('wp_mic_ec') !== '0' : lsGet('wp_call_hp') !== '1' },
    // per-person playback on THIS side only, by user name: { user: { v: 0..1, m: muted } }
    vol: parseVol(lsGet('wp_call_vol')),
    caps: parseCaps(lsGet('wp_call_caps')),
    // what wins on THIS viewer's link when the movie's buffer drains: 'movie' (the call sheds)
    // or 'cams' (the call never sheds for the movie; the movie's own quality still adapts)
    prio: lsGet('wp_call_prio') === 'cams' ? 'cams' : 'movie', refreshedAt: 0,
    // pure call (the overlay owns the setting and says so: setPure): this viewer's receive
    // ceiling goes from 720p to 1080p. capH = the camera's capture height (captureTarget).
    pure: false, capH: 720, fullAt: null, capBusy: false,
    // the CALL's pure mode (server-owned: anyone in the call switches it for everyone), who
    // switched it last and whether that paused the movie -- from call-state / joined
    roomPure: { on: false, by: '', paused: false, live: false },
    // call photos: my setting (off by default; everyone in the call must have it on), photos I
    // asked for (by request id), whether my camera is busy taking one
    photos: lsGet('wp_call_photos') === '1', photoReq: {}, photoBusy: false, photoListeners: [],
    headphones: false,
    displayV: MOVIE_V,           // receive cap from how big the pictures are shown (setDisplayHeight)
    members: [], limit: null, full: false,
    peers: dict(), myPressure: 0, sentPressure: -1, listeners: [], timer: null,
    room: null, lastRoom: null, closedAt: dict(), avWatch: dict(), audioBlocked: false, forceId: null,
    // 'mesh' | 'sfu' once the server has said (call-ok / call-state); null while joining
    mode: null, lk: null, lkGen: 0, sfuAvail: false, lkRetry: 0, pendingRtc: [],
    // voice isolation (RNNoise): want = the setting; state off|starting|on|failed; while on,
    // `track` (processed) is what peers get and the raw mic stays for mute/meter/headphones
    vi: { want: lsGet('wp_voiceiso') === '1', state: 'off', gen: 0, ac: null, node: null, src: null, track: null, err: null }
  };

  S.headphones = !S.proc.ec;
  function parseVol(json) {
    var out = dict(), o = null;
    try { o = JSON.parse(json || '{}'); } catch (e) {}
    if (o && typeof o === 'object') for (var k in o) if (own(o, k) && o[k] && typeof o[k] === 'object') out[k] = o[k];
    return out;
  }
  function track(kind) {
    if (!S.local) return null;
    var t = kind === 'audio' ? S.local.getAudioTracks() : S.local.getVideoTracks();
    return t.length ? t[0] : null;
  }
  // What peers receive: the voice-isolated mic while it's running, else the raw one. The ONE
  // place that decides — attachLocal (new pairs) and voice-isolation changes (live pairs) both
  // go through it.
  function sendTrack(kind) {
    if (kind === 'audio' && S.vi.state === 'on' && S.vi.track) return S.vi.track;
    return track(kind);
  }
  function setAudioSend() {
    if (S.mode === 'sfu') { sfuPublish(); return; }
    var t = sendTrack('audio');
    for (var id in S.peers) {
      if (!own(S.peers, id)) continue;
      var tr = S.peers[id].tx.audio;
      if (tr && tr.sender.track !== t) tr.sender.replaceTrack(t).then(null, function (e) { log('replaceTrack', e); reportError('audio', e); });
    }
  }
  function wsSend(obj) { try { if (S.send) S.send(obj); } catch (e) { log('send failed', e); } }
  // What the server keeps about me in the roster: camera, mic, and whether I allow call photos.
  function mediaFrame() { return { type: 'call-media', cam: S.cam, mic: S.mic, photos: S.photos }; }
  function joinFrame(mode) {
    var f = { type: 'call-join', id: S.id, cam: S.cam, mic: S.mic, sfu: true, photos: S.photos };
    // a resume (mode given) also says whether the call was in pure mode: after a server restart
    // the first one back restores it, as it restores the routing mode
    if (mode !== undefined) { f.mode = mode; f.pure = !!S.roomPure.on; }
    return f;
  }
  function memberOf(id) {
    for (var i = 0; i < S.members.length; i++) if (S.members[i].id === id) return S.members[i];
    return null;
  }

  // ---- snapshot for the UI ----
  function snapshot() {
    var peers = dict();
    for (var id in S.peers) {
      if (!own(S.peers, id)) continue;
      var p = S.peers[id], m = memberOf(id);
      if (m) { p.user = m.user; p.nick = m.nick; p.remoteCam = !!m.cam; p.remoteMic = !!m.mic; p.grace = !!m.grace; p.photos = m.photos === true; }
      if (p.audioEl) applyVol(p);                    // the name (the volume's key) may be new
      var vt = p.remote.getVideoTracks()[0];
      peers[id] = { stream: p.remote, state: p.sfu ? p.state : p.pc.connectionState, name: (p.nick || p.user || ''),
                    user: p.user || '', hasVideo: !!(p.remoteCam && vt && !vt.muted),
                    flowing: !!(vt && !vt.muted && vt.readyState === 'live'),
                    remoteCam: !!p.remoteCam, remoteMic: p.remoteMic !== false, grace: !!p.grace,
                    tier: { v: p.applied.v, a: p.applied.a }, inTier: p.inTier, level: p.level || 0,
                    vol: (S.vol[p.user] || { v: 1 }).v, localMute: !!(S.vol[p.user] && S.vol[p.user].m),
                    photos: !!p.photos, shooting: photoPending(id) };
    }
    var off = [];
    for (var i = 0; i < S.members.length; i++) if (S.members[i].photos !== true && S.members[i].id !== S.id) off.push(S.members[i].nick || S.members[i].user || 'guest');
    return { inCall: S.inCall, id: S.id, room: S.room, members: S.members.slice(), limit: S.limit, full: S.full, mode: S.mode,
             audioBlocked: S.audioBlocked,
             local: { stream: S.local, mic: S.mic, cam: S.cam, headphones: S.headphones,
                      voiceIso: { want: S.vi.want, state: S.vi.state, err: S.vi.err },
                      dev: { mic: S.dev.mic, cam: S.dev.cam, spk: S.dev.spk },
                      devMiss: { mic: S.devMiss.mic, cam: S.devMiss.cam, spk: S.devMiss.spk },
                      proc: { ns: S.proc.ns, ec: S.proc.ec, agc: S.proc.agc }, canSink: CAN_SINK },
             caps: JSON.parse(JSON.stringify(S.caps)), prio: S.prio, pressure: S.myPressure, peers: peers,
             pure: S.pure, capH: S.capH,
             roomPure: { on: S.roomPure.on, by: S.roomPure.by, paused: S.roomPure.paused, live: !!S.roomPure.live },
             // off = the OTHER people who haven't turned photos on (I can see my own setting)
             photos: { mine: S.photos, allOn: photosAllOn(S.members), off: off } };
  }
  // Stats move the speaking levels of every peer once a second, each in its own getStats answer:
  // one render for all of them (the overlay's renderCall is a whole-UI pass), not one per peer.
  function emitSoon() {
    if (S.emitT) return;
    S.emitT = setTimeout(function () { S.emitT = null; emit(); }, EMIT_COALESCE_MS);
  }
  function emit() {
    if (S.emitT) { clearTimeout(S.emitT); S.emitT = null; }
    var snap = snapshot();
    for (var i = 0; i < S.listeners.length; i++) { try { S.listeners[i](snap); } catch (e) { log('listener', e); reportError('ui', e); } }
  }

  // ---- signaling: the peer's own data channel once open, the chat socket before that ----
  // Every signaling message carries the sending pc's generation `g`, so a message from a pc the
  // receiver has already replaced (or that replaced the receiver's view) is recognized.
  function sig(peer, kind, data) {
    if (sigRoute(peer.ctl && peer.ctl.readyState, peer.pc.connectionState) === 'ctl') {
      try { peer.ctl.send(JSON.stringify({ t: 'sig', kind: kind, g: peer.gen, data: data })); return; } catch (e) {}
    }
    wsSend({ type: 'rtc', to: peer.id, kind: kind, data: { g: peer.gen, d: data } });
  }
  function ctlSend(peer, obj) {
    if (peer.ctl && peer.ctl.readyState === 'open') { try { peer.ctl.send(JSON.stringify(obj)); } catch (e) {} }
  }

  function incoming(id, kind, g, data) {
    if (!S.inCall || typeof id !== 'string' || id === S.id) return;
    // Only the server changes the mode (call-ok / call-state). Peer signaling that arrives while
    // the server hasn't said yet waits (a mesh room's members offer as soon as we're on the
    // roster); in a routed room it's stale and dropped.
    if (S.mode === 'sfu') return;
    if (S.mode === null) { if (S.pendingRtc.length < 200) S.pendingRtc.push([id, kind, g, data]); return; }
    var peer = S.peers[id];
    if (kind === 'restart') {
      // The answerer rebuilt its pc and needs a fresh offer (only offerers make them).
      if (!isOfferer(S.id, id)) return;
      if (peer) {
        if (peer.remoteGen === g) return;                                   // already talking to it
        if (!peer.everConnected && Date.now() - peer.createdAt < RESTART_QUIET_MS) return;   // offer in flight
        closePeer(id, 'restart requested');
      }
      ensurePeer(id, false);
      return;
    }
    if (kind === 'offer' && peer && peer.remoteGen && peer.remoteGen !== g) { closePeer(id, 'remote replaced'); peer = null; }
    if (!peer) peer = ensurePeer(id, false);
    if (kind === 'offer') peer.remoteGen = g;
    else if (kind === 'answer') { if (!peer.remoteGen) peer.remoteGen = g; else if (peer.remoteGen !== g) return; }
    else if (kind === 'ice' && peer.remoteGen && peer.remoteGen !== g) return;
    handleSig(peer, kind, data);
  }

  function handleSig(peer, kind, data) {
    var pc = peer.pc;
    if (kind === 'ice') {
      if (!data) return;
      pc.addIceCandidate(data).then(null, function (e) { if (!peer.ignoreOffer) log('ice', e); });
      return;
    }
    if (kind !== 'offer' && kind !== 'answer') return;
    var collision = kind === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
    peer.ignoreOffer = !peer.polite && collision;
    if (peer.ignoreOffer) return;
    pc.setRemoteDescription(data).then(function () {
      if (kind !== 'offer') { peer.negotiated = true; return; }
      attachLocal(peer);                                  // answerer: send on the offered transceivers
      return pc.setLocalDescription().then(function () {
        peer.negotiated = true;
        sig(peer, 'answer', dtxDesc(pc.localDescription.toJSON()));
      });
    }).then(null, function (e) { log('sdp', e); });
  }

  // Put our tracks on the (audio, video) transceivers. Offerer: at creation. Answerer: once the
  // offer created them. The video transceiver exists even with the camera off, so a camera
  // toggle is replaceTrack — never a renegotiation.
  // Both senders go in ONE stream (S.local, the same object all call long), before the answer is
  // made: a browser lip-syncs a person's audio and video only when they share a stream. The
  // answerer's used to go out in none ("a=msid:-"), so whoever joined first got the later
  // joiner's voice and picture drifting apart until a reload (2026-10-12).
  function attachLocal(peer) {
    var ts = peer.pc.getTransceivers();
    for (var i = 0; i < ts.length; i++) {
      var tr = ts[i], kind = tr.receiver && tr.receiver.track && tr.receiver.track.kind;
      if (!kind || tr.stopped) continue;
      if (tr.direction !== 'sendrecv') { try { tr.direction = 'sendrecv'; } catch (e) {} }
      if (!peer.tx[kind]) peer.tx[kind] = tr;
      if (!peer.grouped[kind] && S.local && typeof tr.sender.setStreams === 'function') {
        try { tr.sender.setStreams(S.local); peer.grouped[kind] = true; } catch (e) { log('setStreams', e); }
      }
      var t = sendTrack(kind);
      if (tr.sender.track !== t) tr.sender.replaceTrack(t).then(null, function (e) { log('replaceTrack', e); });
    }
  }

  // announce: a non-offerer that builds its pc on its own (roster, reconcile) asks the offerer
  // for a fresh offer; one built because an offer just arrived doesn't.
  function ensurePeer(id, announce) {
    if (S.peers[id]) return S.peers[id];
    // tailnet-only: host candidates (spike 1). window.__wpCallIce is a TEST hook (the direct vs
    // relayed benchmark, tests/e2e_call/relay_bench.js): {iceServers, iceTransportPolicy}.
    var pc = new RTCPeerConnection(window.__wpCallIce || { iceServers: [] });
    var peer = { id: id, pc: pc, ctl: null, polite: isPolite(S.id, id), makingOffer: false, negotiated: false,
                 ignoreOffer: false, remote: new MediaStream(), tx: {}, grouped: {}, audioEl: null,
                 peerDown: initialPeerDown(), peerP: 0, adapt: initialAdapt(), avFrames: null, avLast: null,
                 applied: { v: -1, a: -1 }, badSince: null, inTier: null, level: 0,
                 displayV: S.displayV, sentDown: null,
                 gen: newCallId(), remoteGen: null, createdAt: Date.now(), everConnected: false };
    S.peers[id] = peer;
    // negotiated, fixed id: both sides have it with no glare and no extra round trip
    peer.ctl = pc.createDataChannel('ctl', { negotiated: true, id: 0 });
    // call photos' bytes, peer to peer (a 4K still is MBs: over the chat socket it queued every
    // chat line and signaling frame behind it). Its own channel so ctl is never stuck behind one.
    // A negotiated channel opens whatever the other side runs, so it's used only when the request
    // says the requester has it (takePhoto's p2p); an older peer never gets a byte on it.
    peer.photoCh = pc.createDataChannel('photo', { negotiated: true, id: 1 });
    peer.photoCh.binaryType = 'arraybuffer';
    peer.photoCh.onmessage = function (e) { onPhotoData(peer, e.data); };
    peer.ctl.onopen = function () {
      peer.sentDown = null;
      sendDownCaps(peer);
      ctlSend(peer, { t: 'pressure', p: S.myPressure });
      emit();
    };
    peer.ctl.onmessage = function (e) { onCtl(peer, e.data); };
    peer.ctl.onclose = function () { if (S.peers[id] === peer) closePeer(id, 'ctl closed'); };
    pc.onicecandidate = function (e) { if (e.candidate) sig(peer, 'ice', e.candidate.toJSON()); };
    pc.onnegotiationneeded = function () {
      // The answerer never starts the FIRST negotiation: its negotiated ctl channel alone
      // fires this event, and two first offers would just be glare to unwind.
      if (!peer.negotiated && !isOfferer(S.id, id)) return;
      peer.makingOffer = true;
      pc.setLocalDescription().then(function () { sig(peer, 'offer', dtxDesc(pc.localDescription.toJSON())); })
        .then(null, function (e) { log('offer', e); })
        .then(function () { peer.makingOffer = false; });
    };
    pc.ontrack = function (e) {
      if (peer.remote.getTracks().indexOf(e.track) === -1) peer.remote.addTrack(e.track);
      e.track.onunmute = emit; e.track.onmute = emit;
      if (e.track.kind === 'audio') playAudio(peer);
      emit();
    };
    pc.onconnectionstatechange = function () {
      var st = pc.connectionState;
      if (st === 'connected') { peer.badSince = null; peer.everConnected = true; }
      else if (st === 'disconnected' || st === 'failed') {
        if (peer.badSince === null) peer.badSince = Date.now();
        if (st === 'failed' && isOfferer(S.id, id)) { try { pc.restartIce(); } catch (e) {} }
      }
      emit();
    };
    if (isOfferer(S.id, id)) {
      // offerer: fixed transceiver order (audio, video) so both ends agree without inspection
      peer.tx.audio = pc.addTransceiver(sendTrack('audio') || 'audio', { direction: 'sendrecv', streams: S.local ? [S.local] : [] });
      peer.tx.video = pc.addTransceiver(track('video') || 'video', { direction: 'sendrecv', streams: S.local ? [S.local] : [] });
      if (S.local) peer.grouped = { audio: true, video: true };
    } else if (announce !== false) {
      sig(peer, 'restart', null);
    }
    emit();
    return peer;
  }

  // Remote voice plays from the TAB's document, never from the panel: moving the panel to the
  // popout (or collapsing the video area) can't interrupt anyone's audio.
  function playAudio(peer) {
    if (!peer.audioEl) {
      peer.audioEl = document.createElement('audio');
      peer.audioEl.autoplay = true;
      peer.audioEl.setAttribute('data-wp-call-audio', peer.id);
      peer.audioEl.style.display = 'none';
      (document.body || document.documentElement).appendChild(peer.audioEl);
    }
    if (peer.audioEl.srcObject !== peer.remote) peer.audioEl.srcObject = peer.remote;
    applySink(peer);
    applyVol(peer);
    var pr = peer.audioEl.play();
    if (pr && pr.then) pr.then(function () { refreshAudioBlocked(); },
                               function (e) { log('audio play', e); peer.audioBlocked = true; refreshAudioBlocked(); });
  }
  function refreshAudioBlocked() {
    var b = false;
    for (var id in S.peers) if (own(S.peers, id) && S.peers[id].audioBlocked && S.peers[id].audioEl && S.peers[id].audioEl.paused) b = true;
    if (b !== S.audioBlocked) { S.audioBlocked = b; emit(); }
  }
  // From a click ("tap to enable audio"): a user gesture lets the blocked elements play.
  function resumeAudio() {
    for (var id in S.peers) {
      if (!own(S.peers, id)) continue;
      var p = S.peers[id];
      if (p.audioEl) { p.audioBlocked = false; playAudio(p); }
    }
  }

  function closePeer(id, why) {
    var peer = S.peers[id];
    if (!peer) return;
    log('close peer', id, why);
    delete S.peers[id];
    S.closedAt[id] = Date.now();
    if (!peer.sfu) {
      try { peer.ctl.onclose = null; peer.ctl.close(); } catch (e) {}
      try { if (peer.photoCh) peer.photoCh.close(); } catch (e) {}
      try { peer.pc.close(); } catch (e) {}
    }
    boostOff(peer);
    if (peer.audioEl) { try { peer.audioEl.srcObject = null; peer.audioEl.remove(); } catch (e) {} }
    emit();
  }

  function onCtl(peer, raw) {
    var m = null;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'sig') incoming(peer.id, m.kind, m.g, m.data);
    else if (m.t === 'caps' && m.down) {
      var v = m.down.v, a = m.down.a;
      if (v >= 0 && v <= MAX.v && a >= 0 && a <= MAX.a && v === (v | 0) && a === (a | 0)) peer.peerDown = { v: v, a: a };
    } else if (m.t === 'pressure') {
      var p = m.p | 0;
      peer.peerP = Math.max(0, Math.min(3, p));
    } else if (m.t === 'bye') closePeer(peer.id, 'bye');
  }

  // ---- adaptation: 1 Hz, per link ----
  function applyEnc(peer, kind, idx) {
    var tr = peer.tx[kind];
    if (!tr || !tr.sender) return;
    var params = tr.sender.getParameters();
    if (!params.encodings || !params.encodings.length) return;      // not negotiated yet: retry next tick
    var vt = track('video'), h = 0;
    try { h = vt ? (vt.getSettings().height || 0) : 0; } catch (e) {}
    var enc = encodingFor(kind === 'video' ? 'v' : 'a', idx, h), e0 = params.encodings[0];
    e0.active = enc.active;
    if (enc.active) {
      e0.maxBitrate = enc.maxBitrate;
      if (kind === 'video') { e0.maxFramerate = enc.maxFramerate; e0.scaleResolutionDownBy = enc.scaleResolutionDownBy; }
    }
    var key = kind === 'video' ? 'v' : 'a';
    tr.sender.setParameters(params).then(function () { peer.applied[key] = idx; emit(); },
                                         function (err) { log('setParameters', kind, err); });
  }

  function tick() {
    if (!S.inCall) return;
    var now = Date.now();
    S.myPressure = S.prio === 'cams' ? 0 : pressureFromHealth(window.__wpPlayHealth, now);
    if (S.mode === 'sfu') { sfuTick(now); return; }
    if (S.mode !== 'mesh') return;
    var id;
    // Soft state: re-send pressure and receive caps every REFRESH_MS, so one lost or
    // mis-ordered message can't pin a link low for the rest of the night.
    if (now - S.refreshedAt >= REFRESH_MS) {
      S.refreshedAt = now; S.sentPressure = -1;
      for (id in S.peers) if (own(S.peers, id)) S.peers[id].sentDown = null;
      sendDownCaps();
    }
    if (S.myPressure !== S.sentPressure) {
      S.sentPressure = S.myPressure;
      for (id in S.peers) if (own(S.peers, id)) ctlSend(S.peers[id], { t: 'pressure', p: S.myPressure });
    }
    var up = capsIdx(S.caps).up, anyFull = false;
    for (id in S.peers) {
      if (!own(S.peers, id)) continue;
      var peer = S.peers[id];
      if (peer.badSince !== null && now - peer.badSince > GRACE_MS) { closePeer(id, 'ice gone'); continue; }
      if (!peer.everConnected && now - peer.createdAt > CONNECT_MS) { closePeer(id, 'connect timeout'); continue; }
      // my pressure throttles my upload; theirs throttles what I send into their downlink
      peer.adapt = nextTier(peer.adapt, Math.max(S.myPressure, peer.peerP), now);
      var eff = effectiveCap(up, peer.peerDown, peer.adapt);
      if (eff.v >= MAX.v) anyFull = true;
      if (eff.v !== peer.applied.v) applyEnc(peer, 'video', eff.v);
      if (eff.a !== peer.applied.a) applyEnc(peer, 'audio', eff.a);
      sampleStats(peer);
    }
    manageCapture(anyFull || holdForPhotos(S.photos, S.members, S.myPressure), now);
    reconcile(now);
  }

  // The camera runs at 720p unless someone is being sent 1080p (a pure-call viewer showing me
  // big) or call photos are on for everyone (holdForPhotos): then at 1080p, until
  // CAPTURE_HOLD_MS after the last such reason. The live track is
  // re-sized in place; a camera opened later (toggle, device switch) opens at S.capH.
  function manageCapture(anyFull, now) {
    var tg = captureTarget(anyFull, S.fullAt, now);
    S.fullAt = tg.fullAt;
    if (tg.h === S.capH || S.capBusy || S.photoBusy) return;
    var vt = track('video');
    if (!vt || !S.cam || !vt.applyConstraints) { S.capH = tg.h; return; }
    S.capBusy = true;
    var want = tg.h;
    vt.applyConstraints(sizeConstraints(want)).then(null, function (e) { reportError('capture size', e); }).then(function () {
      S.capBusy = false;
      S.capH = want;
      reapplyVideo();
      emit();
    });
  }
  // Every link's video encoding again: its scale-down depends on the camera's current height.
  function reapplyVideo() {
    for (var id in S.peers) if (own(S.peers, id) && S.peers[id].applied) S.peers[id].applied.v = -1;
  }

  // Every non-grace roster member we have no pair with gets one: rebuilds a pair after ICE loss,
  // a connect timeout or a lost first offer, with nobody clicking anything.
  function reconcile(now) {
    for (var i = 0; i < S.members.length; i++) {
      var m = S.members[i];
      if (m.id === S.id || m.grace || S.peers[m.id]) continue;
      if (S.closedAt[m.id] && now - S.closedAt[m.id] < RECREATE_COOLDOWN_MS) continue;
      ensurePeer(m.id, true);
    }
  }

  function sampleStats(peer) {
    peer.pc.getStats().then(function (r) {
      var list = [];
      r.forEach(function (s) { list.push(s); });
      var c = collectStats(list), now = Date.now();
      var changed = Math.abs(c.level - peer.level) > 0.02;
      peer.level = c.level;
      peer.inTier = c.inH ? { height: c.inH, fps: c.inFps } : null;
      var moving = noteAv(peer, c);
      var sound = c.aPkts !== null && peer.avAPkts != null && c.aPkts - peer.avAPkts >= AV.aPkts;
      peer.avAPkts = c.aPkts;
      maybeReport(peer, c, now);
      if (changed) emitSoon();
      if (S.peers[peer.id] !== peer) return;               // closed while getStats ran
      if (moving && !sound) return;                        // silence (DTX): no word on lip sync
      var w = S.avWatch[peer.id] = avWatch(S.avWatch[peer.id], c.avSkewMs, moving, now);
      if (w.heal) healAv(peer, c.avSkewMs);
    }, function () {});
  }
  // Whether the picture moved since the last sample, keeping its skew for the next report (the
  // latest, not the worst: the first seconds of every pair are off while the browser lines up).
  function noteAv(peer, c) {
    var moving = c.vFrames !== null && peer.avFrames !== null && c.vFrames > peer.avFrames;
    peer.avFrames = c.vFrames;
    if (moving && typeof c.avSkewMs === 'number') peer.avLast = c.avSkewMs;
    return moving;
  }
  // The pair has been out of lip sync for AV.n s: rebuild it, as a reload would. The bye closes
  // their side at once; both rosters then put the pair back (reconcile) in a few seconds.
  function healAv(peer, skewMs) {
    log('lip sync off', peer.id, skewMs, 'ms: rebuilding the pair');
    wsSend({ type: 'call-event', data: { ev: 'av-heal', detail: 'skew ' + skewMs + ' ms' } });
    ctlSend(peer, { t: 'bye' });
    closePeer(peer.id, 'lip sync');
  }
  // Every REPORT_MS per pair: rates since the last report + what this viewer has set up.
  // Layout fields come from the overlay (S.context), which owns those settings.
  function maybeReport(peer, c, now) {
    if (!peer.rep) { peer.rep = { c: c, t: now }; return; }
    if (now - peer.rep.t < REPORT_MS) return;
    var m = memberOf(peer.id), who = (m && m.user) || peer.user;
    var data = statsDelta(peer.rep.c, c, now - peer.rep.t);
    peer.rep = { c: c, t: now };
    var skew = peer.avLast;
    peer.avLast = null;
    if (!who) return;
    data.peer = who;
    if (typeof skew === 'number') data.avSkewMs = skew;
    ['rttMs', 'jitterMs', 'inH', 'inFps', 'outH', 'outFps', 'cand', 'candRemote'].forEach(function (k) {
      if (c[k] !== null && c[k] !== undefined) data[k] = typeof c[k] === 'number' ? Math.round(c[k] * 10) / 10 : c[k];
    });
    data.pressure = S.myPressure; data.hp = !!S.headphones; data.cam = !!S.cam; data.mic = !!S.mic;
    // which limit holds this link's video tier (0 off .. 3 high): what I send (tierV) =
    // min(my upload cap, their receive cap peerDownV, adaptation adaptV from max(my pressure,
    // their pressure peerP)); dispV = the tier their picture on MY screen asks for
    data.prio = S.prio;
    if (peer.applied) data.tierV = peer.applied.v;
    if (peer.adapt) data.adaptV = peer.adapt.v;
    if (peer.peerDown) data.peerDownV = peer.peerDown.v;
    if (typeof peer.peerP === 'number') data.peerP = peer.peerP;
    if (typeof peer.displayV === 'number') data.dispV = peer.displayV;
    data.ns = !!S.proc.ns; data.ec = !!S.proc.ec; data.agc = !!S.proc.agc;
    data.voiceIso = voiceIsoState();
    data.mode = S.mode || 'mesh';
    // the camera's real height (a camera another page also holds can't be raised: capH says 1080, this 720)
    var cvt = track('video'), ch = 0;
    try { ch = cvt ? cvt.getSettings().height || 0 : 0; } catch (e) {}
    data.pure = !!S.pure; data.capH = ch || S.capH;
    try { var ctx = S.context && S.context(); for (var k in ctx) if (own(ctx, k)) data[k] = ctx[k]; } catch (e) {}
    wsSend({ type: 'call-stats', data: data });
  }
  // Errors the call code would otherwise swallow, as call-events (at most one per message a
  // minute; the server rate-limits too).
  var reported = {};
  function reportError(where, e) {
    var msg = where + ': ' + ((e && (e.name || e.message)) || String(e));
    var now = Date.now();
    if (reported[msg] && now - reported[msg] < 60000) return;
    reported[msg] = now;
    wsSend({ type: 'call-event', data: { ev: 'error', err: String((e && e.name) || 'Error'), detail: msg.slice(0, 200) } });
  }
  // ---- devices ----
  function audioConstraints(exact) {
    var a = { echoCancellation: S.proc.ec, noiseSuppression: S.proc.ns, autoGainControl: S.proc.agc };
    if (exact && S.dev.mic) a.deviceId = { exact: S.dev.mic };
    return a;
  }
  function sizeConstraints(h) {
    var c = h >= 1080 ? CAM_FULL : CAM;
    return { width: c.width, height: c.height, frameRate: c.frameRate };
  }
  function videoConstraints(exact) {
    var v = sizeConstraints(S.capH);
    if (exact && S.dev.cam) v.deviceId = { exact: S.dev.cam };
    return v;
  }
  var GONE = { OverconstrainedError: 1, NotFoundError: 1 };
  // getUserMedia with the chosen devices; a chosen device that isn't there (unplugged, or a
  // stale id) falls back to the system default. The choice is KEPT (plugging it back in and
  // picking again works); devMiss says what happened.
  function getMedia(audio, video) {
    // An http:// page (not localhost) is an insecure context: no navigator.mediaDevices at all.
    // Calling through it threw out of join() before any promise, so the Join button did nothing
    // and reported nothing on a plain-http address.
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      var ie = new Error(window.isSecureContext === false ? 'insecure page' : 'no media devices');
      ie.name = window.isSecureContext === false ? 'InsecureContextError' : 'NotSupportedError';
      return Promise.reject(ie);
    }
    var want = { audio: audio ? audioConstraints(true) : false, video: video ? videoConstraints(true) : false };
    return navigator.mediaDevices.getUserMedia(want).then(function (st) {
      if (audio) S.devMiss.mic = false;
      if (video) S.devMiss.cam = false;
      return st;
    }, function (e) {
      var picked = (audio && S.dev.mic) || (video && S.dev.cam);
      if (!picked || !e || !GONE[e.name]) throw e;
      return navigator.mediaDevices.getUserMedia({ audio: audio ? audioConstraints(false) : false,
                                                   video: video ? videoConstraints(false) : false }).then(function (st) {
        if (audio && S.dev.mic) S.devMiss.mic = true;
        if (video && S.dev.cam) S.devMiss.cam = true;
        wsSend({ type: 'call-event', data: { ev: 'device-lost', detail: 'chosen ' + (audio ? 'mic' : 'camera') + ' not found, using default' } });
        return st;
      });
    });
  }
  // A live device that goes away (unplugged) ends its track: pick up the default instead.
  function watchEnded(t, kind) {
    t.addEventListener('ended', function () {
      if (!S.inCall || track(kind === 'mic' ? 'audio' : 'video') !== t) return;
      S.devMiss[kind] = true;
      wsSend({ type: 'call-event', data: { ev: 'device-lost', detail: kind + ' ended' } });
      if (kind === 'mic') reacquireMic();
      else reacquireCam().then(null, function () { setCam(false); });
    });
  }
  // Swap the raw mic for a fresh one (device or processing change): S.local keeps ONE audio
  // track; voice isolation keeps its context and processed track and only moves its source.
  // breakFirst: close the old mic BEFORE opening the new one. Needed for a processing change on
  // the same device: while the old capture is open Chrome hands the new track that capture's
  // processing (echo cancellation stayed off; checked 2026-09-28). Costs a moment of silence;
  // a device switch keeps make-before-break.
  function reacquireMic(breakFirst) {
    if (!S.inCall || !S.local) return Promise.resolve();
    if (breakFirst) { var was = track('audio'); if (was) was.stop(); }
    return getMedia(true, false).then(function (st) {
      var nt = st.getAudioTracks()[0];
      if (!S.inCall || !S.local) { nt.stop(); return; }
      var old = track('audio');
      if (old) { S.local.removeTrack(old); old.stop(); }
      S.local.addTrack(nt);
      nt.enabled = S.mic;
      watchEnded(nt, 'mic');
      if (S.vi.node && S.vi.ac) rebindVoiceIso();
      else setAudioSend();
      emit();
    }, function (e) { reportError('mic', e); emit(); throw e; });
  }
  function reacquireCam() {
    if (!S.inCall || !S.cam) return Promise.resolve();
    return getMedia(false, true).then(function (st) {
      var nt = st.getVideoTracks()[0];
      if (!S.inCall || !S.cam) { nt.stop(); return; }
      var old = track('video');
      if (old) { S.local.removeTrack(old); old.stop(); }
      S.local.addTrack(nt);
      watchEnded(nt, 'cam');
      setVideoTrack(nt);
      reapplyVideo();
      emit();
    });
  }
  function setDevice(kind, id) {
    if (!(kind in S.dev)) return Promise.resolve();
    S.dev[kind] = id || '';
    S.devMiss[kind] = false;
    lsSet('wp_dev_' + kind, S.dev[kind]);
    wsSend({ type: 'call-event', data: { ev: 'device-switch', detail: kind } });
    if (kind === 'spk') { for (var p in S.peers) if (own(S.peers, p)) applySink(S.peers[p]); emit(); return Promise.resolve(); }
    emit();
    return kind === 'mic' ? reacquireMic() : reacquireCam();
  }
  function setMicProcessing(p) {
    ['ns', 'ec', 'agc'].forEach(function (k) {
      if (p && k in p) { S.proc[k] = !!p[k]; lsSet('wp_mic_' + k, S.proc[k] ? '1' : '0'); }
    });
    S.headphones = !S.proc.ec;
    lsSet('wp_call_hp', S.headphones ? '1' : '0');
    // Chrome accepts applyConstraints for these and changes nothing (checked 2026-09-28):
    // they only take effect on a freshly opened mic.
    if (S.inCall) return reacquireMic(true).then(null, function () {});
    emit();
    return Promise.resolve();
  }
  function listDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return Promise.resolve({ mic: [], cam: [], spk: [], labeled: false });
    return navigator.mediaDevices.enumerateDevices().then(function (ds) {
      var out = { mic: [], cam: [], spk: [], labeled: false };
      ds.forEach(function (d) {
        var k = d.kind === 'audioinput' ? 'mic' : d.kind === 'videoinput' ? 'cam' : d.kind === 'audiooutput' ? 'spk' : null;
        if (!k || !d.deviceId) return;
        if (d.label) out.labeled = true;
        out[k].push({ id: d.deviceId, label: d.label || '' });
      });
      return out;
    });
  }
  // ---- speaker + per-person volume (remote voices play from per-peer <audio> elements) ----
  var CAN_SINK = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
  var CAN_SINK_CTX = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
  function applySink(peer) {
    if (boostCtx && CAN_SINK_CTX && boostCtx.sinkId !== (S.dev.spk || '')) boostCtx.setSinkId(S.dev.spk || '').then(null, function () {});
    var el = peer && peer.audioEl;
    if (!el || !CAN_SINK || el.sinkId === (S.dev.spk || '')) return;
    el.setSinkId(S.dev.spk || '').then(function () { S.devMiss.spk = false; }, function (e) {
      log('setSinkId', e);
      if (S.dev.spk) { S.devMiss.spk = true; el.setSinkId('').then(null, function () {}); emit(); }
    });
  }
  // Per-person volume, 0..VOL_MAX. Up to 1 it's the voice's own <audio> element. Past 1 an element
  // can't go, so the voice goes through a gain and a soft clipper (exactly linear below ~-4 dBFS,
  // rounded peaks above: no DynamicsCompressor, whose own make-up gain made 1.5x come out 0.9x) in a
  // playback AudioContext on the chosen speaker; the element stays playing but muted, because
  // Chrome feeds Web Audio a remote WebRTC stream only while an element plays it. Until that
  // context runs (it needs a click after a reload), a boosted voice plays at 100%.
  var VOL_MAX = 2;
  var boostCtx = null, clipCurve = null;
  // the clipper's curve over its input domain ±1, which is the voice scaled by 1/VOL_MAX
  function softClip() {
    if (clipCurve) return clipCurve;
    var n = 4097, c = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var u = (i / (n - 1) * 2 - 1) * VOL_MAX, a = Math.abs(u);
      c[i] = a <= 0.6 ? u : (u < 0 ? -1 : 1) * (0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
    }
    return (clipCurve = c);
  }
  function boostContext() {
    if (boostCtx || !window.AudioContext) return boostCtx;
    try { boostCtx = new AudioContext(); } catch (e) { return null; }
    if (CAN_SINK_CTX && S.dev.spk) boostCtx.setSinkId(S.dev.spk).then(null, function () {});
    boostCtx.onstatechange = function () { for (var id in S.peers) if (own(S.peers, id)) applyVol(S.peers[id]); };
    return boostCtx;
  }
  // A boosted voice after a reload: the call rejoins with no click, so the context can't start
  // yet (the voice plays at 100% meanwhile); the next click anywhere starts it.
  var boostWaiting = false;
  function boostOnClick() {
    if (boostWaiting) return;
    boostWaiting = true;
    document.addEventListener('pointerdown', function () {
      boostWaiting = false;
      if (boostCtx) boostCtx.resume().then(function () { for (var id in S.peers) if (own(S.peers, id)) applyVol(S.peers[id]); }, function () {});
    }, { once: true, capture: true });
  }
  function boostOff(peer) {
    var b = peer.boost;
    if (!b) return;
    peer.boost = null;
    try { b.src.disconnect(); b.gain.disconnect(); b.lim.disconnect(); } catch (e) {}
  }
  function applyVol(peer) {
    if (!peer || !peer.audioEl) return;
    var who = peer.user || (memberOf(peer.id) || {}).user, pv = who && S.vol[who];
    var v = pv && typeof pv.v === 'number' && isFinite(pv.v) ? Math.max(0, Math.min(VOL_MAX, pv.v)) : 1;
    if (pv && pv.m) v = 0;
    var tr = v > 1 && peer.remote ? peer.remote.getAudioTracks()[0] : null, ctx = tr ? boostContext() : null;
    if (ctx && ctx.state !== 'running') { ctx.resume().then(null, function () {}); boostOnClick(); ctx = null; }
    if (!ctx) {                                          // the element alone (a NaN volume throws, and froze emit())
      boostOff(peer);
      // undo only our own mute: something else may mute it on purpose (e2e_call's harness mutes
      // every element it plays; unmuting it there made the voice's level move, the level emits,
      // and each render restarted a paused camera tile before the tile watchdog could see it)
      if (peer.boostMuted) { peer.boostMuted = false; peer.audioEl.muted = false; }
      peer.audioEl.volume = Math.min(1, v);
      return;
    }
    var b = peer.boost;
    if (!b || b.track !== tr) {                         // (a new track after a renegotiation: a new source)
      boostOff(peer);
      var src = ctx.createMediaStreamSource(new MediaStream([tr])), gain = ctx.createGain(), lim = ctx.createWaveShaper();
      lim.curve = softClip();
      src.connect(gain); gain.connect(lim); lim.connect(ctx.destination);
      b = peer.boost = { src: src, gain: gain, lim: lim, track: tr, v: 0 };
    }
    b.v = v;
    b.gain.gain.value = v / VOL_MAX;                    // (the curve scales it back up by VOL_MAX)
    peer.audioEl.volume = 1;
    if (!peer.audioEl.muted) { peer.audioEl.muted = true; peer.boostMuted = true; }
  }
  function setPeerVolume(user, v, muted) {
    if (!user) return;
    if (v > 1) boostContext();                          // created during the slider's own input (a gesture)
    if (boostCtx && boostCtx.state !== 'running') boostCtx.resume().then(null, function () {});
    var cur = S.vol[user] || { v: 1, m: false };
    S.vol[user] = { v: v === undefined || v === null ? cur.v : Math.max(0, Math.min(VOL_MAX, +v)), m: muted === undefined ? cur.m : !!muted };
    if (S.vol[user].v === 1 && !S.vol[user].m) delete S.vol[user];
    lsSet('wp_call_vol', JSON.stringify(S.vol));
    for (var id in S.peers) if (own(S.peers, id)) applyVol(S.peers[id]);
    emit();
  }
  // A short tone through the chosen speaker, from the user's click.
  function testSpeaker() {
    var rate = 48000, n = Math.round(rate * 0.6), buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
    var w = function (o, str) { for (var i = 0; i < str.length; i++) dv.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true);
    dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) {
      var env = Math.min(1, i / 2400, (n - i) / 2400);                 // no clicks at the ends
      dv.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * 660 * i / rate) * 0.25 * env * 32767), true);
    }
    var url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    var a = new Audio(url);
    var go = function () { return a.play().then(null, function () {}); };
    var done = function () { setTimeout(function () { URL.revokeObjectURL(url); }, 2000); };
    if (CAN_SINK && S.dev.spk) return a.setSinkId(S.dev.spk).then(go, go).then(done);
    return go().then(done);
  }

  function voiceIsoState() { return S.vi.state === 'on' ? 'on' : S.vi.state === 'failed' ? 'failed' : 'off'; }

  // ---- voice isolation: the mic through RNNoise (vendored worklet + wasm, served beside us) ----
  // RNNoise runs at 48 kHz in an AudioWorklet: raw mic -> worklet -> MediaStreamDestination,
  // whose track replaces the sent audio. The AudioContext must be created during the user's
  // click (join, or the setting): one created later can stay 'suspended', and a suspended
  // context sends SILENCE while everything looks fine — so it's confirmed running, or we
  // fall back to the raw mic and say so.
  var VI_ID = '@sapphi-red/web-noise-suppressor/rnnoise';
  var SIMD_PROBE = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];
  function viContext() {
    if (!window.AudioContext || !window.AudioWorkletNode) return null;
    try { return new AudioContext({ sampleRate: 48000 }); } catch (e) { return null; }
  }
  function whenRunning(ac, ms) {
    if (ac.state === 'running') return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error('audio context ' + ac.state)); }, ms);
      ac.onstatechange = function () { if (ac.state === 'running') { clearTimeout(t); resolve(); } };
      ac.resume().then(null, function () {});
    });
  }
  function startVoiceIso(ac) {
    var raw = track('audio');
    if (!S.inCall || !raw) { if (ac) ac.close().then(null, function () {}); return; }
    stopVoiceIso(true);
    var gen = ++S.vi.gen;
    if (!ac) ac = viContext();
    if (!ac) { viFailed(null, new Error('AudioWorklet unsupported')); return; }
    S.vi.state = 'starting'; S.vi.err = null; S.vi.ac = ac;
    emit();
    var base = (window.__wpBase || '').replace(/\/+$/, '');
    var simd = false;
    try { simd = WebAssembly.validate(new Uint8Array(SIMD_PROBE)); } catch (e) {}
    Promise.all([
      ac.audioWorklet.addModule(base + '/rnnoise-worklet.js'),
      fetch(base + (simd ? '/rnnoise_simd.wasm' : '/rnnoise.wasm')).then(function (r) {
        if (!r.ok) throw new Error('wasm ' + r.status);
        return r.arrayBuffer();
      })
    ]).then(function (res) {
      if (gen !== S.vi.gen) return;                     // turned off / restarted meanwhile
      // gate: also turn down what RNNoise leaves between words, on its own voice probability
      // (our patch to the vendored worklet; an older cached worklet ignores it)
      var node = new AudioWorkletNode(ac, VI_ID, { processorOptions: { maxChannels: 1, wasmBinary: res[1], gate: true } });
      var cur = track('audio') || raw;                    // the mic may have been swapped meanwhile
      var src = ac.createMediaStreamSource(new MediaStream([cur]));
      var dst = ac.createMediaStreamDestination();
      src.connect(node); node.connect(dst);
      S.vi.node = node; S.vi.src = src; S.vi.track = dst.stream.getAudioTracks()[0];
      S.vi.track.enabled = S.mic;
      return whenRunning(ac, 1500).then(function () {
        if (gen !== S.vi.gen) return;
        S.vi.state = 'on';
        setAudioSend();
        wsSend({ type: 'call-event', data: { ev: 'voiceiso-on', detail: simd ? 'simd' : 'plain' } });
        emit();
      });
    }).then(null, function (e) { if (gen === S.vi.gen) viFailed(gen, e); });
  }
  // The mic was swapped under a running voice isolation: same context/worklet/processed track
  // (peers keep receiving it untouched), only the source moves to the new raw mic.
  function rebindVoiceIso() {
    var v = S.vi, raw = track('audio');
    if (!v.ac || !v.node || !raw) return;
    if (v.src) { try { v.src.disconnect(); } catch (e) {} }
    v.src = v.ac.createMediaStreamSource(new MediaStream([raw]));
    v.src.connect(v.node);
  }
  function viFailed(gen, e) {
    log('voice isolation', e);
    stopVoiceIso(true);
    S.vi.state = 'failed'; S.vi.err = String((e && (e.message || e.name)) || e);
    setAudioSend();                                     // back to the raw mic
    wsSend({ type: 'call-event', data: { ev: 'voiceiso-fail', err: String((e && e.name) || 'Error'), detail: S.vi.err.slice(0, 200) } });
    emit();
  }
  // Release everything (worklet, nodes, the processed track, the context); the sent audio goes
  // back to the raw mic. quiet: no state change/emit (a restart or a fall-back follows).
  function stopVoiceIso(quiet) {
    var v = S.vi;
    if (v.node) { try { v.node.port.postMessage('destroy'); v.node.disconnect(); } catch (e) {} }
    if (v.src) { try { v.src.disconnect(); } catch (e) {} }
    var had = !!v.track;
    if (v.track) { try { v.track.stop(); } catch (e) {} }
    if (v.ac) { try { v.ac.close().then(null, function () {}); } catch (e) {} }
    v.node = v.src = v.track = v.ac = null;
    if (quiet) return;
    v.gen++;
    v.state = 'off';
    if (had) setAudioSend();
    emit();
  }
  // Start voice isolation from the next click/key anywhere on the page (a join without one).
  function viOnGesture() {
    var go = function () {
      document.removeEventListener('pointerdown', go, true); document.removeEventListener('keydown', go, true);
      if (S.inCall && S.vi.want && S.vi.state !== 'on' && S.vi.state !== 'starting') startVoiceIso(viContext());
    };
    document.addEventListener('pointerdown', go, true); document.addEventListener('keydown', go, true);
  }
  function setVoiceIso(on) {
    S.vi.want = !!on;
    lsSet('wp_voiceiso', S.vi.want ? '1' : '0');
    if (!S.inCall) { emit(); return; }
    if (S.vi.want) startVoiceIso(viContext());          // created now, inside the user's click
    else stopVoiceIso(false);
  }

  // ---- routed through the server: LiveKit (an SFU) on the host (spec 2026-09-28) ----
  // Each person publishes ONE simulcast camera (720/360/180) and one mic; server forwards to
  // each viewer the layer their picture needs (setDisplayHeights: not on screen = paused). The
  // people in the room appear as the same S.peers entries the mesh uses (sfu: true, no pc), so
  // the UI, volume, speaker and stats code don't care which it is. Anything wrong -> the server
  // is told (call-sfu-fail) and the whole room drops back to the mesh.
  var lkLoad = null;
  function loadLk() {
    if (window.LivekitClient) return Promise.resolve(window.LivekitClient);
    if (lkLoad) return lkLoad;
    lkLoad = new Promise(function (resolve, reject) {
      var sc = document.createElement('script');
      sc.src = (window.__wpBase || '').replace(/\/+$/, '') + '/livekit-client.umd.js';
      sc.async = true;
      sc.onload = function () { if (window.LivekitClient) resolve(window.LivekitClient); else { lkLoad = null; reject(new Error('no LivekitClient')); } };
      sc.onerror = function () { lkLoad = null; reject(new Error('livekit-client failed to load')); };
      (document.head || document.documentElement).appendChild(sc);
    });
    return lkLoad;
  }
  // wss://<watchparty origin>/sfu: the server proxies it to LiveKit (the page is https)
  function sfuUrl(path) {
    var base = (window.__wpBase || location.origin).replace(/\/+$/, '');
    return base.replace(/^http/, 'ws') + (path || '/sfu');
  }
  function sfuStart(info) {
    var gen = ++S.lkGen;
    var timer = setTimeout(function () { if (gen === S.lkGen && !(S.lk && S.lk.connected)) sfuLost('connect timeout', false); }, SFU_CONNECT_MS + 2000);
    loadLk().then(function (L) {
      if (gen !== S.lkGen || !S.inCall) return;
      var room = new L.Room({
        adaptiveStream: false,               // the overlay owns the <video>s: it reports sizes itself
        dynacast: true, stopLocalTrackOnUnpublish: false, disconnectOnPageLeave: false,
        publishDefaults: { simulcast: true, videoSimulcastLayers: [L.VideoPresets.h180, L.VideoPresets.h360],
                           // routed calls stay 720p at most (pure call's 1080p is mesh-only in v1)
                           videoEncoding: { maxBitrate: VIDEO[MOVIE_V].bps, maxFramerate: 30 }, dtx: true, red: true }
      });
      var lk = S.lk = { L: L, room: room, gen: gen, connected: false, pub: {}, busy: {}, upV: -1, upA: -1, statsAt: 0 };
      var E = L.RoomEvent, sync = function () { if (gen === S.lkGen) { sfuSync(); emit(); } };
      room.on(E.ParticipantConnected, sync).on(E.ParticipantDisconnected, sync)
        .on(E.TrackSubscribed, sync).on(E.TrackUnsubscribed, sync)
        .on(E.TrackMuted, sync).on(E.TrackUnmuted, sync).on(E.TrackPublished, sync).on(E.TrackUnpublished, sync)
        // The SDK retries for ~45 s before giving up: too long to sit through with no voices. But
        // signaling alone also drops whenever watchparty restarts (it's proxied) while media
        // keeps flowing -- so after SFU_RECONNECT_MS only give up if media has stopped too.
        .on(E.SignalReconnecting, function () { if (gen === S.lkGen) sfuWatchReconnect(lk, gen, false); })
        .on(E.Reconnecting, function () { if (gen === S.lkGen) sfuWatchReconnect(lk, gen, true); })
        .on(E.Reconnected, function () { if (gen === S.lkGen) { lk.reconnecting = false; clearTimeout(lk.rcTimer); emit(); } })
        .on(E.Disconnected, function (reason) {
          if (gen !== S.lkGen || !S.inCall) return;
          sfuLost('disconnected' + (reason !== undefined ? ' (' + reason + ')' : ''), lk.everConnected);
        });
      // window.__wpSfuRtc: TEST hook (e2e_sfu.js) to make one client's media path unusable
      return room.connect(sfuUrl(info.path), info.token, { autoSubscribe: true, maxRetries: 1,
          peerConnectionTimeout: SFU_CONNECT_MS, websocketTimeout: SFU_CONNECT_MS,
          rtcConfig: window.__wpSfuRtc || undefined }).then(function () {
        clearTimeout(timer);
        if (gen !== S.lkGen || !S.inCall) { room.disconnect(false); return; }
        lk.connected = true;
        lk.everConnected = true;
        S.lkRetry = 0;
        wsSend({ type: 'call-event', data: { ev: 'sfu-ok' } });
        sfuPublish();
        sfuSync();
        emit();
      });
    }).then(null, function (e) {
      clearTimeout(timer);
      if (gen === S.lkGen) sfuLost('connect: ' + ((e && (e.message || e.name)) || e), false);
    });
  }
  function sfuWatchReconnect(lk, gen, media) {
    if (media && !lk.reconnecting) { lk.reconnecting = true; emit(); }
    clearTimeout(lk.rcTimer);
    var check = function () {
      if (gen !== S.lkGen || !lk.room || lk.room.state === 'connected') return;
      sfuRxBytes(lk).then(function (b0) {
        setTimeout(function () {
          if (gen !== S.lkGen || !lk.room || lk.room.state === 'connected') return;
          sfuRxBytes(lk).then(function (b1) {
            if (gen !== S.lkGen) return;
            if (b1 > b0) { lk.rcTimer = setTimeout(check, SFU_RECONNECT_MS / 2); return; }   // media still arriving
            sfuLost('no media, reconnecting > ' + SFU_RECONNECT_MS / 1000 + ' s', true);
          });
        }, 1500);
      });
    };
    lk.rcTimer = setTimeout(check, SFU_RECONNECT_MS);
  }
  // Bytes received so far over every remote track (does media still arrive through server?).
  function sfuRxBytes(lk) {
    var ps = [];
    lk.room.remoteParticipants.forEach(function (rp) {
      rp.trackPublications.forEach(function (pub) { if (pub.track && pub.track.getRTCStatsReport) ps.push(pub.track.getRTCStatsReport()); });
    });
    return Promise.all(ps).then(function (reps) {
      var n = 0;
      reps.forEach(function (r) { if (r) r.forEach(function (x) { if (x.type === 'inbound-rtp') n += x.bytesReceived || 0; }); });
      return n;
    }, function () { return 0; });
  }
  function sfuStop() {
    S.lkGen++;
    var lk = S.lk;
    S.lk = null;
    if (lk) clearTimeout(lk.rcTimer);
    if (lk && lk.room) { try { lk.room.disconnect(false); } catch (e) {} }   // false: keep OUR tracks
    for (var id in S.peers) if (own(S.peers, id) && S.peers[id].sfu) closePeer(id, 'sfu stop');
  }
  // LiveKit dropped us or never let us in. Only the SERVER changes the room's mode, so:
  //  - lost after having been connected (phone locked, a Wi-Fi blip, LiveKit restarted): ask for
  //    a fresh token and try once more (resending call-join returns call-ok with one; a lost
  //    chat socket does the same on its own when it comes back);
  //  - never connected, or the retry failed too: tell the server, which moves the whole room to
  //    the mesh and says so in call-state (sfuToMesh runs from there).
  // While this plays out we stay 'sfu' with nobody shown, never half on the mesh.
  function sfuLost(reason, wasConnected) {
    if (S.mode !== 'sfu' || !S.inCall) return;
    log('sfu lost', reason);
    sfuStop();
    emit();
    if (wasConnected && S.lkRetry < 1) {
      S.lkRetry++;
      wsSend({ type: 'call-event', data: { ev: 'sfu-fail', detail: ('retrying: ' + reason).slice(0, 180) } });
      wsSend(joinFrame('sfu'));
      return;
    }
    wsSend({ type: 'call-sfu-fail', reason: String(reason).slice(0, 180) });
    wsSend({ type: 'call-event', data: { ev: 'sfu-fail', detail: String(reason).slice(0, 180) } });
    // if that report is lost (chat socket down too), the resume call-join on reconnect gets a
    // call-ok: routed -> a fresh attempt; the room fell back meanwhile -> mesh
  }
  function sfuToMesh(why) {
    if (S.mode !== 'sfu') return;
    log('to mesh', why);
    sfuStop();
    S.mode = 'mesh';
    S.closedAt = dict();
    onRoster(S.members);
  }
  // Remote participants -> S.peers entries (identity = their call id).
  function sfuSync() {
    var lk = S.lk;
    if (!lk || !lk.connected) return;
    var seen = {};
    lk.room.remoteParticipants.forEach(function (rp) {
      var id = rp.identity;
      if (!id || id === S.id) return;
      seen[id] = true;
      var p = S.peers[id];
      if (p && !p.sfu) { closePeer(id, 'now routed'); p = null; }
      if (!p) {
        p = S.peers[id] = { id: id, sfu: true, part: rp, state: 'connected', remote: new MediaStream(), audioEl: null,
                            applied: { v: -1, a: -1 }, inTier: null, level: 0, displayV: S.displayV, avFrames: null, avLast: null,
                            adapt: initialAdapt(), videoSid: null };
      }
      p.part = rp;
      var want = [], vsid = null;
      rp.trackPublications.forEach(function (pub) {
        if (pub.track && pub.isSubscribed && pub.track.mediaStreamTrack) {
          want.push(pub.track.mediaStreamTrack);
          if (pub.kind === 'video') vsid = pub.trackSid;
        }
      });
      if (vsid !== p.videoSid) { p.videoSid = vsid; p.applied.v = -1; }      // a new camera track: re-apply
      p.remote.getTracks().forEach(function (t) { if (want.indexOf(t) === -1) p.remote.removeTrack(t); });
      want.forEach(function (t) { if (p.remote.getTracks().indexOf(t) === -1) p.remote.addTrack(t); });
      if (p.remote.getAudioTracks().length) playAudio(p);
    });
    for (var id in S.peers) if (own(S.peers, id) && S.peers[id].sfu && !seen[id]) closePeer(id, 'left the sfu room');
    sfuApplySubs(Date.now(), false);
  }
  // Publish (or swap, or withdraw) the mic and camera to match S.local / voice isolation.
  function sfuPublish() {
    var lk = S.lk;
    if (!lk || !lk.connected) return;
    var L = lk.L, lp = lk.room.localParticipant;
    ['audio', 'video'].forEach(function (kind) {
      var want = kind === 'audio' ? sendTrack('audio') : (S.cam ? track('video') : null);
      var pub = lk.pub[kind];
      if (lk.busy[kind]) { lk.again = true; return; }
      if (!want) {
        if (pub) { lk.pub[kind] = null; try { lp.unpublishTrack(pub.track, false); } catch (e) {} }
        return;
      }
      if (pub && pub.track) {
        if (pub.track.mediaStreamTrack !== want) pub.track.replaceTrack(want, true).then(null, function (e) { reportError('sfu replace', e); });
        return;
      }
      lk.busy[kind] = true;
      var opts = kind === 'audio' ? { source: L.Track.Source.Microphone, dtx: true, red: true }
                                  : { source: L.Track.Source.Camera, simulcast: true };
      lp.publishTrack(want, opts).then(function (np) {
        lk.busy[kind] = false;
        if (lk !== S.lk) return;
        lk.pub[kind] = np;
        if (kind === 'video') { clampPublishing(np.track); lk.upV = -1; } else lk.upA = -1;
        if (lk.again) { lk.again = false; sfuPublish(); }
        else sfuPublish();                    // the wanted track may have changed meanwhile
      }, function (e) { lk.busy[kind] = false; reportError('sfu publish', e); });
    });
  }
  // The highest layer I send, as our tier (0 = none): my upload setting, lowered while my own
  // movie is under pressure. Dynacast (LiveKit turning off layers nobody watches) calls
  // setPublishingLayers; the wrapper keeps anything above this cap off.
  function sfuUpV() { return Math.min(capsIdx(S.caps).up.v, shedOrder(S.myPressure).v, MOVIE_V); }
  function clampPublishing(t) {
    if (!t || t.__wpClamp || typeof t.setPublishingLayers !== 'function') return;
    var orig = t.setPublishingLayers;
    t.__wpClamp = true;
    t.setPublishingLayers = function (isSvc, qualities) {
      var top = sfuUpV() - 1;                // LiveKit LOW=0 MEDIUM=1 HIGH=2; ours low=1 med=2 high=3
      qualities = qualities || [];
      // remember what dynacast ASKED for (before the clamp), to re-apply it when the cap moves
      t.__wpLast = { isSvc: isSvc, qs: qualities.map(function (q) { return { q: q, en: q && q.enabled }; }) };
      qualities.forEach(function (q) { if (q && q.quality > top) q.enabled = false; });
      return orig.call(this, isSvc, qualities);
    };
  }
  // What each remote camera is forwarded to me at: min(my receive setting, the size I show it,
  // movie-pressure adaptation). 0 = paused (not forwarded at all).
  function sfuApplySubs(now, adapt) {
    var lk = S.lk;
    if (!lk || !lk.connected) return;
    var Q = lk.L.VideoQuality, down = capsIdx(S.caps).down;
    for (var id in S.peers) {
      if (!own(S.peers, id) || !S.peers[id].sfu) continue;
      var p = S.peers[id];
      if (adapt) p.adapt = nextTier(p.adapt, S.myPressure, now);
      var v = Math.min(down.v, p.displayV, p.adapt.v, MOVIE_V), vp = null;   // routed: 720p top (v1)
      p.applied.a = down.a;
      if (v === p.applied.v) continue;
      p.part.trackPublications.forEach(function (pub) { if (pub.kind === 'video') vp = pub; });
      if (!vp) continue;
      try {
        if (v === 0) vp.setEnabled(false);
        else { vp.setEnabled(true); vp.setVideoQuality([Q.LOW, Q.LOW, Q.MEDIUM, Q.HIGH][v]); }
        p.applied.v = v;
      } catch (e) { reportError('sfu subscribe', e); }
    }
  }
  function sfuTick(now) {
    var lk = S.lk;
    if (!lk || !lk.connected) return;
    var changed = false, id;
    for (id in S.peers) {
      if (!own(S.peers, id) || !S.peers[id].sfu) continue;
      var p = S.peers[id], lv = p.part ? (p.part.audioLevel || 0) : 0;
      if (Math.abs(lv - p.level) > 0.02) { p.level = lv; changed = true; }
      var st = lk.reconnecting ? 'connecting' : 'connected';
      if (st !== p.state) { p.state = st; changed = true; }
    }
    sfuApplySubs(now, true);
    // my sending: video layer cap, and the audio bitrate cap (a plain sender, not dynacast's)
    var up = sfuUpV(), vpub = lk.pub.video, apub = lk.pub.audio;
    if (vpub && vpub.track && up !== lk.upV) {
      var was = lk.upV, vt = vpub.track, last = vt.__wpLast;
      lk.upV = up;
      try {
        // re-apply dynacast's own last request under the new cap (never switch on layers nobody
        // watches); before dynacast has spoken, only ever restrict (or undo our own restriction)
        if (last) {
          last.qs.forEach(function (x) { if (x.q) x.q.enabled = x.en; });
          vt.setPublishingLayers(last.isSvc, last.qs.map(function (x) { return x.q; }));
        } else if (up < MOVIE_V || was !== -1) vt.setPublishingQuality(up - 1);   // routed top = 720p
      } catch (e) { reportError('sfu up', e); }
    }
    var upA = Math.min(capsIdx(S.caps).up.a, shedOrder(S.myPressure).a);
    if (apub && apub.track && apub.track.sender && upA !== lk.upA) {
      lk.upA = upA;
      var snd = apub.track.sender, prm = snd.getParameters();
      if (prm.encodings && prm.encodings.length) { prm.encodings[0].maxBitrate = AUDIO[upA]; snd.setParameters(prm).then(null, function () {}); }
    }
    if (now - lk.statsAt >= SFU_STATS_MS) { lk.statsAt = now; for (id in S.peers) if (own(S.peers, id) && S.peers[id].sfu) sfuStats(S.peers[id]); }
    if (changed) emit();
  }
  // Per remote person: their audio + video receivers' stats (what reaches me through server).
  function sfuStats(p) {
    var ps = [];
    p.part.trackPublications.forEach(function (pub) { if (pub.track && pub.track.getRTCStatsReport) ps.push(pub.track.getRTCStatsReport()); });
    if (!ps.length) return;
    Promise.all(ps).then(function (reps) {
      var list = [];
      reps.forEach(function (r) { if (r) r.forEach(function (s) { list.push(s); }); });
      var c = collectStats(list);
      p.inTier = c.inH ? { height: c.inH, fps: c.inFps } : null;
      noteAv(p, c);
      maybeReport(p, c, Date.now());
    }, function () {});
  }

  // ---- call photos (spec 2026-10-10 §3): like FaceTime's, taken by the SUBJECT's browser ----
  // Everyone in the call must have photos on. I ask (call-photo-req); the server checks the room
  // and forwards to the subject, whose browser takes a still from its own camera at the camera's
  // biggest size and sends it back in base64 parts, relayed (never stored) to me only.
  function photoPending(id) {
    for (var r in S.photoReq) if (own(S.photoReq, r) && S.photoReq[r].id === id) return true;
    return false;
  }
  function photoEvent(ev) {
    for (var i = 0; i < S.photoListeners.length; i++) { try { S.photoListeners[i](ev); } catch (e) { log('photo listener', e); } }
  }
  function photoErr(reason) { var e = new Error(reason); e.reason = reason; return e; }
  function takePhoto(id) {
    if (!S.inCall || !S.peers[id]) return Promise.reject(photoErr('not-in-call'));
    if (!photosAllOn(S.members)) return Promise.reject(photoErr('not-everyone'));
    if (photoPending(id)) return Promise.reject(photoErr('busy'));
    var rid = 'ph-' + newCallId().slice(1, 24);
    return new Promise(function (resolve, reject) {
      var rq = S.photoReq[rid] = { id: id, parts: [], resolve: resolve, reject: reject, t0: Date.now() };
      rq.timer = setTimeout(function () { endPhotoReq(rid, null, 'timeout'); }, PHOTO_WAIT_MS);
      var ch = S.peers[id].photoCh, req = { type: 'call-photo-req', to: id, rid: rid };
      if (ch && ch.readyState === 'open') req.p2p = true;
      wsSend(req);
      emit();
    });
  }
  // Settle one of my requests: with the photo, or failed (reason).
  function endPhotoReq(rid, shot, reason) {
    var rq = S.photoReq[rid];
    if (!rq) return;
    delete S.photoReq[rid];
    clearTimeout(rq.timer);
    if (shot) rq.resolve(shot);
    else rq.reject(photoErr(reason || 'failed'));
    // + how long from the click until the photo was here (its capture + both transfers)
    wsSend({ type: 'call-event', data: { ev: 'photo', detail: (shot ? 'taken ' + shot.w + 'x' + shot.h : 'no:' + (reason || 'failed')) + ' ' + (Date.now() - rq.t0) + 'ms' } });
    emit();
  }
  function onPhotoFrame(f) {
    var rq = typeof f.rid === 'string' ? S.photoReq[f.rid] : null;
    if (f.type === 'call-photo-req') { answerPhoto(f); return; }
    if (!rq || f.from !== rq.id) return;
    if (f.type === 'call-photo-no') { endPhotoReq(f.rid, null, String(f.reason || 'declined').slice(0, 40)); return; }
    if (f.type === 'call-photo-part') {
      if (f.seq !== rq.parts.length || typeof f.data !== 'string') { endPhotoReq(f.rid, null, 'garbled'); return; }
      rq.parts.push(f.data);
      return;
    }
    if (f.type === 'call-photo-end') {
      if (f.p2p) return;                                   // (the bytes come on the photo channel: onPhotoData)
      var blob = null;
      try {
        var bin = atob(rq.parts.join('')), bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        blob = new Blob([bytes], { type: 'image/jpeg' });
      } catch (e) { endPhotoReq(f.rid, null, 'garbled'); return; }
      var m = memberOf(rq.id), p = S.peers[rq.id] || {};
      endPhotoReq(f.rid, { blob: blob, w: f.w | 0, h: f.h | 0, id: rq.id,
                           user: (m && m.user) || p.user || '', name: (m && (m.nick || m.user)) || p.nick || p.user || '' });
    }
  }
  // Someone asked for a photo of me. My own setting, the room's and my camera decide; the photo
  // comes from my raw camera track (never what anyone receives), and I'm shown what was taken.
  function answerPhoto(f) {
    var rid = typeof f.rid === 'string' ? f.rid : '';
    var no = function (reason) { wsSend({ type: 'call-photo-no', rid: rid, reason: reason }); };
    if (!rid || !S.inCall) return;
    if (!S.photos) { no('off'); return; }
    if (!photosAllOn(S.members)) { no('not-everyone'); return; }
    if (!S.cam || !track('video')) { no('camera-off'); return; }
    if (S.photoBusy) { no('busy'); return; }
    var t0 = Date.now(), peer = S.peers[f.from], ch = f.p2p && peer && peer.photoCh;
    capturePhoto().then(function (shot) {
      var took = Date.now() - t0, p2p = !!(ch && ch.readyState === 'open');
      var sent = p2p ? sendPhotoP2P(ch, rid, shot) : blobBase64(shot.blob).then(function (b64) {
        for (var i = 0, seq = 0; i < b64.length; i += PHOTO_PART, seq++) wsSend({ type: 'call-photo-part', rid: rid, seq: seq, data: b64.slice(i, i + PHOTO_PART) });
      });
      return sent.then(function () {
        var end = { type: 'call-photo-end', rid: rid, w: shot.w, h: shot.h };
        if (p2p) end.p2p = true;
        wsSend(end);
        wsSend({ type: 'call-event', data: { ev: 'photo', detail: 'of-me ' + shot.w + 'x' + shot.h + ' ' + took + 'ms' + (p2p ? ' p2p' : '') + (shot.dark ? ' dark' : '') } });
        photoEvent({ kind: 'of-me', by: String(f.nick || f.user || 'Someone').slice(0, 64), user: String(f.user || ''),
                     blob: shot.blob, w: shot.w, h: shot.h });
      });
    }).then(null, function (e) { no('failed'); reportError('photo', e); });
  }
  // The photo on the pair's photo channel: {t:'photo', rid, w, h, size}, the JPEG in binary
  // chunks, {t:'end', rid}. Held back while the channel's buffer is full (one photo at a time:
  // photoBusy), so a slow link never balloons the browser's send queue.
  var P2P_CHUNK = 64 * 1024, P2P_HIGH = 4 << 20, P2P_LOW = 1 << 20, P2P_MAX = 32 << 20;
  function sendPhotoP2P(ch, rid, shot) {
    return blobBytes(shot.blob).then(function (buf) {
      ch.send(JSON.stringify({ t: 'photo', rid: rid, w: shot.w, h: shot.h, size: buf.byteLength }));
      var off = 0;
      return new Promise(function (resolve, reject) {
        function pump() {
          if (ch.readyState !== 'open') { ch.onbufferedamountlow = null; reject(new Error('photo channel closed')); return; }
          try {
            while (off < buf.byteLength && ch.bufferedAmount < P2P_HIGH) { ch.send(buf.slice(off, off + P2P_CHUNK)); off += P2P_CHUNK; }
            if (off < buf.byteLength) { ch.bufferedAmountLowThreshold = P2P_LOW; ch.onbufferedamountlow = pump; return; }
            ch.onbufferedamountlow = null;
            ch.send(JSON.stringify({ t: 'end', rid: rid }));
            resolve();
          } catch (e) { ch.onbufferedamountlow = null; reject(e); }
        }
        pump();
      });
    });
  }
  function blobBytes(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error || new Error('read')); };
      r.readAsArrayBuffer(blob);
    });
  }
  // the requester's side: only for a request of mine to THIS peer
  function onPhotoData(peer, d) {
    var inn = peer.photoIn, j = null;
    if (typeof d === 'string') {
      try { j = JSON.parse(d); } catch (e) { return; }
      if (!j || typeof j.rid !== 'string') return;
      if (j.t === 'photo') {
        var rq = S.photoReq[j.rid];
        peer.photoIn = rq && rq.id === peer.id && j.size > 0 && j.size <= P2P_MAX
          ? { rid: j.rid, w: j.w | 0, h: j.h | 0, size: j.size, chunks: [], got: 0 } : null;
        return;
      }
      if (j.t !== 'end' || !inn || inn.rid !== j.rid) return;
      peer.photoIn = null;
      if (inn.got !== inn.size) { endPhotoReq(j.rid, null, 'garbled'); return; }
      var m = memberOf(peer.id);
      endPhotoReq(j.rid, { blob: new Blob(inn.chunks, { type: 'image/jpeg' }), w: inn.w, h: inn.h, id: peer.id,
                           user: (m && m.user) || peer.user || '', name: (m && (m.nick || m.user)) || peer.nick || peer.user || '' });
      return;
    }
    if (!inn || !d || typeof d.byteLength !== 'number') return;
    inn.chunks.push(d); inn.got += d.byteLength;
    if (inn.got > inn.size) { peer.photoIn = null; endPhotoReq(inn.rid, null, 'garbled'); }
  }
  function blobBase64(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { var s = String(r.result || ''); resolve(s.slice(s.indexOf(',') + 1)); };
      r.onerror = function () { reject(r.error || new Error('read')); };
      r.readAsDataURL(blob);
    });
  }
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // A still at the camera's biggest picture (photoSize): the live track is raised there, a settled
  // frame of the new size is taken (grabStill), then it goes back to the call's capture size
  // (S.capH) and every link's encoding is re-applied. Resolves {blob (JPEG), w, h, dark}.
  function capturePhoto() {
    var vt = track('video');
    if (!vt) return Promise.reject(new Error('no camera'));
    S.photoBusy = true;
    var cur = {}, caps = {};
    try { cur = vt.getSettings() || {}; } catch (e) {}
    try { caps = vt.getCapabilities ? vt.getCapabilities() || {} : {}; } catch (e) {}
    var big = vt.applyConstraints ? photoSize(cur, caps, PHOTO_MAX) : null, raised = false, want = null;
    // Chrome restarts the camera at the bigger size only when no other page holds it (checked
    // 2026-10-10: shared, the track just stays as it was) -- so trust the track, not the promise
    var up = big ? vt.applyConstraints({ width: { ideal: big.w }, height: { ideal: big.h }, frameRate: { ideal: 30 } })
      .then(function () {
        var got = {};
        try { got = vt.getSettings() || {}; } catch (e) {}
        raised = got.height > cur.height;
        if (raised) want = { w: got.width, h: got.height };
      }, function (e) { log('photo size', e); }) : Promise.resolve();
    var fin = function () {
      var back = raised && track('video') === vt ? vt.applyConstraints(sizeConstraints(S.capH)).then(null, function () {}) : Promise.resolve();
      return back.then(function () { S.photoBusy = false; if (raised) reapplyVideo(); });
    };
    return up.then(function () { return grabStill(vt, want); })
      .then(function (shot) { return fin().then(function () { return shot; }); },
            function (e) { return fin().then(function () { throw e; }); });
  }
  // One frame of the track -> JPEG, the first one stillPick takes (want: the size the camera was
  // just raised to, if it was). ImageCapture where there is one (Chrome); else an offscreen
  // <video> (WebKit), kept inside a .wp-float so movieVideo() never mistakes it for the movie.
  // A dark ImageCapture result gets one more try through the <video> (grabFrame itself may be what
  // hands back black), and the brighter of the two is kept.
  // Resolves {blob, w, h, dark}: dark = the camera never gave a lit frame in time.
  function grabStill(vt, want) {
    var pick = null;
    var take = function (h, src) {
      var r = stillPick(pick, !want || h >= want.h * 0.95, frameLuma(src), Date.now());
      pick = r.st;
      return r.take;
    };
    var done = function (shot) { shot.dark = pick.luma !== null && pick.luma < STILL.black; return shot; };
    var viaVideo = function () {
      var box = document.createElement('div');
      box.className = 'wp-float';
      box.style.cssText = 'position:fixed;left:-10000px;top:0;width:4px;height:4px;overflow:hidden;opacity:0;pointer-events:none';
      var v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.autoplay = true;
      box.appendChild(v); document.body.appendChild(box);
      v.srcObject = new MediaStream([vt]);
      var pr = v.play(); if (pr && pr.then) pr.then(null, function () {});
      var t0 = Date.now();
      pick = null;
      var wait = function () {
        if (v.videoWidth > 0 && take(v.videoHeight, v)) return Promise.resolve();
        if (!(v.videoWidth > 0) && Date.now() - t0 > STILL.maxMs) return Promise.reject(new Error('no frame'));
        return delay(80).then(wait);
      };
      return wait().then(function () {
        return encodeStill(v, v.videoWidth, v.videoHeight);
      }).then(function (shot) { box.remove(); return done(shot); }, function (e) { box.remove(); throw e; });
    };
    if (typeof ImageCapture === 'function') {
      var ic = null;
      try { ic = new ImageCapture(vt); } catch (e) { ic = null; }
      if (ic && ic.grabFrame) {
        var once = function () {
          return ic.grabFrame().then(function (bmp) {
            if (!take(bmp.height, bmp)) { if (bmp.close) bmp.close(); return delay(80).then(once); }
            return encodeStill(bmp, bmp.width, bmp.height).then(function (shot) { if (bmp.close) bmp.close(); return done(shot); });
          });
        };
        return once().then(function (shot) {
          if (!shot.dark) return shot;
          var luma = pick.luma;
          return viaVideo().then(function (v) { return !v.dark || pick.luma > luma ? v : shot; }, function () { return shot; });
        }, viaVideo);
      }
    }
    return viaVideo();
  }
  // Mean brightness (0..255) of a frame, from a 32x18 copy; null if it can't be read.
  var lumaCanvas = null;
  function frameLuma(src) {
    try {
      if (!lumaCanvas) { lumaCanvas = document.createElement('canvas'); lumaCanvas.width = 32; lumaCanvas.height = 18; }
      var g = lumaCanvas.getContext('2d', { willReadFrequently: true });
      g.drawImage(src, 0, 0, 32, 18);
      var d = g.getImageData(0, 0, 32, 18).data, sum = 0;
      for (var i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      return sum / (d.length / 4);
    } catch (e) { return null; }
  }
  function encodeStill(src, w, h) {
    return new Promise(function (resolve, reject) {
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(src, 0, 0, w, h);
      c.toBlob(function (b) { if (b) resolve({ blob: b, w: w, h: h }); else reject(new Error('encode')); }, 'image/jpeg', 0.92);
    });
  }
  function setPhotos(on) {
    S.photos = !!on;
    lsSet('wp_call_photos', S.photos ? '1' : '0');
    if (S.inCall) wsSend(mediaFrame());
    emit();
  }

  // ---- roster ----
  function onRoster(members) {
    S.members = members || [];
    if (!S.inCall || S.mode !== 'mesh') { emit(); return; }
    for (var i = 0; i < S.members.length; i++) {
      var m = S.members[i];
      if (m.id !== S.id && !m.grace && !S.peers[m.id]) ensurePeer(m.id, true);
    }
    // Absence from the roster is NOT a reason to close: after a server restart the roster is
    // rebuilt one rejoin at a time. A peer that really left says bye / closes its channel.
    emit();
  }

  function stopLocal() {
    if (S.local) { S.local.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); }
    S.local = null;
  }

  // ---- public API ----
  function onFrame(f) {
    if (!f || typeof f !== 'object') return;
    if (f.type === 'joined') {
      if (typeof f.room === 'string') S.lastRoom = f.room;
      if (S.inCall && S.room === null) S.room = S.lastRoom;     // call started before any joined
      // Joined a DIFFERENT SyncPlay group: that is not a reconnect, the call ends.
      if (S.inCall && S.room !== null && S.lastRoom !== S.room) { teardown(false); S.members = []; emit(); return; }
      // A new chat socket (reconnect or server restart). Reset the server-derived view, keep
      // the call: same id, peer connections, tracks, caps.
      S.full = false; S.members = [];
      if (f.call) { S.limit = f.call.limit === undefined ? null : f.call.limit; notePure(f.call); onRoster(f.call.members); }
      // resume: say which mode we're in, so a rebuilt room keeps it (a fallen-back call stays mesh)
      if (f.call) S.sfuAvail = !!f.call.sfu;
      if (S.inCall) wsSend(joinFrame(S.mode));
      emit();
    } else if (f.type === 'call-state') {
      S.limit = f.limit === undefined ? null : f.limit;
      if (f.sfu !== undefined) S.sfuAvail = !!f.sfu;
      if (S.inCall && S.mode === 'sfu' && f.mode === 'mesh') sfuToMesh('room fell back');
      notePure(f, true);
      onRoster(f.members);
    } else if (f.type === 'call-ok') {
      S.full = false;
      if (S.joining) { var j = S.joining; S.joining = null; j.resolve(); }
      if (f.mode === 'sfu' && f.sfu) {
        S.pendingRtc = [];
        // a routed room has no browser-to-browser pairs: drop any (e.g. from before a fall-back)
        for (var k in S.peers) if (own(S.peers, k) && !S.peers[k].sfu) closePeer(k, 'room is routed');
        S.mode = 'sfu';
        if (!S.lk) sfuStart(f.sfu);            // else already routed/connecting: LiveKit refreshes its own token
      } else {
        if (S.mode === 'sfu') sfuToMesh('server said mesh');
        S.mode = 'mesh';
        for (var i = 0; i < (f.peers || []).length; i++) if (!S.peers[f.peers[i]]) ensurePeer(f.peers[i], true);
        onRoster(S.members);
        var q = S.pendingRtc; S.pendingRtc = [];
        for (var n = 0; n < q.length; n++) incoming(q[n][0], q[n][1], q[n][2], q[n][3]);
      }
      emit();
    } else if (f.type === 'call-full' || f.type === 'call-error') {
      var wasJoining = S.joining;
      if (f.type === 'call-full') { S.full = true; S.limit = f.limit; }
      if (wasJoining) { S.joining = null; teardown(false); wasJoining.reject(new Error(f.type === 'call-full' ? 'full' : (f.reason || 'error'))); }
      emit();
    } else if (f.type === 'rtc' && S.inCall && typeof f.from === 'string') {
      var d = f.data || {};
      incoming(f.from, f.kind, d.g, d.d);
    } else if (PHOTO_FRAMES[f.type] && S.inCall) {
      onPhotoFrame(f);
    }
  }
  var PHOTO_FRAMES = { 'call-photo-req': 1, 'call-photo-part': 1, 'call-photo-end': 1, 'call-photo-no': 1 };
  // pure call is the whole call's mode (user, 10-10): kept by the server, in every call-state
  // live: from a call-state (a switch just happened), not a joined (the state as found)
  function notePure(v, live) {
    if (!v || v.pure === undefined) return;               // an older server: never pure
    S.roomPure = { on: !!v.pure, by: String(v.pureBy || ''), paused: !!v.purePaused, live: !!live };
  }
  // Switch it for everyone in the call; paused = this page just paused the group's playback.
  function setRoomPure(on, paused) {
    if (!S.inCall) return;
    wsSend({ type: 'call-pure', on: !!on, paused: !!paused });
  }

  function join(opts) {
    if (S.inCall) return Promise.resolve();
    var wantCam = !!(opts && opts.cam);
    rejoinMark(null);
    // inside the click (see startVoiceIso). With no user activation (the automatic rejoin after a
    // reload) a context would stay suspended and fail, so voice isolation waits for the first click.
    var gesture = !navigator.userActivation || navigator.userActivation.isActive;
    var viAc = S.vi.want && gesture ? viContext() : null;
    return getMedia(true, wantCam).then(null, function (e) {
      if (viAc) viAc.close().then(null, function () {});
      throw e;
    }).then(function (stream) {
      S.local = stream; S.cam = wantCam; S.mic = true;
      stream.getAudioTracks().forEach(function (t) { watchEnded(t, 'mic'); });
      stream.getVideoTracks().forEach(function (t) { watchEnded(t, 'cam'); });
      S.id = S.forceId || newCallId(); S.forceId = null;
      S.inCall = true; S.full = false; S.sentPressure = -1; S.room = S.lastRoom; S.closedAt = dict(); S.avWatch = dict(); S.mode = null;
      S.pendingRtc = []; S.lkRetry = 0;
      if (viAc) startVoiceIso(viAc);                    // raw mic goes out until it's running
      else if (S.vi.want) viOnGesture();
      if (!S.timer) S.timer = setInterval(tick, TICK_MS);
      var p = new Promise(function (resolve, reject) { S.joining = { resolve: resolve, reject: reject }; });
      wsSend(joinFrame());
      if (S.sfuAvail) loadLk().then(null, function () {});   // routing is on: warm the SDK while the server decides
      onRoster(S.members);
      return p;
    });
  }

  function teardown(tellServer) {
    sfuStop();
    for (var id in S.peers) if (own(S.peers, id)) { ctlSend(S.peers[id], { t: 'bye' }); closePeer(id, 'leave'); }
    stopVoiceIso(true);
    S.vi.gen++; S.vi.state = 'off';
    stopLocal();
    if (tellServer && S.inCall) wsSend({ type: 'call-leave' });
    S.inCall = false; S.id = null; S.cam = false; S.room = null; S.audioBlocked = false; S.mode = null; S.pendingRtc = [];
    S.dispPx = null; S.fullAt = null;
    for (var rid in S.photoReq) if (own(S.photoReq, rid)) endPhotoReq(rid, null, 'left');
    if (S.timer) { clearInterval(S.timer); S.timer = null; }
  }
  // why: what asked (the overlay passes the trigger) -- reported so a leave nobody meant can be traced
  function leave(why) {
    if (S.inCall) wsSend({ type: 'call-event', data: { ev: 'leave', detail: String(why || 'api') } });
    if (why !== 'pagehide') rejoinMark(null);
    teardown(true); emit();
  }

  function setMic(on) {
    S.mic = !!on;
    var t = track('audio');
    if (t) t.enabled = S.mic;
    if (S.vi.track) S.vi.track.enabled = S.mic;
    if (S.inCall) wsSend(mediaFrame());
    emit();
  }

  function setVideoTrack(t) {
    if (S.mode === 'sfu') { sfuPublish(); return; }
    for (var id in S.peers) {
      if (!own(S.peers, id)) continue;
      var tr = S.peers[id].tx.video;
      if (tr) tr.sender.replaceTrack(t).then(null, function (e) { log('replaceTrack', e); });
    }
  }
  function setCam(on) {
    on = !!on;
    if (!S.inCall || on === S.cam) return Promise.resolve();
    if (!on) {
      var old = track('video');
      if (old) { S.local.removeTrack(old); old.stop(); }
      S.cam = false; setVideoTrack(null);
      wsSend(mediaFrame());
      emit();
      return Promise.resolve();
    }
    return getMedia(false, true).then(function (st) {
      var t = st.getVideoTracks()[0];
      if (!S.inCall) { t.stop(); return; }
      S.local.addTrack(t); S.cam = true; setVideoTrack(t);
      watchEnded(t, 'cam');
      reapplyVideo();
      wsSend(mediaFrame());
      emit();
    });
  }

  // What I ask a peer to send me: my receive setting, lowered to what the screen shows of THEM.
  function downCaps(peer) {
    var d = capsIdx(S.caps).down;
    return { v: Math.min(d.v, peer ? peer.displayV : S.displayV, receiveCeil(S.pure)), a: d.a };
  }
  // One peer, or all of them; only a change is sent (a new ctl channel resets sentDown).
  function sendDownCaps(only) {
    for (var id in S.peers) {
      if (!own(S.peers, id) || (only && S.peers[id] !== only)) continue;
      var peer = S.peers[id], down = downCaps(peer), key = down.v + '/' + down.a;
      if (peer.sentDown === key || !peer.ctl || peer.ctl.readyState !== 'open') continue;
      peer.sentDown = key;
      ctlSend(peer, { t: 'caps', down: down });
    }
  }
  // Old form: one height for everybody (the biggest remote picture; 0 = none showing keeps the
  // smallest live tier).
  function setDisplayHeight(devicePx) {
    var v = displayTier(devicePx > 0 ? devicePx : 1, receiveCeil(S.pure));
    S.displayV = v;
    for (var id in S.peers) if (own(S.peers, id)) S.peers[id].displayV = v;
    sendDownCaps();
  }
  // Per person: { callId: device px of THEIR picture } (see displayTier). People missing from the
  // map aren't on this screen. New peers start at S.displayV until the next report.
  function setDisplayHeights(map) {
    map = map || {};
    S.dispPx = map;
    for (var id in S.peers) {
      if (!own(S.peers, id)) continue;
      S.peers[id].displayV = displayTier(map[id], receiveCeil(S.pure));
    }
    if (S.mode === 'sfu') sfuApplySubs(Date.now(), false); else sendDownCaps();
  }
  // Pure call on/off for THIS viewer (the overlay owns the setting): moves the receive ceiling
  // between 720p and 1080p and re-asks everyone with the sizes last reported.
  function setPure(on) {
    on = !!on;
    if (on === S.pure) return;
    S.pure = on;
    if (S.dispPx) setDisplayHeights(S.dispPx); else sendDownCaps();
    emit();
  }

  function setPrio(p) {
    S.prio = p === 'cams' ? 'cams' : 'movie';
    lsSet('wp_call_prio', S.prio);
    tick();
    emit();
  }

  function setCaps(caps) {
    S.caps = capsFromUi(caps);
    lsSet('wp_call_caps', capsJson(S.caps));
    sendDownCaps();
    tick();
    emit();
  }

  // the old "Headphones (echo cancellation off)" setting, kept as an alias
  function setHeadphones(on) { return setMicProcessing({ ec: !on }); }

  function on(fn) {
    S.listeners.push(fn);
    try { fn(snapshot()); } catch (e) {}
    return function () { var i = S.listeners.indexOf(fn); if (i !== -1) S.listeners.splice(i, 1); };
  }

  // Only the browser's own pagehide (a PageTransitionEvent at the document). jellyfin-web fires
  // its own bubbling "pagehide" on the old view at every in-app navigation (Back, any link), and
  // that reaches window too: it ended the call on every click (telemetry 2026-09-29).
  window.addEventListener('pagehide', function (e) {
    if (e.target !== document || (typeof PageTransitionEvent === 'function' && !(e instanceof PageTransitionEvent))) return;
    if (S.inCall && S.room) rejoinMark({ room: S.room, cam: !!S.cam, t: Date.now() });   // a reload rejoins
    if (S.inCall) leave('pagehide');
  });

  window.__wpCall = {
    attach: function (fn) { S.send = fn; }, onFrame: onFrame, join: join, leave: leave,
    setMic: setMic, setCam: setCam, setCaps: setCaps, setPrio: setPrio, setHeadphones: setHeadphones, on: on,
    // the overlay hands over a getter for what it owns (layout settings) for the stats reports,
    // and reports its own events (join outcomes) through the same pipe
    setContext: function (fn) { S.context = fn; },
    setVoiceIso: setVoiceIso,
    listDevices: listDevices, setDevice: setDevice, setMicProcessing: setMicProcessing,
    setPeerVolume: setPeerVolume, testSpeaker: testSpeaker, setDisplayHeight: setDisplayHeight,
    setDisplayHeights: setDisplayHeights, setPure: setPure, setRoomPure: setRoomPure,
    // call photos: the setting, a photo of one person (resolves {blob, w, h, id, user, name}),
    // and events for the overlay ({kind: 'of-me', by, user, blob, w, h} when someone took mine)
    setPhotos: setPhotos, takePhoto: takePhoto,
    onPhoto: function (fn) { S.photoListeners.push(fn); return function () { var i = S.photoListeners.indexOf(fn); if (i !== -1) S.photoListeners.splice(i, 1); }; },
    micConstraints: function () { return audioConstraints(true); },   // the overlay's pre-join mic test
    reportEvent: function (data) { wsSend({ type: 'call-event', data: data }); },
    snapshot: snapshot, resumeAudio: resumeAudio, takeRejoin: takeRejoin,
    inCall: function () { return !!S.inCall; },          // (cheap: local-copy.js asks it while downloading)
    _debug: { peers: function () { return S.peers; }, tick: tick, S: S,
              closePeer: function (id) { closePeer(id, 'debug'); },
              forceNextId: function (id) { S.forceId = id; } }
  };
  try { window.dispatchEvent(new Event('wp-call-ready')); } catch (e) {}   // overlay flushes queued frames
})();
