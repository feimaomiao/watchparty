/* Party room: the player: loading an item, its tracks and subtitles, the bar.
 * A part of room.js (its header says what the page does): room.html loads it after room.js, whose
 * window.__wpRoomApp (R) it shares. ES5 only. */
(function () {
  'use strict';
  const R = window.__wpRoomApp;
  const $ = R.$,
    BASE = R.BASE,
    abs = R.abs,
    audioPos = R.audioPos,
    authHeader = R.authHeader,
    clamp = R.clamp,
    clipCurve = R.clipCurve,
    cuesAt = R.cuesAt,
    duckGain = R.duckGain,
    deviceId = R.deviceId,
    directSoundOk = R.directSoundOk,
    err = R.err,
    fmtTime = R.fmtTime,
    endsAt = R.endsAt,
    itemTitle = R.itemTitle,
    jf = R.jf,
    loadScriptOnce = R.loadScriptOnce,
    msg = R.msg,
    parseVtt = R.parseVtt,
    playerFailed = R.playerFailed,
    pref = R.pref,
    probeCan = R.probeCan,
    roomProfile = R.roomProfile,
    send = R.send,
    setPref = R.setPref,
    streamSoundOk = R.streamSoundOk,
    subtitleKind = R.subtitleKind,
    syncView = R.syncView,
    timelineNote = R.timelineNote,
    toRoomOffset = R.toRoomOffset,
    withKey = R.withKey;
  const bufferAhead = R.bufferAhead,
    copyGate = R.copyGate,
    piecesSound = R.piecesSound,
    playRow = R.playRow;
  const hlsRecovery = R.hlsRecovery,
    lateLoad = R.lateLoad,
    visibleMs = R.visibleMs,
    LOAD_TIMEOUT_MS = R.LOAD_TIMEOUT_MS;
  const aheadDue = R.aheadDue,
    aheadFits = R.aheadFits;
  const directSound = R.directSound,
    roomSoundPick = R.roomSoundPick,
    roomSubPick = R.roomSubPick,
    ownSub = R.ownSub;

  // -- what this load played, for /telemetry: one `play` row (room.js playRow) --
  // Sent at the first canplay (not playing: the start gate ties that to the other viewers), or when the
  // load gives up, is stopped or fails first.
  const PLAY_TIMEOUT_MS = 60000;
  function callOn() {
    try {
      const c = window.__wpCall;
      return !!(c && c.inCall && c.inCall());
    } catch (e) {
      return false;
    }
  }
  function aheadOf(p) {
    if (p.roll) return p.roll.info().aheadS;
    if (!p.v) return null;
    return p.copy ? Math.max(0, (p.duration || 0) - p.v.currentTime) : bufferAhead(p.v.buffered, p.v.currentTime);
  }
  function piecesPct(p) {
    const lc = window.__wpLocalCopy,
      st = lc && lc.rollStatus ? lc.rollStatus(p.item) : null;
    return st && st.size ? Math.min(100, Math.round((st.held / st.size) * 100)) : null;
  }
  function playDone(action, p) {
    p = p || R.P;
    if (!p || p.played) return;
    p.played = action;
    clearTimeout(p.playT);
    let row;
    try {
      row = JSON.stringify(
        playRow(p, action, {
          ts: new Date().toISOString(),
          now: Date.now(),
          user: R.A && R.A.name,
          deviceId: deviceId(),
          ahead: aheadOf(p),
          pct: p.roll ? piecesPct(p) : p.pct,
          call: callOn(),
          hidden: document.hidden,
          link: R.link().usual,
          level: !p.copy && R.bitrate > 0 && R.bitrate < 1e9 ? R.bitrate : 0
        })
      );
    } catch (e) {
      return;
    }
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(BASE + '/telemetry', row)) return;
    } catch (e) {}
    try {
      fetch(BASE + '/telemetry', { method: 'POST', body: row, keepalive: true }).catch(function () {});
    } catch (e2) {}
  }
  function failed(text) {
    dropFrame();
    playDone('failed');
    playerFailed(text);
  }
  // a whole copy of the item is here (true when it can't be told: then it's taken as there)
  function copyHere(id) {
    const lc = window.__wpLocalCopy,
      s = lc && lc.status ? lc.status(id) : null;
    return !s || s.state === 'done';
  }
  // the whole copy this player plays isn't one here any more (deleted, outdated)
  function copyGone(p) {
    return !!(p && p.copy && p.kind === 'file') && !copyHere(p.item);
  }
  // The copies changed (local-copy.js onChange): a whole copy deleted under the player (2026-11-25: the
  // page had it ready, the viewer deleted it, Play failed on it) loads again where the room is, from its
  // pieces or a stream, before the <video> trips over a file that's gone.
  function copyCheck() {
    const p = R.P;
    if (!p || p.loading || !copyGone(p)) return;
    playDone('failed', p);
    loadItem(p.item, {
      audio: p.audioPick,
      sub: p.subPick,
      start: R.curPos(),
      h264: p.h264,
      why: 'copy-gone',
      trigger: 'fallback'
    });
  }

  // -- the player --
  let waitTimer = null;
  const BITRATE_TEST_MS = 15000;
  function bitrateOf(bps) {
    return Math.round(clamp(bps * 0.7, 1.5e6, 1e9)); // 0.7: headroom
  }
  // The stream's cap, once per page. A 2 MB test before PlaybackInfo cost a remote viewer ~3 s of
  // the page's first load (5 Mbps; production startup marks 2026-11..12: 4-6 s before PlaybackInfo,
  // a copy's load too), so a connection this browser measured lately stands in for it (room.js
  // linkStandIn: copies, pieces and earlier tests keep it fresh).
  function measureBitrate() {
    const forced = +pref('wp_room_bitrate', 0);
    if (forced > 0) return Promise.resolve((R.bitrate = forced));
    if (R.bitrate) return Promise.resolve(R.bitrate);
    const known = R.linkStandIn();
    if (known > 0) {
      R.bitrate = bitrateOf(known);
      R.qualityMenu();
      return Promise.resolve(R.bitrate);
    }
    return bitrateTest();
  }
  function bitrateTest() {
    // (stopped after BITRATE_TEST_MS: a test that went quiet would hold the load, and one this slow
    // is under the lowest rate anyway -- that rate for this load only, measured again on the next)
    const t0 = performance.now(),
      size = 2000000;
    let late = false;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = setTimeout(function () {
      late = true;
      if (ctrl) ctrl.abort();
    }, BITRATE_TEST_MS);
    return fetch(R.JF + '/Playback/BitrateTest?size=' + size, {
      headers: { Authorization: authHeader() },
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined
    })
      .then(function (r) {
        return r.arrayBuffer();
      })
      .then(
        function (b) {
          clearTimeout(t);
          const s = (performance.now() - t0) / 1000,
            bps = (b.byteLength * 8) / Math.max(0.05, s);
          if (b.byteLength >= size / 2) R.linkSample(bps, 'test'); // (the connection to the server: room.js)
          R.bitrate = bitrateOf(bps);
          R.qualityMenu();
          return R.bitrate;
        },
        function () {
          clearTimeout(t);
          return late ? 1.5e6 : (R.bitrate = 1e9);
        }
      );
  }
  // What a load usually takes here, by how the item plays (a copy, a file, a stream): what the others are
  // told while this one loads (room.js playerState). Until it's known how, as the last one played.
  const LOAD_KEY = 'wp_room_load';
  let loads = null;
  function loadMap() {
    if (loads) return loads;
    try {
      loads = JSON.parse(pref(LOAD_KEY, '{}')) || {};
    } catch (e) {
      loads = {};
    }
    return loads;
  }
  function loadHow(p) {
    return p.stage !== 'media' ? loadMap().last : p.copy ? 'copy' : p.kind === 'file' ? 'file' : 'stream';
  }
  function usualLoadMs(p) {
    return +loadMap()[loadHow(p)] || 0;
  }
  function loadTook(p) {
    if (p.hadPicture) return;
    p.hadPicture = true;
    if (p.hidden0 || document.hidden || p.tries || p.early === 'media') return; // (a hidden tab loads when it's looked at)
    const m = loadMap(),
      how = loadHow(p);
    m[how] = R.usualLoad(+m[how] || 0, Math.min(60000, Date.now() - p.t0));
    m.last = how;
    setPref(LOAD_KEY, JSON.stringify(m));
  }
  // The picture's last frame, held over the stage while another comes (the next episode, another track, a
  // far jump): the new one fades in from it, or the title card does, where there was a cut to black.
  // Nothing drawn yet, and an earlier frame stays. dropFrame: the new picture is here, or none is coming.
  const FRAME_OUT_MS = 500;
  let heldFrame = null;
  function holdFrame(v) {
    if (!v || v.readyState < 2 || !v.videoWidth || !v.clientWidth) return;
    const k = Math.min(1, (v.clientWidth * Math.min(2, window.devicePixelRatio || 1)) / v.videoWidth),
      c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(v.videoWidth * k));
    c.height = Math.max(1, Math.round(v.videoHeight * k));
    c.className = 'wp-frame';
    c.setAttribute('aria-hidden', 'true');
    try {
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    } catch (e) {
      return;
    }
    if (heldFrame) heldFrame.remove();
    heldFrame = c;
    $('wp-video').appendChild(c);
  }
  function dropFrame() {
    const c = heldFrame;
    if (!c) return;
    heldFrame = null;
    c.classList.add('wp-out');
    setTimeout(function () {
      c.remove();
    }, FRAME_OUT_MS);
  }
  function stopItem() {
    clearTimeout(R.playTimer);
    if (!R.P) return;
    const p = R.P;
    R.P = null;
    holdFrame(p.v);
    playDone('stopped', p);
    clearTimeout(p.syncT);
    clearInterval(p.loadT);
    if (p.reported) stopping = report('Stopped', p);
    clearInterval(p.progress);
    dropSubs(p);
    if (p.boost) {
      try {
        p.boost.src.disconnect();
        p.boost.gain.disconnect();
        p.boost.duck.disconnect();
        p.boost.lim.disconnect();
      } catch (e) {}
      p.boost = null;
    }
    if (p.hls) {
      try {
        p.hls.destroy();
      } catch (e) {}
    }
    if (p.roll) {
      try {
        p.roll.close();
      } catch (e) {}
      p.roll = null;
    }
    try {
      p.v.removeAttribute('src');
      p.v.load();
    } catch (e) {}
    if (p.v.parentNode) p.v.parentNode.removeChild(p.v);
    R.tel('bind');
  }
  // -- what a load asks, for the item the room is on and for the one after it --
  function itemOf(id) {
    return R.item(id); // (one request with room-info.js's and local-copy.js's for the same item)
  }
  // The tracks to play it with. Sound: the one asked for if it's one of this source's (a pick carried from the
  // room's timeline), or the show's in this episode, else none: Jellyfin's own pick for the account
  function picksOf(it, audio, sub) {
    const show = it.SeriesId || it.Id,
      ms0 = (it.MediaSources || [])[0] || null;
    if (audio != null && audio >= 0 && ms0 && roomSoundPick(ms0, String(audio)) == null) audio = null;
    if (audio == null && ms0) audio = roomSoundPick(ms0, pref('wp_room_audio_' + show, ''));
    if (sub == null) sub = roomSubPick(ms0, pref('wp_room_sub_' + show, ''));
    return { audio: audio, sub: sub };
  }
  // How Jellyfin would play it here: {pi (its PlaybackInfo), profile (what was asked with), noDirect}
  function playInfo(id, it, o, bitrate, v) {
    const ms0 = (it.MediaSources || [])[0] || null;
    let noDirect = !!o.noDirect;
    const body = {
      UserId: R.A.user,
      DeviceProfile: roomProfile(probeCan(v), !!o.h264, bitrate),
      MaxStreamingBitrate: bitrate,
      AutoOpenLiveStream: true,
      EnableDirectPlay: !noDirect,
      EnableDirectStream: true,
      EnableTranscoding: true
    };
    // (Jellyfin 10.11 applies the two tracks only with MediaSourceId: without it, the account's last
    // reported track came back, so every pick played the one before it -- production 2026-11-10)
    if (ms0 && ms0.Id) body.MediaSourceId = ms0.Id;
    if (o.audio != null && o.audio >= 0) body.AudioStreamIndex = o.audio;
    if (o.burn != null) body.SubtitleStreamIndex = o.burn;
    function ask() {
      return jf('/Items/' + id + '/PlaybackInfo', { method: 'POST', body: body });
    }
    function out(pi) {
      return { pi: pi, profile: body.DeviceProfile, noDirect: noDirect };
    }
    return ask().then(function (pi) {
      const ms = pi.MediaSources && pi.MediaSources[0];
      if (!ms) throw err('nosource', 'no way to play this item');
      // a direct-play <video> sounds like directSound() (room.js): any other track asked for (or the
      // account's, Jellyfin's default), a file whose track that isn't known, or a sound this
      // browser doesn't decode: ask again without direct play
      const want = o.audio != null && o.audio >= 0 ? o.audio : ms.DefaultAudioStreamIndex,
        plays = directSound(ms);
      if (
        ms.SupportsDirectPlay &&
        !noDirect &&
        (!directSoundOk(ms, body.DeviceProfile) || (want != null && plays && want !== plays.Index))
      ) {
        noDirect = true;
        body.EnableDirectPlay = false;
        return ask().then(out);
      }
      return out(pi);
    });
  }
  function directUrl(id, ms, psid) {
    return (
      R.JF +
      '/Videos/' +
      id +
      '/stream?static=true&mediaSourceId=' +
      encodeURIComponent(ms.Id) +
      '&deviceId=' +
      encodeURIComponent(deviceId()) +
      '&ApiKey=' +
      R.A.token +
      '&PlaySessionId=' +
      encodeURIComponent(psid) +
      (ms.ETag ? '&Tag=' + ms.ETag : '')
    );
  }

  // -- the next item, made ready while this one ends --
  // Production 2026-12: a copy took 0.3-0.8 s to come on at a change of episode, a file from Jellyfin 0.5-1.9 s,
  // and the room waits for the slower of the two. So, from a minute before the countdown (aheadDue), the
  // next item's questions are asked, then its copy or file begins loading in a <video> of its own, off the
  // page. Nothing else hears of it: not Jellyfin's session, the downloads, the volume or the telemetry.
  // loadItem still decides everything when the room gets there; it finds the answers in, and a <video>
  // that has the very file it wants. A stream Jellyfin has to convert gets its answers only: an encode started
  // early would sit idle, and one Jellyfin ended meanwhile would go on from a second one, whose pieces
  // don't meet the first's (farSeek). Whether it ends them in that time isn't known: a test couldn't tell.
  const AHEAD_MAX_MS = 15 * 60000; // (a room left paused at an end: what was asked is asked again)
  let ahead = null; // {id, audio, sub (as the timeline has them), at, bitrate, info, picks, play, src, file, need, v}
  function dropVideo(v) {
    if (!v) return;
    try {
      v.removeAttribute('src');
      v.load();
    } catch (e) {}
  }
  function dropAhead() {
    const a = ahead;
    ahead = null;
    if (a) dropVideo(a.v);
  }
  function aheadFor(a, id, audio, sub) {
    return a.id === id && a.audio === (audio == null ? null : audio) && a.sub === (sub == null ? null : sub);
  }
  // every tick (room-sync.js), while an item plays
  function aheadTick() {
    const tl = R.TL,
      p = R.P,
      id = tl.queue && tl.queue[0],
      pos = R.curPos();
    if (R.failed || !p || p.item !== tl.item || !aheadDue(tl, pos, R.nextStart())) {
      dropAhead();
      return;
    }
    if (ahead && (!aheadFor(ahead, id, tl.audio, tl.sub) || Date.now() - ahead.at > AHEAD_MAX_MS)) dropAhead();
    if (tl.phase !== 'playing') return;
    if (!ahead) aheadLook(id, tl);
    else if (ahead.src && !ahead.v) aheadMedia(ahead, p, pos);
  }
  function aheadLook(id, tl) {
    const a = (ahead = {
      id: id,
      audio: tl.audio == null ? null : tl.audio,
      sub: tl.sub == null ? null : tl.sub,
      at: Date.now()
    });
    const known = R.itemInfo ? R.itemInfo(id) : null; // (room-info.js has it already: the same full item)
    Promise.all([known || itemOf(id), measureBitrate()])
      .then(function (r) {
        if (ahead !== a) return null;
        a.info = r[0];
        a.bitrate = r[1];
        a.picks = picksOf(a.info, a.audio, a.sub);
        return playInfo(id, a.info, { audio: a.picks.audio }, a.bitrate, document.createElement('video'));
      })
      .then(function (pb) {
        if (ahead !== a || !pb) return null;
        a.play = pb;
        const lc = window.__wpLocalCopy;
        return lc && lc.copyFor ? lc.copyFor(id, pb.pi.MediaSources[0], a.picks.audio, true) : { url: null };
      })
      .then(function (c) {
        if (ahead !== a || !c) return;
        const ms = a.play.pi.MediaSources[0],
          lc = window.__wpLocalCopy;
        if (c.url) a.src = c.url;
        // (a movie may come in pieces instead: that's for its load to say)
        else if (ms.SupportsDirectPlay && !a.play.noDirect && !(a.info.Type === 'Movie' && lc && lc.roll)) {
          a.file = true;
          a.need = ms.Bitrate || 0;
          a.src = directUrl(id, ms, a.play.pi.PlaySessionId);
        }
      })
      .catch(function () {}); // (its load asks again, and says what's wrong)
  }
  function aheadMedia(a, p, pos) {
    if (a.file) {
      const link = R.link();
      const fits = aheadFits({
        here: p.copy && p.kind === 'file',
        left: R.itemEnd() - pos,
        ahead: aheadOf(p) || 0,
        link: link.usual,
        now: link.now,
        need: a.need && p.ms && p.ms.Bitrate ? Math.max(a.need, p.ms.Bitrate) : 0
      });
      if (!fits) return;
    }
    const v = (a.v = document.createElement('video'));
    v.playsInline = true;
    v.preload = 'auto';
    if (a.file) v.crossOrigin = 'anonymous'; // (as its load sets it)
    v.addEventListener('error', function () {
      if (ahead !== a) return;
      dropVideo(v);
      a.v = a.src = null; // (its load tries it itself)
    });
    v.src = a.src;
  }
  // What's ready of the item the room moved on to, for its load; anything else goes
  function takeAhead(id, o) {
    const a = ahead;
    if (!a || !a.play || o.trigger !== 'item' || !aheadFor(a, id, o.audio, o.sub) || Date.now() - a.at > AHEAD_MAX_MS) {
      dropAhead();
      return null;
    }
    ahead = null;
    return a;
  }
  // o: {audio, sub, start, h264, burn, noDirect, noCopy}: tracks the room asked for, where to start, and the
  // fallbacks; why: why a reload with noCopy has none; trigger: what asked for this load, for its play
  // row: item, join, track, fallback, retry (a caller that doesn't say is a reload, never an item start);
  // tries: loads of this that took too long before it (late(), below)
  function loadItem(id, o) {
    o = o || {};
    const again = !!R.P && R.P.item === id;
    let early = again ? null : takeAhead(id, o); // (again: what's ready is still what comes after it)
    stopItem();
    // (a download ahead stands aside from here, not only once this one plays: 2026-12-15, with one running,
    // each request of a load took 2.5 s and the room waited 5 s between episodes)
    if (window.__wpLocalCopy && window.__wpLocalCopy.makeWay) window.__wpLocalCopy.makeWay(id);
    R.tel('trace', again ? 'room-reload' : 'room-item');
    // (the room is waiting for this player: this one is gone, and the new one says when it's ready)
    if (R.waitOn && R.TL) send({ type: 'tl-wait', rev: R.TL.rev, on: false });
    R.sentReadyRev = -1;
    R.sentEndedRev = -1;
    R.waitOn = false;
    R.seeking = false;
    R.sentNextRev = -1;
    R.P = {
      item: id,
      loading: true,
      meta: false,
      kind: 'hls',
      audioPick: o.audio,
      subPick: o.sub,
      h264: !!o.h264,
      burn: o.burn,
      noDirect: !!o.noDirect,
      noCopy: !!o.noCopy,
      why: o.why || '',
      trigger: o.trigger || 'track',
      t0: Date.now(),
      startAt: o.start || 0,
      hidden0: !!document.hidden,
      tries: o.tries || 0,
      stage: 'info'
    };
    if (!R.infoShown()) msg('Loading…'); // (its title card says so otherwise)
    const me0 = R.P;
    me0.playT = setTimeout(function () {
      playDone('timeout', me0);
    }, PLAY_TIMEOUT_MS);
    // No load may sit on "Loading…" for good: the room waits for this player with no time cap, so one
    // that never says ready or failed holds everyone (2026-11-10 review). Until the <video> has its
    // metadata, LOAD_TIMEOUT_MS of looked-at time (visibleMs) is the most a load gets.
    const seen = { ms: 0, at: 0 };
    me0.loadT = setInterval(function () {
      if (R.P !== me0 || me0.meta || R.failed) {
        clearInterval(me0.loadT);
        return;
      }
      if (visibleMs(seen, Date.now(), document.hidden) >= LOAD_TIMEOUT_MS) late();
    }, 1000);
    // Once more, as a stream if it was the copy that didn't come (its storage or its server's answer
    // went quiet); a second time, the player gives up: Retry, and the others aren't held.
    function late() {
      if (R.P !== me0 || R.failed) return;
      clearInterval(me0.loadT);
      playDone('timeout', me0);
      if (lateLoad(me0.tries) === 'fail') {
        failed("This didn't load in time.");
        return;
      }
      const noCopy = me0.noCopy || me0.stage === 'copy';
      loadItem(id, {
        audio: me0.audioPick,
        sub: me0.subPick,
        start: R.curPos(),
        h264: me0.h264,
        burn: me0.burn,
        noDirect: me0.noDirect,
        noCopy: noCopy,
        why: noCopy ? me0.why || 'load-timeout' : '',
        trigger: 'retry',
        tries: me0.tries + 1
      });
    }
    Promise.all([early ? early.info : itemOf(id), measureBitrate()])
      .then(function (r) {
        if (R.P !== me0) return;
        const it = r[0];
        R.P.info = it;
        R.P.show = it.SeriesId || it.Id;
        const picks = picksOf(it, o.audio, o.sub);
        R.P.audioPick = o.audio = picks.audio;
        R.P.subPick = picks.sub;
        R.P.duration = (it.RunTimeTicks || 0) / 1e7;
        $('wp-title').textContent = itemTitle(it);
        // the room moved on to this episode: a listed show is up to it now (a page coming in, or
        // reloading what's on, moves nothing: the episode chosen in Settings stands)
        if (R.advanceTo === id) {
          R.advanceTo = null;
          if (it.Type === 'Episode' && it.SeriesId) R.advanceShow(it.SeriesId, it.Id, 0);
        }
        if (R.leftItem && R.TL && R.TL.item === id) R.settleLeft(it); // (the item before: past its line, another show)
        if (R.noteWaiting && R.noteWaiting.item === id) {
          const late = timelineNote(R.noteWaiting, R.me, itemTitle(it));
          R.notice(late.text, late.icon);
          R.noteWaiting = null;
        }
        document.title = it.Name + ' · ' + R.appName;
        // (what was asked early stands if it would be asked the same now: a pick, a quality may have changed since)
        if (early && (early.bitrate !== r[1] || early.picks.audio !== picks.audio)) {
          dropVideo(early.v);
          early = null;
        }
        const v = (early && early.v) || document.createElement('video');
        if (early) {
          me0.early = 'info';
          me0.srcSet = early.v ? early.src : '';
        }
        return (early ? Promise.resolve(early.play) : playInfo(id, it, o, r[1], v)).then(function (pb) {
          if (R.P !== me0) return;
          R.P.profile = pb.profile;
          o.noDirect = pb.noDirect;
          return begin(pb.pi, v);
        });
      })
      .catch(function (e) {
        if (R.P !== me0) return;
        if (e.code === 'auth') {
          setPref('wp_room_auth', null);
          location.reload();
          return;
        }
        if (e.code === 'timeout') {
          late();
          return;
        }
        failed("Can't play this here: " + (e.message || e) + '.');
      });

    // the file this <video> plays. One loading it already (aheadMedia) keeps what it has, and says again what
    // it said before anyone listened.
    function setSrc(v, url, cors) {
      if (me0.srcSet === url) {
        me0.early = 'media';
        // (not a timer: a hidden tab's run once a second, and the start's own then just missed the next)
        Promise.resolve().then(function () {
          if (R.P === me0 && v.readyState >= 1 && !me0.meta) v.dispatchEvent(new Event('loadedmetadata'));
          if (R.P === me0 && v.readyState >= 3 && !me0.played) v.dispatchEvent(new Event('canplay'));
        });
        return;
      }
      clearSrc(v);
      if (cors) v.crossOrigin = 'anonymous'; // Jellyfin's file, read by the volume boost (Jellyfin allows any origin)
      v.src = url;
    }
    function clearSrc(v) {
      if (!me0.srcSet) return;
      me0.srcSet = '';
      v.removeAttribute('src');
      v.removeAttribute('crossorigin');
      v.load();
    }

    function begin(pi, v) {
      if (R.P !== me0) return;
      const ms = pi.MediaSources[0];
      R.P.ms = ms;
      R.P.psid = pi.PlaySessionId;
      R.P.v = v;
      v.playsInline = true;
      v.preload = 'auto';
      $('wp-video').appendChild(v);
      R.tel('bind');
      wireVideo(v);
      applyVolume();
      // a complete party copy of it here plays from disk (not with a burned-in subtitle or another
      // sound track than the copy's: those stream)
      const lc = window.__wpLocalCopy,
        gate = copyGate(o, !!(lc && lc.copyFor));
      R.P.stage = 'copy';
      return (gate ? Promise.resolve({ url: null, why: gate, pct: null }) : lc.copyFor(id, ms, o.audio)).then(
        function (c) {
          if (R.P !== me0) return;
          R.P.why = c.why;
          R.P.pct = c.pct;
          if (c.url || gate) R.P.stage = 'media';
          if (c.url) {
            R.P.kind = 'file';
            R.P.method = 'DirectPlay';
            R.P.copy = true;
            R.P.sound = c.sound != null ? c.sound : null; // (the copy's own track, whatever was asked)
            setSrc(v, c.url);
            const tag = document.createElement('span');
            tag.id = 'wp-copytag';
            tag.textContent = '· your copy';
            $('wp-title').appendChild(tag);
            fillTracks();
            R.P.loading = false;
            setMediaSession();
            return;
          }
          // a movie with no whole copy here: in pieces (local-copy-roll.js) if it can be, else streamed
          if (!gate && R.P.info && R.P.info.Type === 'Movie' && lc.roll) {
            // (a pick: the track the roll would carry first, from the plan it opens with; it never opens for another)
            const asked =
              o.audio == null || o.audio < 0
                ? Promise.resolve(null)
                : lc.rollSound
                  ? lc.rollSound(id)
                  : Promise.resolve(null);
            let other = false;
            return asked
              .then(function (sound) {
                if (R.P !== me0) return null;
                if (!piecesSound(o.audio, sound)) {
                  other = true;
                  R.P.why = 'other-audio';
                  stream();
                  return null;
                }
                return lc.roll(id, { pos: o.start || 0 });
              })
              .then(function (sess) {
                if (R.P !== me0) {
                  if (sess) sess.close();
                  return;
                }
                if (other) return;
                if (sess) {
                  R.P.why = '';
                  R.P.sound = sess.sound ? sess.sound() : null;
                  inPieces(sess);
                  return;
                }
                R.P.why = (lc.rollWhy && lc.rollWhy()) || c.why;
                stream();
              });
          }
          stream();
        }
      );
    }
    // The movie in pieces: hls.js plays a byte-range playlist of the server's conversion through the
    // roll's loaders (a fragment here is read from disk, one that isn't from the server's cache). It
    // hears where the room is, so the parts ahead come in and the ones played go.
    function inPieces(sess) {
      const v = R.P.v,
        startAt = o.start || 0;
      clearSrc(v);
      R.P.stage = 'media';
      R.P.kind = 'hls';
      R.P.method = 'DirectPlay';
      R.P.copy = true;
      R.P.roll = sess;
      const tag = document.createElement('span');
      tag.id = 'wp-copytag';
      tag.textContent = '· your copy (in pieces)';
      tag.title = 'Played from the parts of this movie downloaded here; more come in ahead, the ones played go';
      $('wp-title').appendChild(tag);
      // the room past what the server has converted (a seek far ahead while it converts): the rest streams
      function front() {
        if (!R.P || R.P.roll !== sess || sess.done() || R.P !== me0) return false;
        const want = R.curPos();
        if (!(want > sess.front() - sess.frontLead)) return false;
        sess.toStream();
        R.P.roll = null;
        loadItem(id, {
          audio: R.P.audioPick,
          sub: R.P.subPick,
          start: want,
          h264: R.P.h264,
          noCopy: true,
          why: 'past-converted',
          trigger: 'fallback'
        });
        return true;
      }
      v.addEventListener('timeupdate', function () {
        if (R.P && R.P.roll === sess && !front()) sess.at(v.currentTime);
      });
      v.addEventListener('seeking', function () {
        if (R.P && R.P.roll === sess && !front()) sess.at(R.curPos(), true);
      });
      const frontT = setInterval(function () {
        if (!R.P || R.P.roll !== sess) clearInterval(frontT);
        else front();
      }, 1000);
      loadScriptOnce('hls.min.js').then(function () {
        if (R.P !== me0) return;
        const L = sess.loaders();
        // a small buffer: the window on disk is the bank, and a fragment not here comes from the server
        const hls = (R.P.hls = new window.Hls({
          startPosition: startAt,
          pLoader: L.pLoader,
          fLoader: L.fLoader,
          maxBufferLength: 60,
          maxMaxBufferLength: 120,
          backBufferLength: 30
        }));
        const recovered = { net: 0, media: 0, pos: null };
        hls.on(window.Hls.Events.ERROR, function (_, d) {
          if (!d.fatal || R.P !== me0) return;
          const act = hlsRecovery(recovered, errorKind(d), v.currentTime);
          if (act === 'net') {
            hls.startLoad();
            return;
          }
          if (act === 'media') {
            hls.recoverMediaError();
            return;
          }
          // the copy won't play (its video refused, the server's file gone): the same place, streamed
          playDone('failed');
          loadItem(id, {
            audio: R.P.audioPick,
            sub: R.P.subPick,
            start: R.curPos(),
            h264: R.P.h264,
            noCopy: true,
            why: 'pieces-failed',
            trigger: 'fallback'
          });
        });
        hls.loadSource(sess.url);
        hls.attachMedia(v);
      });
      fillTracks();
      R.P.loading = false;
      setMediaSession();
    }
    // A stream that won't recover: loaded once more from scratch, as Retry would (a fallback from a copy
    // asks for the copy or its pieces again: one gone is no longer offered), then the Retry message.
    function giveUp(text, why) {
      if (R.P !== me0) return;
      me0.failWhy = why;
      if (lateLoad(me0.tries) === 'fail') {
        failed(text);
        return;
      }
      playDone('failed');
      // (after a moment: what broke it -- Jellyfin restarting an encode -- may still be going on)
      if (me0.retryT) return;
      msg('Reconnecting to the stream…');
      me0.retryT = setTimeout(function () {
        if (R.P !== me0 || R.failed) return;
        // (a copy that failed and is still here stays out of it: it would fail again)
        loadItem(id, {
          audio: me0.audioPick,
          sub: me0.subPick,
          start: R.curPos(),
          h264: me0.h264,
          burn: me0.burn,
          noDirect: me0.noDirect,
          noCopy: me0.noCopy && !(me0.why === 'copy-failed' && !copyHere(id)),
          why: me0.why,
          trigger: 'retry',
          tries: me0.tries + 1
        });
      }, RELOAD_WAIT_MS);
    }
    function stream() {
      const ms = R.P.ms,
        v = R.P.v,
        pi = { PlaySessionId: R.P.psid },
        startAt = o.start || 0;
      R.P.stage = 'media';
      R.P.jf = true; // Jellyfin's own stream (not a copy): room-sync.js may load it again (reloadAt)
      if (ms.SupportsDirectPlay && !o.noDirect && o.burn == null) {
        R.P.kind = 'file';
        R.P.method = 'DirectPlay';
        const ds = directSound(ms);
        R.P.sound = ds ? ds.Index : null;
        setSrc(v, directUrl(id, ms, pi.PlaySessionId), true);
      } else if (ms.TranscodingUrl) {
        if (!streamSoundOk(ms, R.P.profile))
          throw err('nosound', "Jellyfin would send its sound in a format this browser can't play");
        clearSrc(v);
        R.P.kind = 'hls';
        R.P.method = ms.SupportsDirectStream ? 'DirectStream' : 'Transcode';
        const ai = /[?&]AudioStreamIndex=(\d+)/i.exec(ms.TranscodingUrl);
        R.P.sound = ai ? +ai[1] : ms.DefaultAudioStreamIndex != null ? ms.DefaultAudioStreamIndex : null;
        loadScriptOnce('hls.min.js').then(function () {
          if (R.P !== me0) return;
          // a deep buffer (600 s; the byte cap above Chrome's MSE quota): a stall-proof bank, and
          // what downloads alongside the stream judge by
          const hls = (R.P.hls = new window.Hls({
            startPosition: startAt,
            fLoader: R.trueTimeLoader(window.Hls.DefaultConfig.loader), // each piece at its real time
            maxBufferLength: 600,
            maxMaxBufferLength: 600,
            maxBufferSize: 200e6,
            backBufferLength: 90
          }));
          const abr = (R.P.abr = { tp: [], frags: [] });
          // how late hls.js puts the picture, the last time it timed it: 0 with the loader above
          hls.on(window.Hls.Events.INIT_PTS_FOUND, function (_, d) {
            if (R.P !== me0 || !d || typeof d.initPTS !== 'number' || !(d.timescale > 0)) return;
            me0.ptsShift = Math.round((-d.initPTS / d.timescale) * 1000) / 1000;
          });
          hls.on(window.Hls.Events.FRAG_LOADED, function (_, d) {
            try {
              const stt = d.frag.stats,
                dt = (stt.loading.end - stt.loading.start) / 1000,
                bytes = stt.loaded || stt.total;
              let shared = false;
              try {
                shared = !!(window.__wpLcShare && window.__wpLcShare());
              } catch (e) {}
              if (dt > 0 && bytes > 0) {
                abr.tp.push({ t: Date.now() / 1000, bps: (bytes * 8) / dt, shared: shared });
                if (abr.tp.length > 400) abr.tp.shift();
              }
            } catch (e) {}
          });
          hls.on(window.Hls.Events.FRAG_BUFFERED, function (_, d) {
            try {
              abr.frags.push({ bytes: d.frag.stats.total, dur: d.frag.duration, at: Date.now() });
              if (abr.frags.length > 60) abr.frags.shift();
            } catch (e) {}
          });
          const recovered = { net: 0, media: 0, pos: null };
          hls.on(window.Hls.Events.ERROR, function (_, d) {
            if (!d.fatal || R.P !== me0) return;
            // the browser refused this stream's video (HEVC in fMP4): the same item again as H.264
            if (d.details === 'bufferAppendError' && !R.P.h264) {
              playDone('failed');
              loadItem(id, {
                audio: R.P.audioPick,
                sub: R.P.subPick,
                start: R.curPos(),
                h264: true,
                noCopy: R.P.noCopy,
                why: R.P.why,
                trigger: 'fallback'
              });
              return;
            }
            // the playlist itself didn't come: loading on can't fetch it again, only a fresh load can
            if (/^manifest/.test(d.details || '')) {
              giveUp('Playback failed (' + d.details + ').', hlsWhy(d));
              return;
            }
            const act = hlsRecovery(recovered, errorKind(d), v.currentTime);
            // (a moment first, longer each time: 2026-11-25 Jellyfin was restarting its encode at the seek,
            // and five loads at once all failed inside it)
            if (act === 'net') {
              setTimeout(function () {
                if (R.P === me0) hls.startLoad();
              }, netWait(recovered.net));
              return;
            }
            if (act === 'media') {
              hls.recoverMediaError();
              return;
            }
            giveUp('Playback failed (' + d.details + ').', hlsWhy(d));
          });
          hls.loadSource(abs(ms.TranscodingUrl));
          hls.attachMedia(v);
        });
      } else throw err('nosource', 'Jellyfin offered no way to play it in this browser');
      fillTracks();
      R.P.loading = false;
      setMediaSession();
    }
  }
  // what an hls.js error was, for the play row (`detail`): its kind, the HTTP status, the fragment
  function hlsWhy(d) {
    const c = d.response && d.response.code,
      f = d.frag;
    return (
      String(d.details || d.type || 'error') +
      (c != null ? ' ' + c : '') +
      (f ? ' ' + (f.sn === 'initSegment' ? 'init' : 'sn' + f.sn) : '')
    );
  }
  // This item loaded again at t, now (room-sync.js: a far jump on a Jellyfin stream, room.js farSeek;
  // a player stuck short of ready, readyStuck, or at a hole, atHole). action: what ended this load, for its play row and
  // the next one's trigger. Stuck a second time, it gives up like a late load (lateLoad): Retry, and
  // the others aren't held.
  function reloadAt(t, action) {
    const p = R.P;
    if (!p || p.loading || R.failed) return;
    const stuck = action === 'not-ready';
    playDone(action, p);
    if (stuck && lateLoad(p.tries) === 'fail') {
      failed("This didn't get ready to play.");
      return;
    }
    loadItem(p.item, {
      audio: p.audioPick,
      sub: p.subPick,
      start: Math.max(0, t),
      h264: p.h264,
      burn: p.burn,
      noDirect: p.noDirect,
      noCopy: p.noCopy,
      why: p.why,
      trigger: action,
      tries: p.tries + (stuck ? 1 : 0)
    });
  }
  R.reloadAt = reloadAt;
  const RELOAD_WAIT_MS = 5000; // a stream given up on loads again from scratch after this
  // ms before hls.js loads again after its nth fatal network error: 1, 2, 4, 8 s
  function netWait(n) {
    return Math.min(8000, 500 * Math.pow(2, n));
  }
  // an hls.js error, for hlsRecovery (room.js)
  function errorKind(d) {
    return d.type === window.Hls.ErrorTypes.NETWORK_ERROR
      ? 'net'
      : d.type === window.Hls.ErrorTypes.MEDIA_ERROR
        ? 'media'
        : '';
  }
  function wireVideo(v) {
    v.addEventListener('loadedmetadata', function () {
      if (!R.P || R.P.v !== v) return;
      const p = R.P, // (setSub may load it again, with a subtitle burned in)
        first = !p.meta; // (hls.recoverMediaError() fires it again: keep the subtitles and the message)
      p.meta = true;
      if (first) {
        msg('');
        setSub(currentSub());
      }
      stopping.then(function () {
        if (R.P !== p || p.reported) return;
        p.reported = true;
        report('Playing');
        p.progress = setInterval(function () {
          report('Progress');
        }, 10000);
      });
      R.apply();
    });
    v.addEventListener('seeked', function () {
      R.seeking = false;
      R.checkReady();
    });
    v.addEventListener('playing', function () {
      if (!R.P || R.P.v !== v) return;
      dropFrame();
      R.infoPlayed();
    });
    v.addEventListener('canplay', R.checkReady);
    v.addEventListener('canplay', function () {
      if (!R.P || R.P.v !== v) return;
      playDone('ok');
      loadTook(R.P);
      if (!v.seeking) dropFrame();
    });
    v.addEventListener('progress', R.checkReady);
    // a stall that lasts: the room waits for us (no cap; spec §10 Q4)
    v.addEventListener('waiting', function () {
      clearTimeout(waitTimer);
      waitTimer = setTimeout(function () {
        R.sayStalled(v);
      }, 1000);
    });
    v.addEventListener('ended', function () {
      if (R.P && R.P.v === v) R.sendEnded();
    });
    v.addEventListener('error', function () {
      if (!R.P || R.P.v !== v || R.P.hls) return;
      const code = v.error && v.error.code;
      // a whole copy that won't play: the same place, streamed (a decode error: the file itself is
      // bad, so it's not offered again; anything else may pass, and the next load tries it)
      if (R.P.copy) {
        const lc = window.__wpLocalCopy;
        if (code === 3 && lc && lc.copyBad) lc.copyBad(R.P.item);
        playDone('failed');
        // (deleted here meanwhile: the movie's pieces, if it has any, before a stream)
        loadItem(R.P.item, {
          audio: R.P.audioPick,
          sub: R.P.subPick,
          start: R.curPos(),
          h264: R.P.h264,
          noCopy: !copyGone(R.P),
          why: 'copy-failed',
          trigger: 'fallback',
          tries: R.P.tries
        });
        return;
      }
      // a file played directly that won't load (refused cross-origin, a format it can't take): once more as a stream
      if (R.P.method === 'DirectPlay' && !R.P.noDirect) {
        playDone('failed');
        loadItem(R.P.item, {
          audio: R.P.audioPick,
          sub: R.P.subPick,
          start: R.curPos(),
          h264: R.P.h264,
          noDirect: true,
          noCopy: R.P.noCopy,
          why: R.P.why,
          trigger: 'fallback'
        });
        return;
      }
      failed('Playback failed (error ' + code + ').');
    });
    v.addEventListener('click', R.togglePlay);
    v.addEventListener('dblclick', toggleFullscreen);
  }
  // Jellyfin's session: Continue Watching / Played, and Stopped ends the transcode at once. A player the
  // room moved on from (p.done) stops at the full runtime: Jellyfin counts that as watched whatever its
  // MaxResumePct (90), and leaving in the credits, short of that, would keep it in Continue Watching.
  //
  // stopping: the last Stopped, answered or failed. The next item's Playing waits for it. One that overtook it was
  // wiped by it (Jellyfin keeps one item per device, whichever Stopped names), and the room's viewer
  // looked idle there until the next Progress (2026-12-16: an item made ready says Playing at once).
  let stopping = Promise.resolve();
  function report(kind, p) {
    p = p || R.P;
    if (!p || !p.ms) return Promise.resolve();
    const v = p.v,
      done = kind === 'Stopped' && p.done && p.info && p.info.RunTimeTicks;
    const body = {
      ItemId: p.item,
      MediaSourceId: p.ms.Id,
      PlaySessionId: p.psid,
      PlayMethod: p.method,
      PositionTicks: done || Math.round(((v && v.currentTime) || 0) * 1e7),
      IsPaused: !v || v.paused,
      CanSeek: true,
      AudioStreamIndex: soundOf(p), // (Jellyfin remembers it: the account's next default)
      SubtitleStreamIndex: p.subNow != null ? p.subNow : -1
    };
    return jf('/Sessions/Playing' + (kind === 'Playing' ? '' : '/' + kind), {
      method: 'POST',
      body: body,
      keepalive: kind === 'Stopped'
    }).catch(function () {});
  }

  // -- tracks --
  // the track this player sounds like (p.sound, set where its media is chosen), else the one asked for
  function soundOf(p) {
    if (p.sound != null) return p.sound;
    return p.audioPick != null && p.audioPick >= 0 ? p.audioPick : p.ms ? p.ms.DefaultAudioStreamIndex : null;
  }
  function streams(type) {
    return R.P && R.P.ms
      ? (R.P.ms.MediaStreams || []).filter(function (s) {
          return s.Type === type;
        })
      : [];
  }
  function currentSub() {
    if (
      R.P.subPick != null &&
      (R.P.subPick === -1 ||
        streams('Subtitle').some(function (x) {
          return x.Index === R.P.subPick;
        }))
    )
      return R.P.subPick;
    const d = R.P.ms.DefaultSubtitleStreamIndex;
    return d == null ? -1 : ownSub(R.P.ms, d);
  }
  function fillTracks() {
    const a = $('wp-audio'),
      s = $('wp-sub');
    a.innerHTML = '';
    s.innerHTML = '';
    const cur = soundOf(R.P); // what plays, not what was asked for
    streams('Audio').forEach(function (x) {
      a.appendChild(new Option(x.DisplayTitle || x.Language || 'Track ' + x.Index, x.Index, false, x.Index === cur));
    });
    s.appendChild(new Option('Off', -1));
    const sc = currentSub();
    streams('Subtitle').forEach(function (x) {
      const kind = subtitleKind(x.Codec);
      if (!kind) return;
      s.appendChild(
        new Option(
          (x.DisplayTitle || x.Language || 'Track ' + x.Index) + (kind === 'burn' ? ' (burned in)' : ''),
          x.Index,
          false,
          x.Index === sc
        )
      );
    });
    s.value = String(sc);
    if (R.avEmpty) R.avEmpty(); // (the popover may be open: its menus have their tracks now)
  }
  function dropSubs(p) {
    p = p || R.P;
    if (!p) return;
    if (p.octo) {
      try {
        p.octo.dispose();
      } catch (e) {}
      p.octo = null;
    }
    if (p.pgs) {
      try {
        p.pgs.dispose();
      } catch (e) {}
      p.pgs = null;
    }
    p.cues = null;
    $('wp-textsubs').textContent = '';
  }
  // An ASS subtitle's text, from our server (subsync.py /subs: Jellyfin's, gzipped; or a synced
  // copy), kept for the last few tracks: Jellyfin sends Stream.ass whole, uncompressed and uncached,
  // and Show A S2's are 17 MB (2026-11-10: they showed up late, refetched on every load). null when
  // it can't be had: the caller falls back to Jellyfin's URL.
  const ASS_KEEP = 3;
  let assKept = [];
  function assText(u) {
    for (let i = 0; i < assKept.length; i++) if (assKept[i].u === u) return assKept[i].p;
    const pr = fetch(u, { headers: { 'X-WP-Token': R.A.token } })
      .then(function (r) {
        if (!r.ok) throw new Error('subs ' + r.status);
        return r.text();
      })
      .then(null, function () {
        assKept = assKept.filter(function (k) {
          return k.u !== u;
        }); // (not kept: asked again next time)
        return null;
      });
    assKept.unshift({ u: u, p: pr });
    if (assKept.length > ASS_KEEP) assKept.length = ASS_KEEP;
    return pr;
  }
  function subOffset() {
    return R.P && R.suboffsets[R.P.item] ? R.suboffsets[R.P.item] : 0;
  }
  function setSub(index) {
    if (!R.P || !R.P.ms) return;
    dropSubs();
    R.P.subNow = index;
    // what the bar's CC button turns back on (the page's, not the player's: burned-in subtitles reload it)
    if (index !== -1) ccLast = { item: R.P.item, index: index };
    renderCc();
    const s = streams('Subtitle').filter(function (x) {
      return x.Index === index;
    })[0];
    $('wp-off').hidden = !s; // the room's subtitle timing: only with a subtitle on
    const kind = s ? subtitleKind(s.Codec) : null,
      p = R.P,
      off = subOffset();
    $('wp-substyle').hidden = kind !== 'text'; // (ASS brings its own look, and PGS is pictures)
    scheduleSync(p, s ? index : null, kind);
    if (!s) {
      if (R.P.burn != null)
        loadItem(R.P.item, { audio: R.P.audioPick, sub: index, start: R.curPos(), h264: R.P.h264, trigger: 'track' });
      return;
    }
    if (kind === 'burn') {
      if (R.P.burn !== index)
        loadItem(R.P.item, {
          audio: R.P.audioPick,
          sub: index,
          start: R.curPos(),
          h264: R.P.h264,
          burn: index,
          trigger: 'track'
        });
      return;
    }
    if (R.P.burn != null) {
      loadItem(R.P.item, { audio: R.P.audioPick, sub: index, start: R.curPos(), h264: R.P.h264, trigger: 'track' });
      return;
    }
    // the room's synced copy of this subtitle (a fix that changes speed: subsync.py), else Jellyfin's
    const sf = R.subfiles[p.item],
      synced = sf && sf.sub === index && sf.fmt === syncFmt(kind);
    if (!synced && !s.DeliveryUrl) return;
    const url = synced ? location.origin + BASE + '/subsync/file/' + sf.key + '.' + sf.fmt : withKey(s.DeliveryUrl);
    if (kind === 'text') {
      fetch(url)
        .then(function (r) {
          if (!r.ok) throw new Error(r.status);
          return r.text();
        })
        .then(function (t) {
          if (R.P === p && p.subNow === index) {
            p.cues = parseVtt(t);
            startTextSubs();
          }
        })
        .catch(function () {
          if (R.P === p && p.subNow === index) msg('These subtitles failed to load.');
        });
    } else if (kind === 'ass') {
      const assUrl = synced ? url : location.origin + BASE + '/subs/' + p.item + '/' + p.ms.Id + '/' + index + '.ass';
      Promise.all([loadScriptOnce('subtitles-octopus.js'), assText(assUrl)]).then(function (got) {
        if (R.P !== p || p.subNow !== index) return;
        const fonts = (p.ms.MediaAttachments || [])
          .filter(function (a) {
            return /font|ttf|otf/i.test((a.MimeType || '') + (a.FileName || ''));
          })
          .map(function (a) {
            return withKey(a.DeliveryUrl);
          });
        const here = location.origin + BASE,
          o = {
            video: p.v,
            fonts: fonts,
            fallbackFont: here + '/libass-default.woff2',
            workerUrl: here + '/subtitles-octopus-worker.js',
            legacyWorkerUrl: here + '/subtitles-octopus-worker.js',
            timeOffset: off,
            onError: function () {
              msg('These subtitles failed to load.');
            }
          };
        if (got[1] != null) o.subContent = got[1];
        else o.subUrl = url; // (ours failed: Jellyfin's, whole)
        // libass hears the time only from the video's timeupdate / seeking / playing: turned on while
        // the room is paused, it drew nothing until someone played or seeked. Told once it's up.
        o.onReady = function () {
          if (R.P === p && p.octo && p.v.paused) p.octo.setCurrentTime(p.v.currentTime + p.octo.timeOffset);
        };
        p.octo = new window.SubtitlesOctopus(o);
      });
    } else if (kind === 'pgs') {
      import(location.origin + BASE + '/libpgs.js').then(function (m) {
        if (R.P !== p || p.subNow !== index) return;
        p.pgs = new m.PgsRenderer({
          video: p.v,
          subUrl: url,
          workerUrl: location.origin + BASE + '/libpgs.worker.js',
          timeOffset: off,
          aspectRatio: 'contain'
        });
      });
    }
  }
  function applyOffset() {
    const off = subOffset(),
      offv = $('wp-offv'),
      ot = (off > 0 ? '+' : '') + off.toFixed(1) + ' s';
    if (offv.textContent !== ot) offv.textContent = ot; // (4×/s from renderBar: skip writes that change nothing)
    renderSync();
    if (!R.P) return;
    if (R.P.octo) R.P.octo.timeOffset = off;
    if (R.P.pgs) R.P.pgs.timeOffset = off;
  }
  // -- how text subtitles look, for the whole room (its meta's subStyle) --
  // A control moved shows here at once, and goes to the room when it's let go of (change): the server's
  // answer then sets it for everyone. styleDraft: a control is being moved, so a frame from the room
  // meanwhile doesn't pull it from under the hand.
  let styleDraft = false;
  function styleInputs() {
    return Array.prototype.slice.call($('wp-substyle').querySelectorAll('[data-k]'));
  }
  function applySubStyle(s) {
    const box = $('wp-subbox'),
      v = R.subStyleVars(s);
    for (const k in v) box.style.setProperty('--wp-sub-' + k, v[k]); // ('' takes it off)
    box.classList.toggle('wp-boxed', s.opacity > 0);
    styleInputs().forEach(function (el) {
      const out = el.nextElementSibling;
      if (out && out.tagName === 'OUTPUT') out.textContent = s[el.getAttribute('data-k')] + '%';
    });
  }
  function renderSubStyle() {
    if (styleDraft) return;
    const s = R.subStyle(R.roomMeta);
    styleInputs().forEach(function (el) {
      el.value = s[el.getAttribute('data-k')];
    });
    applySubStyle(s);
  }
  function wireSubStyle() {
    const box = $('wp-substyle');
    for (const f in R.SUB_FONTS) $('wp-ss-font').add(new Option(R.SUB_FONTS[f][0], f));
    function read() {
      const s = {};
      styleInputs().forEach(function (el) {
        s[el.getAttribute('data-k')] = el.type === 'range' ? +el.value : el.value;
      });
      return s;
    }
    box.addEventListener('input', function (e) {
      styleDraft = true;
      // a background picked while there is none: one that shows
      if (e.target === $('wp-ss-bg') && +$('wp-ss-opacity').value === 0) $('wp-ss-opacity').value = 75;
      applySubStyle(read());
    });
    box.addEventListener('change', function () {
      styleDraft = false;
      send({ type: 'room-meta', subStyle: read() });
    });
    // a slider put back where it was has no change event: leaving it ends the draft
    box.addEventListener('focusout', function (e) {
      if (!styleDraft || e.target.type !== 'range') return;
      styleDraft = false;
      renderSubStyle();
    });
    $('wp-ss-reset').addEventListener('click', function () {
      styleDraft = false;
      send({ type: 'room-meta', subStyle: null });
    });
    renderSubStyle();
  }
  // -- the subtitles against the sound (subsync.py) --
  // Asked once a text or ASS subtitle has been on SYNC_AFTER_MS and the room plays with this player
  // well buffered (the server then reads the whole original, beside a stream that's under way), for
  // the subtitle and sound track this player has; polled to the answer. The answer is only offered:
  // Apply sets the room's offset (a plain shift), or plays the synced file for everyone (a fix that
  // changes speed, which an offset can't make).
  const SYNC_AFTER_MS = 20000,
    SYNC_POLL_MS = 4000;
  let syncSig = '',
    syncHidden = null,
    ccSig = '',
    ccLast = null;
  function syncFmt(kind) {
    return kind === 'text' ? 'srt' : kind === 'ass' ? 'ass' : null;
  }
  function scheduleSync(p, index, kind) {
    const a = soundOf(p),
      pos = audioPos(p.ms, a);
    const want =
      R.subsyncOn && index != null && index >= 0 && syncFmt(kind) && pos >= 0
        ? index + ':' + pos + ':' + syncFmt(kind)
        : null;
    if (p.syncFor === want) return; // (the same subtitle again: a reload of it keeps its answer)
    clearTimeout(p.syncT);
    p.syncFor = want;
    p.sync = null;
    p.syncPrev = null;
    if (want)
      p.syncT = setTimeout(function () {
        checkSync(p, want);
      }, SYNC_AFTER_MS);
    renderSync();
  }
  function checkSync(p, want) {
    if (R.P !== p || p.syncFor !== want) return;
    const again = function (ms) {
      p.syncT = setTimeout(function () {
        checkSync(p, want);
      }, ms);
    };
    if (!p.sync && (!R.TL || R.TL.phase !== 'playing' || !p.v || p.v.readyState < 3)) {
      again(5000);
      return;
    }
    const w = want.split(':');
    fetch(BASE + '/subsync', {
      method: 'POST',
      cache: 'no-store',
      body: JSON.stringify({ token: R.A.token, item: p.item, msid: p.ms.Id, sub: +w[0], pos: +w[1], fmt: w[2] })
    })
      .then(function (r) {
        return r.json();
      })
      .then(
        function (j) {
          if (R.P !== p || p.syncFor !== want) return;
          p.sync = j;
          renderSync();
          if (j.state === 'queued' || j.state === 'running') again(SYNC_POLL_MS);
        },
        function () {
          if (R.P === p && p.syncFor === want) again(30000);
        }
      );
  }
  function syncFileKey(p) {
    const sf = p && R.subfiles[p.item];
    return sf && sf.sub === p.subNow ? sf.key : null;
  }
  function renderSync() {
    const p = R.P,
      v = p ? syncView(p.sync, subOffset(), syncFileKey(p), p.syncPrev) : null;
    const sig = v ? v.text + '|' + v.act + '|' + v.hint : '';
    if (sig === syncSig) return; // (called with every bar render)
    syncSig = sig;
    $('wp-sync').hidden = !v;
    $('wp-synct').textContent = v ? v.text : '';
    $('wp-syncbtn').hidden = !v || !v.act;
    $('wp-syncbtn').textContent = v && v.act === 'undo' ? 'Undo' : 'Apply';
    // worth acting on: a chip in the bar too (until its ×: the same suggestion stays hidden; a new one shows)
    const chip = !!(v && v.hint && v.act === 'apply') && sig !== syncHidden;
    $('wp-syncchip').hidden = !chip;
    $('wp-syncchip-t').textContent = chip ? v.short || v.text : '';
    $('wp-avbtn').classList.toggle('wp-hint', !!(v && v.hint) && !chip); // hidden from the bar: a dot on tune
  }
  function hideSyncChip() {
    syncHidden = syncSig;
    syncSig = '';
    renderSync();
  }
  // The bar's CC button: subtitles off, or back on. On: the track last on in this item, else the
  // show's pick, else the source's default, else the first one listed (the Subtitles list's tracks only).
  // Neither of those two is a pick: ownSub.
  function ccTrack() {
    const p = R.P,
      opts = $('wp-sub').options,
      ok = function (i) {
        if (i == null || i === -1 || !isFinite(i)) return false;
        for (let k = 0; k < opts.length; k++) if (opts[k].value === String(i)) return true;
        return false;
      };
    const c = [
      ccLast && ccLast.item === p.item ? ccLast.index : null,
      roomSubPick(p.ms, pref('wp_room_sub_' + p.show, '')),
      p.ms && ownSub(p.ms, p.ms.DefaultSubtitleStreamIndex),
      opts.length > 1 ? ownSub(p.ms, +opts[1].value) : null
    ];
    for (let i = 0; i < c.length; i++) if (ok(c[i])) return c[i];
    return null;
  }
  function renderCc() {
    const b = $('wp-cc'),
      p = R.P,
      has = !!(p && p.ms && $('wp-sub').options.length > 1);
    const on = has && p.subNow != null && p.subNow !== -1,
      sig = has + '|' + on;
    if (sig === ccSig) return; // (called with every bar render)
    ccSig = sig;
    b.hidden = !has;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.classList.toggle('wp-on', on);
    b.firstChild.textContent = on ? 'closed_caption' : 'closed_caption_off';
    b.title = on ? 'Subtitles off' : 'Subtitles on';
  }
  function toggleCc() {
    if (!R.P || !R.P.ms) return;
    const on = R.P.subNow != null && R.P.subNow !== -1,
      to = on ? -1 : ccTrack();
    if (to == null) return;
    $('wp-sub').value = String(to);
    R.pickSub(to);
  }
  function applySync() {
    const p = R.P,
      j = p && p.sync,
      v = p ? syncView(j, subOffset(), syncFileKey(p), p.syncPrev) : null;
    if (!v || !v.act) return;
    if (v.act === 'undo') {
      if (syncFileKey(p)) send({ type: 'subfile', item: p.item, key: null });
      send({ type: 'suboffset', item: p.item, s: p.syncPrev != null ? p.syncPrev : 0 });
      p.syncPrev = null;
    } else {
      p.syncPrev = subOffset();
      if (Math.abs(j.scale - 1) >= 0.0005) {
        send({ type: 'subfile', item: p.item, sub: p.subNow, key: j.key, fmt: j.fmt });
        send({ type: 'suboffset', item: p.item, s: 0 });
      } else send({ type: 'suboffset', item: p.item, s: toRoomOffset(j.offset) });
    }
    renderSync();
  }
  // A text track's lines, drawn each frame -- only while one is loaded (startTextSubs; dropSubs clears the
  // line), and looked up again only when the time moved or the offset changed (not while paused)
  let subsDrawing = false,
    subsCues = null,
    subsT = NaN;
  function drawTextSubs() {
    const p = R.P;
    if (!p || !p.cues || !p.v) {
      subsDrawing = false;
      subsCues = null;
      return;
    }
    const t = p.v.currentTime + subOffset();
    if (p.cues !== subsCues || t !== subsT) {
      subsCues = p.cues;
      subsT = t;
      const s = cuesAt(p.cues, t),
        el = $('wp-textsubs');
      if (el.textContent !== s) el.textContent = s;
    }
    requestAnimationFrame(drawTextSubs);
  }
  function startTextSubs() {
    if (subsDrawing) return;
    subsDrawing = true;
    requestAnimationFrame(drawTextSubs);
  }

  // -- volume: 0..VOL_MAX, this browser's own (wp_room_vol; never the room's) --
  // Up to 100% it's the <video>'s own volume. Past it an element can't go, so the sound goes through
  // a gain and a soft clipper in an AudioContext -- only while boosted (the graph adds output
  // latency) and only once the context runs (it needs a click after a reload: 100% until then).
  // An element routed into it stays routed (createMediaElementSource is once per element, and a
  // routed element sounds only through the graph), so after that its gain does all of it.
  // VOL_DEFAULT: a movie mix at 100% drowned the call; the call's voices
  // start boosted instead (call.js VOL_DEFAULT)
  const VOL_MAX = 1.5,
    VOL_DEFAULT = 0.6;
  let volCtx = null,
    volWaiting = false,
    volNow = null; // volNow: volume(), for duck ticks
  function volume() {
    const v = +pref('wp_room_vol', VOL_DEFAULT);
    return isFinite(v) ? clamp(v, 0, VOL_MAX) : VOL_DEFAULT;
  }
  function volContext() {
    if (volCtx || !window.AudioContext) return volCtx;
    try {
      volCtx = new AudioContext();
    } catch (e) {
      return null;
    }
    volCtx.onstatechange = function () {
      applyVolume();
    };
    return volCtx;
  }
  function volOnClick() {
    if (volWaiting) return;
    volWaiting = true;
    document.addEventListener(
      'pointerdown',
      function () {
        volWaiting = false;
        if (volCtx)
          volCtx.resume().then(
            function () {
              applyVolume();
            },
            function () {}
          );
      },
      { once: true, capture: true }
    );
  }
  function applyVolume() {
    const p = R.P,
      v = (volNow = volume());
    renderVolume(v);
    if (!p || !p.v) return;
    const ctx = p.boost || v > 1 ? volContext() : null;
    if (ctx && ctx.state !== 'running') {
      ctx.resume().then(null, function () {});
      volOnClick();
    }
    if (!p.boost && ctx && ctx.state === 'running') {
      try {
        const src = ctx.createMediaElementSource(p.v),
          gain = ctx.createGain(),
          duck = ctx.createGain(),
          lim = ctx.createWaveShaper();
        const g0 = duckNow();
        duck.gain.value = g0;
        lim.curve = clipCurve(VOL_MAX);
        src.connect(gain);
        gain.connect(duck);
        duck.connect(lim);
        lim.connect(ctx.destination);
        p.boost = { src: src, gain: gain, duck: duck, lim: lim, g: g0 };
      } catch (e) {}
    }
    if (p.boost) {
      p.v.volume = 1;
      p.boost.gain.gain.value = v / VOL_MAX;
    } // (the curve scales it back up)
    else p.v.volume = Math.min(1, v) * duckNow();
  }
  // The call lowers the movie while someone talks: __wpHost.duck() pushes a depth every poll while it's
  // above 0. It lives on R, not the player, so a new <video> picks it up, and the slider and wp_room_vol
  // never see it. On .volume until the element is routed; after that .volume stays 1 (above), so the
  // graph has its own node for it, ramped: applyVolume() assigns `gain` outright, and on a poll it
  // would fight a ramp (and read localStorage: hence volNow). A push holds for DUCK_LEASE_MS: tick()
  // lets go if they stop, so the movie can never stay lowered.
  const DUCK_LEASE_MS = 1500,
    DUCK_RAMP_S = 0.015;
  R.duckDepth = 0;
  R.duckAt = 0;
  function duckNow() {
    return duckGain(R.duckDepth, R.duckSetting(R.roomMeta).db);
  }
  function duckTo(depth) {
    R.duckDepth = clamp(+depth || 0, 0, 1);
    R.duckAt = Date.now();
    const p = R.P,
      g = duckNow();
    if (!p || !p.v) return;
    if (p.boost) {
      if (g !== p.boost.g) {
        p.boost.g = g;
        p.boost.duck.gain.setTargetAtTime(g, p.boost.duck.context.currentTime, DUCK_RAMP_S);
      }
      return;
    }
    const vol = Math.min(1, volNow === null ? volume() : volNow) * g;
    if (p.v.volume !== vol) p.v.volume = vol;
  }
  function duckLease() {
    if (R.duckDepth > 0 && Date.now() - R.duckAt > DUCK_LEASE_MS) duckTo(0);
  }
  function renderVolume(v) {
    const pct = Math.round(v * 100),
      el = $('wp-vol'),
      lab = $('wp-volv');
    if (document.activeElement !== el) el.value = String(pct);
    lab.textContent = pct + '%';
    lab.classList.toggle('wp-boost', pct > 100);
    $('wp-volicon').textContent = pct === 0 ? 'volume_off' : pct < 50 ? 'volume_down' : 'volume_up';
    const m = $('wp-mute');
    m.setAttribute('aria-pressed', pct === 0 ? 'true' : 'false');
    m.title = pct === 0 ? 'Unmute (m)' : 'Mute (m)';
    m.setAttribute('aria-label', pct === 0 ? 'Unmute' : 'Mute');
  }
  // The bar's speaker button (and m): to 0, and back to what it was (the default after a reload muted)
  let unmuteTo = null;
  function toggleMute() {
    const v = volume();
    if (v > 0) {
      unmuteTo = v;
      setVolume(0);
    } else setVolume(unmuteTo || VOL_DEFAULT);
  }
  function setVolume(v) {
    v = clamp(+v || 0, 0, VOL_MAX);
    setPref('wp_room_vol', v === VOL_DEFAULT ? null : String(v));
    if (v > 1) volContext(); // made during the slider's own input (a gesture), so it runs
    applyVolume();
  }

  // -- the bar --
  R.dragging = false;
  function renderBar() {
    const dur = (R.P && R.P.duration) || 0,
      pos = R.P && R.P.v && R.P.meta ? R.P.v.currentTime : R.TL ? R.TL.pos : 0;
    const ppi = $('wp-pp').firstChild,
      pp = R.TL && (R.TL.phase === 'playing' || R.TL.phase === 'starting') ? 'pause' : 'play_arrow';
    if (ppi.textContent !== pp) ppi.textContent = pp;
    const tm = $('wp-time'),
      tt = fmtTime(pos) + ' / ' + fmtTime(dur);
    if (tm.textContent !== tt) tm.textContent = tt;
    renderEnds(R.TL && R.TL.item ? R.itemEnd() : 0);
    if (!R.dragging && dur) $('wp-seek').value = String(Math.round((1000 * pos) / dur));
    renderNextBtn();
    applyOffset();
    renderCc();
  }
  // "Ends at 10:42 PM", by this browser's clock: where the room is, not this player (one catching up
  // doesn't change when the movie ends). Paused, it moves on with the clock: when it would end from now
  const endsShown = { at: 0, text: '' };
  function renderEnds(end) {
    const at = endsAt(endsShown.at, Date.now(), end ? R.curPos() : 0, end);
    if (at === endsShown.at) return;
    endsShown.at = at;
    const t = at ? 'Ends at ' + new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    if (t === endsShown.text) return;
    endsShown.text = $('wp-ends').textContent = t;
  }
  // ⏭ moves the room on to what's queued (the up-next box's Play now, any time); off with nothing queued
  function renderNextBtn() {
    const btn = $('wp-next'),
      q = R.TL && R.TL.item && R.TL.queue && R.TL.queue.length ? R.TL.queue[0] : null,
      info = q && R.itemInfo ? R.itemInfo(q) : null,
      t = q ? 'Next episode' + (info && info.Name ? ': ' + info.Name : '') : 'Next episode (nothing queued)';
    if (btn.disabled !== !q) btn.disabled = !q;
    if (btn.title !== t) btn.title = t;
  }
  function toggleFullscreen() {
    const el = document.documentElement; // the whole page: the chat and the call stay with the movie
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen();
  }
  function setMediaSession() {
    if (!('mediaSession' in navigator) || !R.P || !R.P.info) return;
    try {
      const art = R.imageUrl && R.infoArt ? R.imageUrl(R.JF, R.infoArt(R.P.info).thumb, 512) : null,
        md = { title: R.P.info.Name, artist: R.P.info.SeriesName || '' };
      if (art) md.artwork = [{ src: art }];
      navigator.mediaSession.metadata = new window.MediaMetadata(md);
      navigator.mediaSession.setActionHandler('play', function () {
        R.mediaKey('play');
      });
      navigator.mediaSession.setActionHandler('pause', function () {
        R.mediaKey('pause');
      });
      navigator.mediaSession.setActionHandler('seekbackward', function () {
        R.seekRoom(R.curPos() - 10);
      });
      navigator.mediaSession.setActionHandler('seekforward', function () {
        R.seekRoom(R.curPos() + 10);
      });
    } catch (e) {}
    try {
      navigator.mediaSession.setActionHandler('nexttrack', function () {
        if (R.playNext) R.playNext();
      });
    } catch (e) {}
  }

  R.applyOffset = applyOffset;
  R.renderSubStyle = renderSubStyle;
  R.wireSubStyle = wireSubStyle;
  R.applySync = applySync;
  R.applyVolume = applyVolume;
  R.duckLease = duckLease;
  R.duckTo = duckTo;
  R.loadItem = loadItem;
  R.copyCheck = copyCheck;
  R.aheadTick = aheadTick;
  R.dropAhead = dropAhead;
  R.renderBar = renderBar;
  R.report = report;
  R.setSub = setSub;
  R.setVolume = setVolume;
  R.toggleMute = toggleMute;
  R.toggleCc = toggleCc;
  R.hideSyncChip = hideSyncChip;
  R.stopItem = stopItem;
  R.dropFrame = dropFrame;
  R.usualLoadMs = usualLoadMs;
  R.subOffset = subOffset;
  R.toggleFullscreen = toggleFullscreen;
  R.ready('player');
})();
