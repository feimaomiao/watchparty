/* Party room — watchparty's own watch page.
 * Served by watchparty at <base>/room/<id>, on its own origin; Jellyfin is only the media and sign-in
 * backend (jellyfinPublicUrl in config.json, CORS "*" there). The browser signs in once with Quick
 * Connect and keeps its own token (wp_room_auth). The SERVER owns where the movie is (timeline.py):
 * this page sends tl-* frames for what the viewer does and follows the timeline frames it gets back —
 * loads the item, lines up at the start gate (tl-ready), starts on the shared instant (`at`), nudges
 * playbackRate to stay on the shared clock (clock frames give the offset), says when it buffers
 * (tl-wait) and when the item ends (tl-ended). It reports playback to Jellyfin itself (Playing /
 * Progress / Stopped: Continue Watching, and the end of a transcode). Subtitles are drawn here, never
 * as native cues: text (VTT) by a small renderer, ASS/SSA by @jellyfin/libass-wasm, PGS by libpgs;
 * dvdsub is burned in by Jellyfin. The room's subtitle offset (suboffset frames) applies to all of
 * them as `video time + offset`. ES5 only, like the other modules. */
(function () {
  'use strict';

  var READY_AHEAD_S = 2; // buffered ahead of the start position before tl-ready (a stream)
  var STALL_OVER_S = 1; // buffered ahead again before a stall of ours is over (a stream)
  var DRIFT_OK_S = 0.05; // closer than this: playbackRate 1
  var DRIFT_RATE_MAX = 0.08; // the most playbackRate is nudged
  var SEEK_OVER_S = { file: 1.0, hls: 2.5 }; // further off than this: seek instead (an HLS seek costs a segment)
  var PIECES_SAFE_S = 120; // call.js's: this much of a movie in pieces on disk and the link is the call's
  var DUCK_DB = 12,
    DUCK_DB_MIN = 3,
    DUCK_DB_MAX = 30; // how far the movie drops while your partner talks (party.py's)

  // ---- pure helpers (node-tested in test-room-logic.js) ----
  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  // The page's own check of its socket. The server pings and the browser pongs beneath the page, so a
  // connection dead in both directions shows here only as silence (2026-11-09: the room waited for a
  // viewer whose page played on, unaware). Every LIVE_MS the page asks the server a question it
  // always answers; any frame heard clears it. live: {asked: checks a question has been out for,
  // 0 = none}; heard: a frame came since the last check. -> 'ask' (send the question), 'wait', or
  // 'dead' (out for LIVE_MISSES checks: give the socket up and open a new one). Counted in checks,
  // not seconds: a tab whose timers were held back (hidden, frozen) hears the answer before its next
  // check and isn't taken for dead -- giving up a live socket would be a drop, pausing the room. The
  // server gives a silent player about 9 s, so a socket given up here (12 s at the least) is one it
  // has closed already.
  var LIVE_MS = 4000,
    LIVE_MISSES = 3,
    LIVE_CONNECT_CHECKS = 5;
  function liveCheck(live, heard) {
    if (heard) live.asked = 0;
    if (!live.asked) {
      live.asked = 1;
      return 'ask';
    }
    if (live.asked >= LIVE_MISSES) return 'dead';
    live.asked++;
    return 'wait';
  }

  // How this page lost its last socket, told to the server in the next hello (its join line, wire.py
  // back_note), so a drop is seen from both ends: the server knows only that a socket ended.
  // sock: {openAt, heardAt} of the socket that went (0: never); gaveUp: this page let it go
  // (liveCheck, or it never opened) instead of the browser reporting a close. how: 'close' | 'dead'
  // (given up, quiet) | 'connect' (it never opened).
  function lostNote(sock, ev, gaveUp, now, online, hidden) {
    return {
      at: now,
      how: !sock.openAt ? 'connect' : gaveUp ? 'dead' : 'close',
      code: ev && typeof ev.code === 'number' ? ev.code : null,
      clean: !!(ev && ev.wasClean),
      openMs: sock.openAt ? now - sock.openAt : null,
      quietMs: sock.heardAt ? now - sock.heardAt : null,
      online: online !== false,
      hidden: !!hidden,
      tries: 0
    };
  }
  function backNote(lost, now) {
    return {
      how: lost.how,
      code: lost.code,
      clean: lost.clean,
      awayMs: Math.max(0, now - lost.at),
      openMs: lost.openMs,
      quietMs: lost.quietMs,
      tries: lost.tries,
      online: lost.online,
      hidden: lost.hidden
    };
  }
  // Where this page's player is, for the hello (2026-11-10): a drop's reconcile (timeline.py back)
  // keeps the room going when it is on the room's clock, else lines everyone up again here. P: R.P;
  // serverNow: server ms now. Playing only when the picture really is moving (not paused, not
  // waiting on a click for sound, not starved). undefined: no player to speak of.
  function playNote(P, serverNow) {
    var v = P && P.v;
    if (!v || !P.meta || !P.item || !isFinite(v.currentTime)) return undefined;
    return {
      item: P.item,
      pos: Math.round(v.currentTime * 1000) / 1000,
      at: Math.round(serverNow),
      playing: !v.paused && !P.needGesture && v.readyState >= 3
    };
  }

  // Clock samples {c: sent (local ms), s: server ms, r: received (local ms)}: the offset (server -
  // local) from the one with the shortest round trip, where the guess is best (error ≤ rtt/2).
  function clockOffset(samples) {
    var best = null;
    for (var i = 0; i < samples.length; i++) {
      var x = samples[i],
        rtt = x.r - x.c;
      if (rtt < 0) continue;
      if (!best || rtt < best.rtt) best = { offset: x.s - (x.c + x.r) / 2, rtt: rtt };
    }
    return best;
  }
  // Where the room is at server time `now` (seconds): moving only while playing, and not before `at`.
  // The room left an episode of a listed show for something else (another show, a movie, nothing)
  // past the watched line: the show moves on past it, as an episode played to its end does
  // (2026-11-10: Show B S2E19 left at 96% for Show A stayed the show's next, though Jellyfin marked it
  // played). left: {item, series, pos, dur}; now: the item loaded next (its Jellyfin item; null:
  // nothing on); show: the room's show for left.series. Only while the show is still at that episode
  // (a rewatch of an older one leaves the show alone), and not when the next one is of the same show
  // (that load moves the show to itself).
  var WATCHED_PCT = 0.9; // Jellyfin's own "played" line (MaxResumePct, 90 by default)
  function leftShow(left, now, show) {
    if (
      !left ||
      !left.series ||
      !show ||
      show.next !== left.item ||
      !(left.dur > 0) ||
      !(left.pos >= left.dur * WATCHED_PCT)
    )
      return false;
    return !now || now.SeriesId !== left.series;
  }
  // A show's next that Jellyfin marked played after the room set it (show.nextAt, party.py next_at;
  // none: set before 11-12) moves on: the room watched it some way leftShow didn't see (Show B S2E19,
  // left at 96% on 11-10, before leftShow). One picked by hand after
  // its last play (a rewatch) stays, and so does the episode the room is on now. eps: the show's
  // episodes from its next on (Jellyfin's order, with UserData); onItem: the room's item. -> {id}: the
  // first one not played since; {after}: all of eps were, so the one after the last; null: leave it.
  function playedSince(ep, atMs) {
    var u = ep && ep.UserData,
      t = u && u.Played && u.LastPlayedDate ? Date.parse(String(u.LastPlayedDate).replace(/(\.\d{3})\d+/, '$1')) : NaN;
    return isFinite(t) && t > (atMs || 0);
  }
  function healNext(eps, show, onItem) {
    if (!show || !show.next || !eps || !eps.length || eps[0].Id !== show.next || onItem === show.next) return null;
    var i = 0;
    while (i < eps.length && playedSince(eps[i], show.nextAt)) i++;
    if (!i) return null;
    return i < eps.length ? { id: eps[i].Id } : { after: eps[eps.length - 1].Id };
  }
  // Where an episode was left (s; 0: not started): the room's place in it when it's the room's item,
  // else this viewer's Jellyfin resume point (each page reports its place: room-player.js report).
  function resumeAt(ep, tl, now) {
    if (!ep) return 0;
    var s =
      tl && tl.item === ep.Id
        ? targetPos(tl, now)
        : ep.UserData && !ep.UserData.Played
          ? (ep.UserData.PlaybackPositionTicks || 0) / 1e7
          : 0;
    return s >= 1 ? Math.floor(s) : 0;
  }
  function resumeText(s) {
    return s ? ' · at ' + fmtTime(s) : '';
  }
  // the same, said after an episode's name: the room playing it now says so (its place moves)
  function epWhere(ep, tl, now) {
    if (ep && tl && tl.item === ep.Id && tl.phase === 'playing') return ' · on now';
    return resumeText(resumeAt(ep, tl, now));
  }
  function targetPos(tl, now) {
    if (!tl || tl.phase !== 'playing') return tl ? tl.pos : 0;
    return tl.pos + Math.max(0, now - tl.at) / 1000;
  }
  // drift = where this player is - where the room is (s). kind 'file' | 'hls'.
  function driftAction(drift, kind) {
    var a = Math.abs(drift);
    if (a <= DRIFT_OK_S) return { seek: false, rate: 1 };
    if (a > SEEK_OVER_S[kind === 'file' ? 'file' : 'hls']) return { seek: true, rate: 1 };
    return { seek: false, rate: +(1 - clamp(drift / 2, -DRIFT_RATE_MAX, DRIFT_RATE_MAX)).toFixed(4) };
  }
  // Seconds of buffered media ahead of position t, from the TimeRanges-like `buffered`
  // (the same copy as stall-telemetry.js's; test-room-logic.js checks they agree).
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
  // The same, for a player the browser calls ready to play at t (readyState >= 3): `buffered` may then
  // begin a little after t, and bufferAhead says 0. Chrome plays across a gap of up to 1 s at a
  // stream's start (2026-11-10: a stream whose picture began 0.4 s in played when told to, but was
  // never "ready", so the room would have waited for it for good). Such a range counts, from where
  // it begins.
  var START_GAP_S = 1;
  function startAhead(buffered, t, canPlay) {
    var a = bufferAhead(buffered, t);
    if (a > 0 || !canPlay) return a;
    try {
      for (var i = 0; i < buffered.length; i++) {
        var s = buffered.start(i);
        if (s > t && s <= t + START_GAP_S) return Math.max(0, buffered.end(i) - s);
      }
    } catch (e) {}
    return 0;
  }
  // Whether to play a paused player again: the room plays, and nothing of ours paused it (the
  // browser did: a phone's interruption, headphones pulled, its own media controls). s: {paused,
  // ended, nearEnd, needGesture, failed}. Never at the end: play() there starts the item over.
  function resumeDue(tl, now, s) {
    return (
      !!tl &&
      tl.phase === 'playing' &&
      now >= tl.at &&
      !!s.paused &&
      !s.ended &&
      !s.nearEnd &&
      !s.needGesture &&
      !s.failed
    );
  }
  // A seek of ours whose 'seeked' never came, though the player isn't seeking (the assignment threw,
  // or changed nothing): the flag would hold tl-ready and the drift loop for good.
  var SEEK_FLAG_MS = 1000;
  function seekStuck(flag, elSeeking, ms) {
    return !!flag && !elSeeking && ms >= SEEK_FLAG_MS;
  }
  // A load's time, counted only while the page is looked at (a hidden tab that never played loads no
  // media, and the room waits for that viewer by name: no time cap). w: {ms, at}. -> ms so far
  var LOAD_TIMEOUT_MS = 60000,
    LOAD_STEP_MAX_MS = 2000;
  function visibleMs(w, now, hidden) {
    var dt = w.at ? now - w.at : 0;
    w.at = now;
    if (!hidden) w.ms += clamp(dt, 0, LOAD_STEP_MAX_MS); // (a tab that slept doesn't count the sleep)
    return w.ms;
  }
  // A load that took too long: once more (a fetch that went quiet usually comes back on a new
  // connection), then this player gives up, so the others aren't held.
  function lateLoad(tries) {
    return tries ? 'fail' : 'again';
  }
  // -- a Jellyfin stream on the item's own time (2026-12-15) --
  // Jellyfin starts a mid-movie encode on the keyframe before the piece asked for (-noaccurate_seek),
  // so a piece holds an earlier moment than its place in the playlist says (by 0 to ~10 s), and by
  // another amount after every restart (a jump out of what it has encoded). hls.js times a stream by
  // the first piece it loads, set at that piece's playlist place, and again by any piece 3 s or more
  // off: the picture and sound ran late (1 to 8 s, the subtitles on time), and pieces of two encodes
  // left holes between them. Its pieces do say their real time (-copyts), so the loader reads it and
  // puts each piece there before hls.js times it: nothing is ever off.
  function mp4Boxes(dv, s, e, fn) {
    while (s + 8 <= e) {
      var sz = dv.getUint32(s);
      if (sz < 8 || s + sz > e) return;
      fn(
        String.fromCharCode(dv.getUint8(s + 4), dv.getUint8(s + 5), dv.getUint8(s + 6), dv.getUint8(s + 7)),
        s,
        s + sz
      );
      s += sz;
    }
  }
  // an fMP4 stream's init (ArrayBuffer) -> {track id: {scale, sound}}; null: not one
  function pieceTracks(buf) {
    var out = {},
      n = 0;
    try {
      var dv = new DataView(buf);
      mp4Boxes(dv, 0, dv.byteLength, function (t, s, e) {
        if (t !== 'moov') return;
        mp4Boxes(dv, s + 8, e, function (t2, s2, e2) {
          if (t2 !== 'trak') return;
          var id = 0,
            scale = 0,
            sound = false;
          mp4Boxes(dv, s2 + 8, e2, function (t3, s3, e3) {
            if (t3 === 'tkhd') id = dv.getUint32(s3 + (dv.getUint8(s3 + 8) === 1 ? 28 : 20));
            if (t3 !== 'mdia') return;
            mp4Boxes(dv, s3 + 8, e3, function (t4, s4) {
              if (t4 === 'mdhd') scale = dv.getUint32(s4 + (dv.getUint8(s4 + 8) === 1 ? 28 : 20));
              else if (t4 === 'hdlr') sound = dv.getUint32(s4 + 16) === 0x736f756e; // 'soun'
            });
          });
          if (!id || !scale) return;
          out[id] = { scale: scale, sound: sound };
          n++;
        });
      });
    } catch (e) {
      return null;
    }
    return n ? out : null;
  }
  // when a piece begins, s, by its own clock: its sound's first tfdt (what hls.js times by), else its
  // picture's. null: can't tell
  function pieceTime(buf, tracks) {
    var snd = null,
      pic = null;
    try {
      var dv = new DataView(buf);
      mp4Boxes(dv, 0, dv.byteLength, function (t, s, e) {
        if (t !== 'moof') return;
        mp4Boxes(dv, s + 8, e, function (t2, s2, e2) {
          if (t2 !== 'traf') return;
          var tr = null,
            at = null;
          mp4Boxes(dv, s2 + 8, e2, function (t3, s3) {
            if (t3 === 'tfhd') tr = tracks[dv.getUint32(s3 + 12)];
            else if (t3 === 'tfdt')
              at =
                dv.getUint8(s3 + 8) === 1
                  ? dv.getInt32(s3 + 12) * 4294967296 + dv.getUint32(s3 + 16) // (signed: AAC begins a frame before 0)
                  : dv.getUint32(s3 + 12);
          });
          if (!tr || at == null) return;
          if (tr.sound) snd = snd == null ? at / tr.scale : Math.min(snd, at / tr.scale);
          else pic = pic == null ? at / tr.scale : Math.min(pic, at / tr.scale);
        });
      });
    } catch (e) {
      return null;
    }
    return snd != null ? snd : pic;
  }
  // Where a piece goes on the item's time. time: its own (pieceTime); base: the item's own start (the
  // first piece's time, when that one was loaded: some files don't begin at 0); place: the playlist's.
  // null: leave it to hls.js (no time read, or one too far off to be the keyframe before).
  var PIECE_OFF_MAX_S = 30;
  function pieceStart(time, base, place) {
    if (time == null || !isFinite(time) || !isFinite(place)) return null;
    var at = Math.max(0, time - (base || 0));
    return Math.abs(at - place) <= PIECE_OFF_MAX_S ? at : null;
  }
  // hls.js's own loader (an fLoader for one stream), with each piece put at its real time
  function trueTimeLoader(Base) {
    var tracks = null,
      base = 0;
    function place(frag, data) {
      if (!frag || !(data instanceof ArrayBuffer)) return;
      if (frag.sn === 'initSegment') {
        tracks = pieceTracks(data);
        return;
      }
      if (!tracks) return;
      var time = pieceTime(data, tracks);
      if (frag.playlistOffset === 0) {
        if (time != null) base = Math.max(0, time);
        return; // the item's first piece is at 0 whatever its clock says
      }
      var at = pieceStart(time, base, frag.playlistOffset);
      if (at != null) frag.setStart(at);
    }
    return function (config) {
      var l = new Base(config),
        load = l.load;
      l.load = function (ctx, conf, cbs) {
        var cb = {};
        for (var k in cbs) cb[k] = cbs[k];
        cb.onSuccess = function (res, stats, c, net) {
          try {
            place(ctx.frag, res.data);
          } catch (e) {} // (as hls.js would have it)
          cbs.onSuccess(res, stats, c, net);
        };
        load.call(l, ctx, conf, cb);
      };
      return l;
    };
  }
  // A jump on a Jellyfin stream out of what's loaded loads the stream again there instead: it makes
  // Jellyfin start a new encode, whose pieces don't meet the old one's (a hole between them, above;
  // 2026-12-09: 201 s paused in one at 0:00). Back by any amount, when the room asks for it
  // (2026-12-15: the second "back 10 s" in a row was a hair under 10 and froze the room); ahead, or
  // from the drift loop, FAR_SEEK_S or more: a little past the end is still the same encode. (Ahead needs
  // it too, with every piece at its real time: after a few jumps hls.js asks for a piece past the place
  // and then the one before it, which is another encode and a hole: tests/e2e_hls, 2026-12-15.)
  // buffered: the <video>'s ranges; cur: where it is; t: the jump; timed: a piece is in; asked: the
  // room's position, not the drift loop's. An empty buffer (a load just begun: its first jump to the
  // room's place) stays an ordinary seek.
  var FAR_SEEK_S = 10,
    SEEK_SLACK_S = 1;
  function farSeek(buffered, cur, t, timed, asked) {
    if (!timed) return false;
    try {
      if (!buffered || !buffered.length) return false;
      for (var i = 0; i < buffered.length; i++)
        if (t >= buffered.start(i) - 0.1 && t <= buffered.end(i) + SEEK_SLACK_S) return false;
      if (asked && t < buffered.start(buffered.length - 1)) return true;
    } catch (e) {
      return false;
    }
    return Math.abs(t - cur) >= FAR_SEEK_S;
  }
  // The player stands at a hole: nothing (or under HOLE_EDGE_S) loaded at t, and more of it within
  // HOLE_MAX_S after. hls.js steps over one only while playing, and the room pauses for a player that
  // stalls, so it would sit there for good (2026-12-15: until someone jumped ahead). After
  // HOLE_STUCK_MS there, not playing, the stream is loaded again (room-sync.js holeCheck).
  var HOLE_EDGE_S = 0.3,
    HOLE_MAX_S = 15,
    HOLE_STUCK_MS = 2000;
  function atHole(buffered, t) {
    if (bufferAhead(buffered, t) >= HOLE_EDGE_S) return false;
    try {
      for (var i = 0; i < buffered.length; i++) {
        var s = buffered.start(i);
        if (s > t && s <= t + HOLE_MAX_S) return true;
      }
    } catch (e) {}
    return false;
  }
  // A Jellyfin stream that has its picture but never gets ready to start, while the room waits for
  // it with no time cap (2026-12-09: 201 s in that hole, until a reload): after READY_STUCK_MS of
  // looked-at time stuck short of the start position, it loads again there (a second time, it gives
  // up: lateLoad). Not a page waiting for a click, and not a copy or a movie in pieces (those wait on
  // their download, which a reload doesn't hurry). s: {phase, sent (tl-ready for this rev), stuck
  // (seeking, or not playable at the start position), stream, needGesture, failed, ms}
  var READY_STUCK_MS = 25000;
  function readyStuck(s) {
    return (
      (s.phase === 'loading' || s.phase === 'starting') &&
      !s.sent &&
      !!s.stuck &&
      !!s.stream &&
      !s.needGesture &&
      !s.failed &&
      s.ms >= READY_STUCK_MS
    );
  }
  // hls.js's fatal errors over one load: what to do about this one. st: {net, media, pos} (the
  // recoveries so far, and where the player was at the last error); kind: 'net' | 'media' | other;
  // pos: where the player is now. -> 'net' (start loading again) | 'media' (recover) | 'fail'.
  // A player that got HLS_HEALED_S on from the last error recovered: the counts start over (they
  // never did: over a long movie the sixth blip, however far apart, ended the player).
  var HLS_NET_MAX = 5,
    HLS_MEDIA_MAX = 3,
    HLS_HEALED_S = 30;
  function hlsRecovery(st, kind, pos) {
    if (st.pos != null && Math.abs(pos - st.pos) >= HLS_HEALED_S) {
      st.net = 0;
      st.media = 0;
    }
    st.pos = pos;
    if (kind === 'net' && st.net < HLS_NET_MAX) {
      st.net++;
      return 'net';
    }
    if (kind === 'media' && st.media < HLS_MEDIA_MAX) {
      st.media++;
      return 'media';
    }
    return 'fail';
  }
  // Seconds of a movie in pieces on disk past pos, unbroken (i: the roll's info(), end: the item's end):
  // PIECES_SAFE_S once all that's left is here, or its last two minutes would read as running out.
  function piecesHere(i, pos, end) {
    var here = (i && i.aheadS) || 0;
    return i && i.done && end > 0 && pos + here >= end - 1 ? PIECES_SAFE_S : here;
  }
  // left: seconds from the start position to the item's end (0 = unknown): the tail of an item
  // can't have READY_AHEAD_S buffered ahead of it
  function needAhead(want, left) {
    return left > 0 ? Math.min(want, Math.max(0, left - 0.25)) : want;
  }
  // What a stream wants ahead to go on: want, or more once it has run dry again and again (n times in the
  // last BANK_FOR_MS). A link a little too slow then makes the room wait once, for longer, where it
  // stopped every few seconds (2026-12-16, a test's slow link: a 1 s stop every 7).
  // sinceMs: since it last did. Past BANK_MAX_MS the plain want will do: a stream with a hole a few seconds
  // on never has that much unbroken, and the room must not wait for it for good.
  var BANK_FOR_MS = 120000,
    BANK_MAX_MS = 30000;
  function bankWant(want, n, sinceMs) {
    return n < 2 || sinceMs > BANK_MAX_MS ? want : Math.max(want, n === 2 ? 8 : 15);
  }
  function readyEnough(ahead, isFile, left, want) {
    return !!isFile || ahead >= needAhead(want || READY_AHEAD_S, left);
  }
  // A stall is over: the player can play on, with STALL_OVER_S here (less at the item's end: 2026-12-15
  // a stall with 0.55 s left wanted 1 s ahead, and held the room until someone pressed Next).
  // end: the item's end, 0 = unknown
  function stallOver(readyState, ahead, isFile, at, end, want) {
    var left = end > 0 ? Math.max(0.01, end - at) : 0;
    return readyState >= 3 && (!!isFile || ahead >= needAhead(want || STALL_OVER_S, left));
  }
  // Whether the info view (room-info.js) gives the call its half of the stage. The lobby does. A title card
  // only once the room has sat paused on it for SLOT_WAIT_MS, or when the call has the half already: an
  // item coming on or changing never moves the cameras over for a few seconds and back again.
  // s: {mode 'lobby' | 'card' | null, was: it has the half now, phase, heldMs: paused on this card so long}
  var SLOT_WAIT_MS = 2000;
  function slotTakes(s) {
    if (s.mode !== 'card') return s.mode === 'lobby';
    return !!s.was || (s.phase === 'paused' && s.heldMs >= SLOT_WAIT_MS);
  }
  // How long a title card's words stay over the picture after its backdrop has gone (ms): a quick change of
  // episode still shows what came on, and the picture is never held back for it. shown: how long it was up
  var TITLE_MS = 2600;
  function titleLinger(quick, shown) {
    return quick ? clamp(TITLE_MS - shown, 0, TITLE_MS) : 0;
  }
  // A position the player can actually reach: never past the item's end (end 0 = unknown).
  function reachable(pos, end) {
    return end > 0 ? Math.min(pos, Math.max(0, end - 0.05)) : pos;
  }
  // How a subtitle stream is drawn: 'text' (VTT from Jellyfin), 'ass', 'pgs', 'burn' (Jellyfin draws
  // it into the picture), or null (not a subtitle we know).
  function subtitleKind(codec) {
    var c = String(codec || '').toLowerCase();
    if (c === 'ass' || c === 'ssa') return 'ass';
    if (c === 'pgssub' || c === 'pgs' || c === 'hdmv_pgs_subtitle') return 'pgs';
    if (c === 'dvdsub' || c === 'dvd_subtitle' || c === 'vobsub' || c === 'dvbsub') return 'burn';
    if (
      c === 'subrip' ||
      c === 'srt' ||
      c === 'vtt' ||
      c === 'webvtt' ||
      c === 'mov_text' ||
      c === 'text' ||
      c === 'ttml' ||
      c === 'sub'
    )
      return 'text';
    return null;
  }
  // What this browser can decode, per canPlayType (local-copy.js's, with the <video> passed in).
  function probeCan(v) {
    var c = function (t) {
      try {
        return !!v.canPlayType(t).replace(/no/, '');
      } catch (e) {
        return false;
      }
    };
    return {
      hevc: c('video/mp4; codecs="hvc1.1.6.L120.90"'),
      vp9: c('video/webm; codecs="vp9"'),
      av1: c('video/mp4; codecs="av01.0.08M.08"'),
      mkv: c('video/x-matroska') || c('video/mkv')
    };
  }
  // A device profile from what the browser decodes (the same copy as local-copy.js's; test-room-logic.js
  // checks they agree). Keeps HEVC to the ranges a browser shows right.
  function fallbackProfile(can) {
    var v = ['h264'].concat(can.hevc ? ['hevc'] : [], can.vp9 ? ['vp9'] : [], can.av1 ? ['av1'] : []).join(',');
    var a = 'aac,mp3,opus,flac',
      dp = [{ Container: 'mp4,m4v', Type: 'Video', VideoCodec: v, AudioCodec: a }];
    if (can.mkv) dp.push({ Container: 'mkv', Type: 'Video', VideoCodec: v, AudioCodec: a });
    dp.push({ Container: 'webm', Type: 'Video', VideoCodec: 'vp8,vp9,av1', AudioCodec: 'vorbis,opus' });
    return {
      MaxStreamingBitrate: 1e9,
      MaxStaticBitrate: 1e9,
      DirectPlayProfiles: dp,
      TranscodingProfiles: [
        {
          Container: 'mp4',
          Type: 'Video',
          Context: 'Streaming',
          Protocol: 'hls',
          VideoCodec: v,
          AudioCodec: 'aac',
          MaxAudioChannels: '2'
        }
      ],
      ContainerProfiles: [],
      ResponseProfiles: [],
      CodecProfiles: [
        {
          Type: 'Video',
          Codec: 'hevc',
          Conditions: [
            {
              Condition: 'EqualsAny',
              Property: 'VideoRangeType',
              IsRequired: false,
              Value: 'SDR|HDR10|HDR10Plus|HLG|DOVIWithHDR10|DOVIWithHDR10Plus|DOVIWithHLG|DOVIWithSDR|DOVIWithEL'
            }
          ]
        }
      ],
      SubtitleProfiles: [
        { Format: 'vtt', Method: 'External' },
        { Format: 'ass', Method: 'External' },
        { Format: 'ssa', Method: 'External' }
      ]
    };
  }
  // The room's profile: subtitles the way this page draws them (§6.4), and H.264 only in HLS after
  // the browser refused an HEVC stream (bufferAppendError).
  function roomProfile(can, h264Only, bps) {
    var p = fallbackProfile(can);
    p.MaxStreamingBitrate = p.MaxStaticBitrate = bps || 1e9;
    if (h264Only) p.TranscodingProfiles[0].VideoCodec = 'h264';
    p.SubtitleProfiles = [
      { Format: 'vtt', Method: 'External' },
      { Format: 'ass', Method: 'External' },
      { Format: 'ssa', Method: 'External' },
      { Format: 'pgssub', Method: 'External' },
      { Format: 'dvdsub', Method: 'Encode' },
      { Format: 'dvbsub', Method: 'Encode' }
    ];
    // a <video> can't switch to a file's other sound tracks: Jellyfin streams any but the first
    // (jellyfin-web's own profile has this), copying the picture (SecondaryAudioNotSupported)
    p.CodecProfiles.push({
      Type: 'VideoAudio',
      Conditions: [{ Condition: 'Equals', Property: 'IsSecondaryAudio', Value: 'false', IsRequired: false }]
    });
    return p;
  }
  // Whether Jellyfin's offer will sound here. It has offered direct play of a file whose sound the
  // profile doesn't list (production 2026-10-31: an E-AC3 MKV, picture and no sound), so the
  // room checks: a direct-play <video> plays directSound()'s track (null: not known, so not direct); a
  // stream copies the source's sound when its TranscodingUrl's AudioCodec lists that codec, else
  // makes the first one listed.
  // A soft clipper's curve for a sound boosted up to max x, over a WaveShaper's input domain ±1 (the
  // sound scaled by 1/max): exactly linear below 0.6 of full scale, peaks rounded off above it (the
  // shape call.js's boosted voices use, a copy of its softClipCurve: test-call-logic.js checks they
  // agree; a DynamicsCompressor's make-up gain made 1.5x come out 0.9x).
  // How far down the call's depth 0..1 takes the movie, linear in dB: a gain, never above 1.
  function duckGain(depth, amountDb) {
    var d = +depth,
      a = +amountDb;
    return d > 0 && a > 0 ? Math.min(1, Math.pow(10, (-Math.min(d, 1) * a) / 20)) : 1;
  }
  function clipCurve(max, n) {
    n = n || 4097;
    var c = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var u = ((i / (n - 1)) * 2 - 1) * max,
        a = Math.abs(u);
      c[i] = a <= 0.6 ? u : (u < 0 ? -1 : 1) * (0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
    }
    return c;
  }
  // A sound track's place among the FILE's audio streams (ffmpeg -map 0:a:<pos>), -1 for an external
  // one or none: Jellyfin numbers an external subtitle first, so its Index is not ffmpeg's.
  function audioPos(ms, index) {
    var pos = 0,
      a = ((ms && ms.MediaStreams) || []).filter(function (s) {
        return s.Type === 'Audio';
      });
    for (var i = 0; i < a.length; i++) {
      if (a[i].Index === index) return a[i].IsExternal ? -1 : pos;
      if (!a[i].IsExternal) pos++;
    }
    return -1;
  }
  // ffsubsync moves the subtitle by x s (later when x > 0); the room's offset is added to the video's
  // time before the subtitle is looked up (cuesAt(cues, t + off), and libass / libpgs's timeOffset),
  // so a positive offset shows them EARLIER and the same fix as an offset is -x.
  function toRoomOffset(x) {
    return Math.round(-x * 100) / 100 + 0;
  }
  // What the subtitle timing row says of a sync answer (subsync.py; null: nothing to say):
  // {text, act: 'apply' | 'undo' | null, hint: worth pointing at, short: the bar chip's words (with hint)}. cur: the room's offset now;
  // fileKey: the synced file the room plays for this subtitle, if any; prev: the offset before an
  // Apply here (undo puts it back).
  function syncView(j, cur, fileKey, prev) {
    if (!j) return null;
    if (j.state === 'queued' || j.state === 'running')
      return { text: 'Checking the subtitles against the sound…', act: null, hint: false };
    // another episode's lines (subsync.py mismatch): no timing makes them right
    if (j.error === 'mismatch')
      return {
        text: "These subtitles don't match what's said: they may be another episode's. Try another track.",
        act: null,
        hint: true
      };
    if (j.state !== 'done')
      return {
        text: "Couldn't check the subtitles against the sound" + (j.error ? ' (' + j.error + ')' : '') + '.',
        act: null,
        hint: false
      };
    var undo = prev != null ? 'undo' : null;
    if (Math.abs(j.scale - 1) >= 0.0005) {
      if (fileKey && fileKey === j.key)
        return {
          text: 'Synced to this sound (they ran ×' + j.scale.toFixed(3) + ').',
          act: undo || 'undo',
          hint: false
        };
      return {
        text: 'The subtitles drift against this sound (×' + j.scale.toFixed(3) + ').',
        act: 'apply',
        hint: true,
        short: 'Subtitles drift from the sound'
      };
    }
    var d = toRoomOffset(j.offset) - cur;
    if (fileKey || Math.abs(d) < 0.1) return { text: 'In step with this sound.', act: undo, hint: false };
    var how = Math.abs(d).toFixed(1) + ' s ' + (d > 0 ? 'late' : 'early');
    return {
      text: 'The subtitles are ' + how + ' for this sound.',
      act: 'apply',
      hint: true,
      short: 'Subtitles ' + how
    };
  }
  function profileSounds(p) {
    var out = {};
    (p.DirectPlayProfiles || []).forEach(function (d) {
      String(d.AudioCodec || '')
        .toLowerCase()
        .split(',')
        .forEach(function (c) {
          if (c) out[c] = true;
        });
    });
    return out;
  }
  function fileSound(ms, index) {
    var a = (ms.MediaStreams || []).filter(function (s) {
      return s.Type === 'Audio' && !s.IsExternal;
    });
    if (index != null)
      return (
        a.filter(function (s) {
          return s.Index === index;
        })[0] || null
      );
    return (
      a.filter(function (s) {
        return s.IsDefault;
      })[0] ||
      a[0] ||
      null
    );
  }
  // The track a direct-played file sounds like, or null when that isn't known. Chrome plays an MKV's
  // FIRST audio track whatever the default flags say, but an MP4's default-flagged one (two-tone
  // files, Chrome 154, 2026-11-10: Show A S2's dual-audio MKVs, Japanese first and English flagged default,
  // played Japanese under "English - Default"). So it's known only when the two agree (one track, or
  // none flagged); a file where they don't is streamed with the track asked for. (A copy of
  // local-copy.js's directSound: test-room-logic.js checks they agree.)
  function directSound(ms) {
    var a = ((ms && ms.MediaStreams) || []).filter(function (s) {
      return s.Type === 'Audio' && !s.IsExternal;
    });
    var d = a.filter(function (s) {
      return s.IsDefault;
    })[0];
    return a.length && (!d || d === a[0]) ? a[0] : null;
  }
  function directSoundOk(ms, profile) {
    var a = (ms.MediaStreams || []).filter(function (s) {
      return s.Type === 'Audio' && !s.IsExternal;
    });
    if (!a.length) return true;
    var t = directSound(ms);
    return !!t && !!profileSounds(profile)[String(t.Codec || '').toLowerCase()];
  }
  // The track (Jellyfin index) a show's saved sound picks in this episode's source, or null. Saved is
  // a language (wp_room_audio_<show>), or a track's index from before 2026-11-10 (or a track with no
  // language): an index counts only if it's a sound track here, since a show's episodes number their
  // tracks differently (Show A: S1 English 2 + Japanese 3, S2 Japanese 1 + English 2, S3 Japanese 1).
  function roomSoundPick(ms, saved) {
    var a = ((ms && ms.MediaStreams) || []).filter(function (s) {
      return s.Type === 'Audio' && !s.IsExternal;
    });
    if (saved == null || saved === '') return null;
    var t = /^\d+$/.test(String(saved))
      ? a.filter(function (s) {
          return s.Index === +saved;
        })[0]
      : a.filter(function (s) {
          return s.Language === saved;
        })[0];
    return t ? t.Index : null;
  }
  // what a pick of this track saves for the show: its language, else its index
  function roomSoundSave(ms, index) {
    var t = ((ms && ms.MediaStreams) || []).filter(function (s) {
      return s.Type === 'Audio' && s.Index === index;
    })[0];
    return t && t.Language && t.Language !== 'und' ? t.Language : String(index);
  }
  // A show's subtitle pick, kept as what the track is: episodes number their tracks differently, and a
  // downloaded file comes before the file's own (a multi-part series: the own English track is 3, 4 or 5, and
  // 4 is German in the next episode). Saved: '-1' (off), JSON {l, x, h, f, t, i}, or a bare index
  // (before 2026-12-17, or a track with no language).
  function subTracks(ms) {
    return ((ms && ms.MediaStreams) || []).filter(function (s) {
      return s.Type === 'Subtitle';
    });
  }
  function roomSubSave(ms, index) {
    var t = subTracks(ms).filter(function (s) {
      return s.Index === index;
    })[0];
    if (!t || !t.Language || t.Language === 'und') return String(index);
    return JSON.stringify({
      l: t.Language,
      x: !!t.IsExternal,
      h: !!t.IsHearingImpaired,
      f: !!t.IsForced,
      t: t.Title || '',
      i: index
    });
  }
  // -> the track's index in this source, -1 (off), or null (nothing saved, or no track in that language:
  // Jellyfin's default). The nearest track in the language; of equals, the same index, else the first.
  function roomSubPick(ms, saved) {
    if (saved == null || saved === '') return null;
    if (String(saved) === '-1') return -1;
    var w = null;
    try {
      w = JSON.parse(saved);
    } catch (e) {}
    var a = subTracks(ms);
    if (!w || typeof w !== 'object') {
      return a.some(function (s) {
        return s.Index === +saved;
      })
        ? +saved
        : null;
    }
    var best = null,
      most = -1;
    a.forEach(function (s) {
      if (s.Language !== w.l) return;
      var n =
        (!!s.IsForced === w.f ? 16 : 0) +
        (w.t && s.Title === w.t ? 8 : 0) +
        (!!s.IsExternal === w.x ? 4 : 0) +
        (!!s.IsHearingImpaired === w.h ? 2 : 0) +
        (s.Index === w.i ? 1 : 0);
      if (n > most) {
        most = n;
        best = s.Index;
      }
    });
    return best;
  }
  // A track nobody here picked (Jellyfin's default, the first listed) -> the file's own text track in its
  // language when that one is a download, which was matched by name and can be another episode's: Jellyfin
  // lists downloads first and makes one the default. Not a picture track: some have to be burned in.
  function ownSub(ms, index) {
    var a = subTracks(ms),
      t = a.filter(function (s) {
        return s.Index === index;
      })[0];
    if (!t || !t.IsExternal) return index;
    var own = a.filter(function (s) {
      var k = subtitleKind(s.Codec);
      return (
        !s.IsExternal &&
        !s.IsForced &&
        !/\b(signs?|songs?|forced)\b/i.test(s.Title || '') &&
        s.Language === t.Language &&
        (k === 'text' || k === 'ass')
      );
    })[0];
    return own ? own.Index : index;
  }
  function streamSoundOk(ms, profile) {
    var m = /[?&]AudioCodec=([^&]*)/i.exec(ms.TranscodingUrl || '');
    if (!m) return true;
    var list = decodeURIComponent(m[1]).toLowerCase().split(',').filter(Boolean);
    var ai = /[?&]AudioStreamIndex=(\d+)/i.exec(ms.TranscodingUrl),
      t = fileSound(ms, ai ? +ai[1] : null);
    var src = t ? String(t.Codec || '').toLowerCase() : '',
      out = src && list.indexOf(src) >= 0 ? src : list[0];
    return !t || !out || !!profileSounds(profile)[out];
  }
  function vttTime(s) {
    var m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(s.trim());
    if (!m) return null;
    return +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + +(m[4] + '00').slice(0, 3) / 1000;
  }
  // WebVTT (what Jellyfin delivers for every text format) -> [{start, end, text}]; tags dropped.
  function parseVtt(text) {
    var out = [],
      blocks = String(text || '')
        .replace(/\r/g, '')
        .split(/\n\n+/);
    for (var i = 0; i < blocks.length; i++) {
      var lines = blocks[i].split('\n'),
        j = 0;
      while (j < lines.length && lines[j].indexOf('-->') === -1) j++;
      if (j >= lines.length) continue;
      var parts = lines[j].split('-->'),
        a = vttTime(parts[0]),
        b = vttTime((parts[1] || '').trim().split(/\s+/)[0] || '');
      if (a === null || b === null || b <= a) continue;
      var t = lines
        .slice(j + 1)
        .join('\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ')
        .trim();
      if (t) out.push({ start: a, end: b, text: t });
    }
    out.sort(function (x, y) {
      return x.start - y.start;
    });
    return out;
  }
  // The cues showing at subtitle time t (video time + offset), as one string.
  function cuesAt(cues, t) {
    var on = [];
    for (var i = 0; i < cues.length && cues[i].start <= t; i++) if (t < cues[i].end) on.push(cues[i].text);
    return on.join('\n');
  }
  var ID_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789'; // no 0/o/1/l: read aloud or typed, it's unambiguous
  function newRoomId(rand) {
    var s = '';
    for (var i = 0; i < 10; i++) s += ID_CHARS[Math.floor((rand || Math.random)() * ID_CHARS.length) % ID_CHARS.length];
    return s;
  }
  function roomIdFrom(pathname) {
    var m = /\/room\/([a-z0-9]{6,32})\/?$/.exec(pathname || '');
    return m ? m[1] : null;
  }
  function fmtTime(s) {
    s = Math.max(0, Math.floor(s || 0));
    var h = Math.floor(s / 3600),
      m = Math.floor((s % 3600) / 60),
      x = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (x < 10 ? '0' : '') + x;
  }
  // When the item ends by this browser's clock (ms), if the room plays on from pos: shown beside the time.
  // was: the answer shown now, kept until it is ENDS_STEP_MS off (a pause, a seek), so the clocks' own
  // small differences never flip the minute back and forth. 0: not known
  var ENDS_STEP_MS = 5000;
  function endsAt(was, now, pos, end) {
    if (!(end > 0)) return 0;
    var at = now + Math.max(0, end - pos) * 1000;
    return was && Math.abs(at - was) < ENDS_STEP_MS ? was : at;
  }
  // The room's settings as a page reads them: party.py stores only what differs from these defaults.
  function dropPauseOn(meta) {
    return !meta || meta.dropPause !== false;
  }
  function duckSetting(meta) {
    var d = meta && meta.duck,
      db = d && typeof d.db === 'number' && isFinite(d.db) ? d.db : DUCK_DB;
    return { on: !(d && d.on === false), db: clamp(Math.round(db), DUCK_DB_MIN, DUCK_DB_MAX) };
  }
  // KLIPY's own filter on the room's GIF searches (party.py GIF_FILTERS), strictest first: [its name for one,
  // what it lets through, by its docs: each takes what the one before does, and more].
  var GIF_FILTERS = [
      ['high', 'For all ages (G)'],
      ['medium', 'Mild swearing and kissing too (PG)'],
      ['low', 'Strong swearing and innuendo too (PG-13)'],
      ['off', 'Graphic too, but no nudity (R)']
    ],
    GIF_FILTER = 'medium';
  function gifFilter(meta) {
    return (meta && meta.gifFilter) || GIF_FILTER;
  }
  // -- the room's colors (its meta's `theme`: party.py clean_theme) --
  // {accent, bg}, what people picked, or none. The suggestions, [name, color], in the order new rooms take
  // them; the first is a room's accent until someone picks one (party.py ACCENT).
  var ACCENTS = [
      ['Amber', '#ffb454'],
      ['Blue', '#93b5ff'],
      ['Rose', '#f7a1cf'],
      ['Lemon', '#eedb6c'],
      ['Violet', '#b9a0ff'],
      ['Coral', '#ff9a7d']
    ],
    THEME_DEFAULT = { accent: '255, 180, 84', base: '16, 16, 20' }; // (as in room.css and chat-overlay.css)
  // A color is worked on as {l, c, h} (OKLCH): how light it looks, 0..1; how colorful; its hue, in radians.
  var ACCENT_CONTRAST = 7, // the accent on the background, at least (WCAG's ratio)
    ACCENT_L_MAX = 0.93, // lighter than this and it is white, whatever its hue
    ACCENT_L_STEP = 0.01,
    AUTO_L = 0.176, // a background nobody picked: as light as the default's black,
    AUTO_C_SHARE = 0.15, // with this much of the accent's color,
    AUTO_C_MAX = 0.022, // and no more than this
    BG_L_MIN = 0.15, // one that was picked: dark, but not black (raised shades and hairlines are lighter),
    BG_L_MAX = 0.24, // nor so light that text on it fades
    BG_C_MAX = 0.07,
    LIGHT_L = 0.965, // light mode's background, always this light: with this much of the accent's color,
    LIGHT_C_SHARE = 0.12,
    LIGHT_C_MAX = 0.016, // and no more than this;
    LIGHT_BG_C_MAX = 0.035, // or of a picked background's
    LIGHT_CONTRAST = 6, // the accent as text, darkened until it has this much on it
    LIGHT_ACCENT_L_MIN = 0.2,
    GAMUT_C_STEP = 0.004,
    GAMUT_SLACK = 0.0005; // (rounding: a color a screen has may come back this far outside 0..1)
  function hexRgb(hex) {
    return [1, 3, 5].map(function (i) {
      return parseInt(hex.slice(i, i + 2), 16);
    });
  }
  // a channel, 0..255, as light, 0..1; and back
  function toLight(v) {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  function fromLight(x) {
    x = clamp(x, 0, 1);
    return Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
  }
  function luminance(rgb) {
    return 0.2126 * toLight(rgb[0]) + 0.7152 * toLight(rgb[1]) + 0.0722 * toLight(rgb[2]);
  }
  function contrast(a, b) {
    var x = luminance(a) + 0.05,
      y = luminance(b) + 0.05;
    return Math.max(x, y) / Math.min(x, y);
  }
  // sRGB <-> OKLCH, with the numbers of its author (bottosson.github.io/posts/oklab)
  function toLch(rgb) {
    var r = toLight(rgb[0]),
      g = toLight(rgb[1]),
      b = toLight(rgb[2]),
      l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
      m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b),
      a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return {
      l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      c: Math.sqrt(a * a + bb * bb),
      h: Math.atan2(bb, a)
    };
  }
  function lchLight(L, c, h) {
    var a = c * Math.cos(h),
      b = c * Math.sin(h),
      l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3),
      m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3),
      s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ];
  }
  // as [r, g, b]: a color no screen has loses color, never its lightness or its hue
  function fromLch(L, c, h) {
    for (;;) {
      var light = lchLight(L, c, h),
        fits = light.every(function (x) {
          return x >= -GAMUT_SLACK && x <= 1 + GAMUT_SLACK;
        });
      if (fits || c === 0) return light.map(fromLight);
      c = Math.max(0, c - GAMUT_C_STEP);
    }
  }
  // The colors every shade of the page comes from, as "r, g, b": the picks, made readable, once for a dark page
  // and once for a light one (`light`). Dark: the background is held dark, or takes a little of the accent's
  // color when nobody picked one; then the accent is made lighter until it stands out on it.
  function themeColors(theme) {
    var pick = validColor(theme && theme.accent) || ACCENTS[0][1],
      bg = validColor(theme && theme.bg),
      a = toLch(hexRgb(pick)),
      b = bg ? toLch(hexRgb(bg)) : null,
      plain = !bg && pick === ACCENTS[0][1],
      out = plain ? { accent: THEME_DEFAULT.accent, base: THEME_DEFAULT.base } : darkColors(a, b);
    // (a neutral page for the default colors, as in the dark)
    out.light = lightColors(a, b, plain ? 0 : LIGHT_C_SHARE);
    return out;
  }
  function darkColors(a, b) {
    var base = b
        ? fromLch(clamp(b.l, BG_L_MIN, BG_L_MAX), Math.min(b.c, BG_C_MAX), b.h)
        : fromLch(AUTO_L, Math.min(a.c * AUTO_C_SHARE, AUTO_C_MAX), a.h),
      L = Math.min(ACCENT_L_MAX, a.l),
      accent = fromLch(L, a.c, a.h);
    while (contrast(accent, base) < ACCENT_CONTRAST && L < ACCENT_L_MAX) {
      L += ACCENT_L_STEP;
      accent = fromLch(L, a.c, a.h);
    }
    return { accent: accent.join(', '), base: base.join(', ') };
  }
  // Light: the background a tint of the same hue; the accent in two: `accent`, darkened until it reads as text,
  // and `fill`, the bright one of the dark page, for what is solid (its text is dark)
  function lightColors(a, b, share) {
    var base = fromLch(LIGHT_L, b ? Math.min(b.c, LIGHT_BG_C_MAX) : Math.min(a.c * share, LIGHT_C_MAX), (b || a).h),
      L = a.l,
      accent = fromLch(L, a.c, a.h);
    while (contrast(accent, base) < LIGHT_CONTRAST && L > LIGHT_ACCENT_L_MIN) {
      L -= ACCENT_L_STEP;
      accent = fromLch(L, a.c, a.h);
    }
    return { accent: accent.join(', '), base: base.join(', '), fill: darkColors(a, null).accent };
  }
  // ...as the properties set on <html>: both sets, always. The stylesheets pick one (room.css: the dark one, and
  // in light mode the light one, but for the areas that stay dark).
  function themeVars(theme) {
    var c = themeColors(theme);
    return {
      '--wp-dark-accent-rgb': c.accent,
      '--wp-dark-base-rgb': c.base,
      '--wp-light-accent-rgb': c.light.accent,
      '--wp-light-base-rgb': c.light.base,
      '--wp-light-fill-rgb': c.light.fill
    };
  }
  // `theme` with one of its colors picked ('': none, the default), as party.py clean_theme keeps it: only what
  // differs from the default, and null when nothing does
  function themeWith(theme, key, hex) {
    var out = Object.create(null),
      accent = key === 'accent' ? hex : (theme || {}).accent,
      bg = key === 'bg' ? hex : (theme || {}).bg;
    if (accent && accent !== ACCENTS[0][1]) out.accent = accent;
    if (bg) out.bg = bg;
    return out.accent || out.bg ? out : null;
  }
  // What wp_room_theme holds for a theme: those properties (null: the default colors, nothing kept)
  function keptColors(theme) {
    return theme ? JSON.stringify(themeVars(theme)) : null;
  }
  // A new room's accent: the suggestion the fewest of these rooms (cards of /rooms.json) have, the first in
  // the list on a tie
  function leastUsedAccent(rooms) {
    var used = ACCENTS.map(function (a) {
      return (rooms || []).filter(function (c) {
        return ((c.theme && c.theme.accent) || ACCENTS[0][1]) === a[1];
      }).length;
    });
    return ACCENTS[used.indexOf(Math.min.apply(null, used))][1];
  }
  // How text subtitles look in the room (party.py clean_sub_style: the same names, limits and defaults,
  // and only what differs from them is stored). A font is [its name here, font-family, font-weight]:
  // ones a Mac and a PC already have.
  var SUB_FONTS = {
      sans: ['Default', '', ''],
      bold: ['Bold', '', '700'],
      wide: ['Wide', 'Verdana, "DejaVu Sans", sans-serif', ''],
      serif: ['Serif', 'Georgia, "Times New Roman", serif', ''],
      mono: ['Typewriter', '"Courier New", Courier, monospace', '700']
    },
    SUB_STYLE = { font: 'sans', size: 100, color: '#ffffff', bg: '#000000', opacity: 0, pos: 6 };
  function subStyle(meta) {
    var s = (meta && meta.subStyle) || {},
      out = {};
    for (var k in SUB_STYLE) out[k] = typeof s[k] === typeof SUB_STYLE[k] ? s[k] : SUB_STYLE[k];
    if (!Object.prototype.hasOwnProperty.call(SUB_FONTS, out.font)) out.font = SUB_STYLE.font;
    return out;
  }
  // That style as room.css's --wp-sub-* ('' = the look without one). The text's edge is dark round light
  // text and light round dark text, so it reads on any picture.
  function subStyleVars(s) {
    var t = hexRgb(s.color),
      f = SUB_FONTS[s.font];
    return {
      font: f[1],
      weight: f[2],
      size: s.size / 100,
      pos: s.pos + '%',
      color: s.color,
      edge: 0.299 * t[0] + 0.587 * t[1] + 0.114 * t[2] < 110 ? '#fff' : '#000',
      bg: 'rgba(' + hexRgb(s.bg).join(', ') + ', ' + s.opacity / 100 + ')'
    };
  }
  // The mouse wheel over a volume slider -> {steps, acc}: +1 louder (wheel up), -1 quieter, 0 not yet.
  // One step per mouse notch (a big delta); a trackpad's run of small deltas steps every WHEEL_STEP_PX,
  // carried in `acc` (reset when the direction turns). Copied in room.js and chat-overlay.js (a test
  // checks they agree).
  var WHEEL_STEP_PX = 40;
  function wheelSteps(acc, dy, mode) {
    var px = (+dy || 0) * (mode === 1 ? 33 : mode === 2 ? 400 : 1);
    if (!px) return { steps: 0, acc: acc || 0 };
    if (Math.abs(px) >= WHEEL_STEP_PX) return { steps: px < 0 ? 1 : -1, acc: 0 };
    acc = (acc || 0) * px > 0 ? acc + px : px;
    if (Math.abs(acc) >= WHEEL_STEP_PX) return { steps: acc < 0 ? 1 : -1, acc: 0 };
    return { steps: 0, acc: acc };
  }
  // Edit room's "7TV emote sets" box -> set ids (party.py clean_emote_sets keeps the same ones): ids or
  // 7tv.app links, split on spaces and commas, no repeats, at most 5. [] = the server's own sets.
  function parseEmoteSets(text) {
    var out = [];
    String(text || '')
      .split(/[\s,]+/)
      .forEach(function (w) {
        var m = /emote-sets\/([0-9A-Za-z]{1,40})/.exec(w),
          id = m ? m[1] : /^[0-9A-Za-z]{1,40}$/.test(w) ? w : '';
        if (id && out.indexOf(id) === -1) out.push(id);
      });
    return out.slice(0, 5);
  }
  // -- the viewer's own name and color, for the homepage's editor (room-home.js startProfile). These
  // are chat-overlay.js's (its Settings > You), copied because the homepage doesn't load the overlay;
  // a test checks the copies agree. --
  // The colors offered: the overlay's named ones, once each (only the hex goes to the server).
  var COLOR_SWATCHES = [
    ['red', '#ff4d4d'],
    ['orange', '#ff9f40'],
    ['yellow', '#ffd93d'],
    ['green', '#4caf50'],
    ['teal', '#1abc9c'],
    ['cyan', '#33d6e0'],
    ['blue', '#5b9cff'],
    ['purple', '#b07cff'],
    ['magenta', '#ff5cc8'],
    ['pink', '#ff8fc7'],
    ['brown', '#c08457'],
    ['white', '#ffffff'],
    ['gray', '#b0b4ba'],
    ['lime', '#9ccc65'],
    ['gold', '#ffca28']
  ];
  function colorSwatches() {
    return COLOR_SWATCHES.map(function (c) {
      return { name: c[0], hex: c[1] };
    });
  }
  function validColor(s) {
    return /^#[0-9a-f]{6}$/i.test(String(s == null ? '' : s)) ? String(s) : '';
  }
  function displayName(nick, user) {
    var n = (nick == null ? '' : String(nick)).trim();
    return n || (user == null ? '' : String(user));
  }
  // the color of someone who picked none: a hue from their account name
  function colorForUser(name) {
    var h = 0;
    name = String(name || '');
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
    return 'hsl(' + h + ', 70%, 66%)';
  }
  // An account picture's address on this server (rooms.py picture_get), from its id; '' for none.
  function picPath(id) {
    return /^[0-9a-f]{32}$/.test(String(id || '')) ? '/pictures/' + id + '.jpg' : '';
  }
  // Who's in a room, each with whose the name is and their picture: the server's `who`, or (a server from
  // before it) the names alone.
  function whoOf(who, names) {
    if (Array.isArray(who)) return who;
    return (names || []).map(function (n) {
      return { user: n, name: n, pic: '' };
    });
  }
  // The square of a w x h picture that becomes an account picture: around (cx, cy), 1/zoom of its short
  // side, kept inside it (so cx, cy come back moved when it would have stuck out).
  function cropSquare(w, h, zoom, cx, cy) {
    var side = Math.min(w, h) / Math.max(1, zoom || 1),
      half = side / 2;
    cx = clamp(cx, half, w - half);
    cy = clamp(cy, half, h - half);
    return { x: cx - half, y: cy - half, side: side, cx: cx, cy: cy };
  }
  // A name as typed -> as the server will keep it (wire.py _clean_field): no control characters,
  // trimmed, 64 code points at most (counted as the server counts: an emoji is never cut in half).
  function cleanNick(s) {
    var cp =
      String(s || '')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .trim()
        .match(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g) || [];
    return cp.slice(0, 64).join('');
  }
  // The room is held for a viewer whose connection went (timeline.py): play releases it (Keep watching).
  function dropHeld(tl) {
    return !!tl && tl.phase === 'waiting' && tl.why === 'dropped';
  }
  // Whether the server would take a pause now (timeline.py command): a pure call's pause while the room
  // buffers must land too, or the room resumes behind it.
  function hostPauses(tl) {
    return !!tl && (tl.phase === 'playing' || tl.phase === 'starting' || tl.phase === 'waiting');
  }
  // -- skip and up next (spec 2026-11-06) --
  var SEG_LABEL = { Intro: 'Skip Intro', Recap: 'Skip Recap', Outro: 'Skip Credits', Preview: 'Skip Preview' };
  var SEG_MIN_S = 2; // a shorter segment isn't worth a button
  var SEG_JOIN_S = 2; // a Preview this close after an Outro is one span with it
  var SKIP_LEFT_S = 2; // this close to the item's end there's nothing left to skip
  var TAIL_S = 2; // a span ending this close to the item's end reaches it
  var UPNEXT_S = 15; // the countdown (timeline.py's next_at is where it ends)
  var AUTO_LEFT_S = 1; // a deadline this close to the end: tl-ended moves the room, no auto
  // Jellyfin's MediaSegments Items -> [{type, label, start, end}] in seconds, sorted. end: the item's
  // (0 = unknown: nothing to clamp to).
  function parseSegments(items, end) {
    var out = [],
      merged = [];
    (items || []).forEach(function (x) {
      if (!x || typeof SEG_LABEL[x.Type] !== 'string') return;
      var s = x.StartTicks / 1e7,
        e = end > 0 ? Math.min(x.EndTicks / 1e7, end) : x.EndTicks / 1e7;
      if (e - s >= SEG_MIN_S) out.push({ type: x.Type, label: SEG_LABEL[x.Type], start: s, end: e }); // (NaN fails this too)
    });
    out.sort(function (a, b) {
      return a.start - b.start;
    });
    out.forEach(function (x) {
      var last = merged[merged.length - 1];
      if (last && last.type === 'Outro' && x.type === 'Preview' && x.start <= last.end + SEG_JOIN_S)
        last.end = Math.max(last.end, x.end);
      else merged.push(x);
    });
    return merged;
  }
  // Whether nothing worth staying for comes after this span: Intro and Recap never are that.
  function reachesEnd(seg, end) {
    return seg.type !== 'Intro' && seg.type !== 'Recap' && seg.end >= end - TAIL_S;
  }
  // The Skip button at room position pos, half-open spans: {label, act: 'seek' | 'next', to}, or null.
  // queued: a press on the tail moves the room on; else it goes to the end and the last second plays out.
  function skipAction(segs, pos, end, queued) {
    if (!(end > 0) || end - pos < SKIP_LEFT_S) return null;
    for (var i = 0; i < segs.length; i++) {
      var x = segs[i];
      if (pos < x.start || pos >= x.end) continue;
      var tail = reachesEnd(x, end);
      return { label: x.label, act: tail && queued ? 'next' : 'seek', to: tail ? end : x.end };
    }
    return null;
  }
  // Where the countdown starts: the span reaching the end, else UPNEXT_S before it (null: end unknown).
  function upNextStart(segs, end) {
    if (!(end > 0)) return null;
    for (var i = 0; i < segs.length; i++) if (reachesEnd(segs[i], end)) return segs[i].start;
    return Math.max(0, end - UPNEXT_S);
  }
  function upNextDeadline(start, end) {
    return Math.min(start + UPNEXT_S, end);
  }
  // The position to arm (tl-next arm), or null for not now: only inside the countdown. A seek past
  // its deadline arms nothing, or the room would jump at once; the item plays out and tl-ended moves it.
  function upNextArm(tl, now, segs, end) {
    if (!tl || tl.phase !== 'playing' || tl.nextAt != null || tl.stay || !tl.queue || !tl.queue.length) return null;
    var start = upNextStart(segs, end);
    if (start === null) return null;
    var dl = upNextDeadline(start, end),
      pos = targetPos(tl, now);
    return pos >= start && pos < dl ? dl : null;
  }
  // The up-next panel at server time now: {text, title, go, cancel, auto}, or null for none. The count is
  // the server's number against the room's position, so a pause or a stall freezes it. next: the queued
  // item's details, if they're in. auto: say tl-next auto now (never past a viewer who dropped: refused).
  function upNextView(tl, now, end, next) {
    if (!tl || !tl.item || !tl.queue || !tl.queue.length) return null;
    var title = !next ? '' : next.Type === 'Episode' ? epLabel(next) : next.Name || '';
    if (tl.phase === 'paused' && tl.why === 'ended')
      return { text: 'Up next', title: title, go: 'Play next', cancel: false, auto: false };
    if (tl.nextAt === null || tl.nextAt === undefined) return null;
    var left = tl.nextAt - targetPos(tl, now),
      n = Math.max(0, Math.ceil(left));
    return {
      text: n ? 'Up next in ' + n : 'Up next',
      title: title,
      go: 'Play now',
      cancel: true,
      auto:
        left <= 0 &&
        (tl.phase === 'playing' || tl.phase === 'waiting') &&
        !dropHeld(tl) &&
        end - tl.nextAt >= AUTO_LEFT_S
    };
  }
  // The next item made ready before the room is on it (room-player.js, aheadTick). aheadDue: from AHEAD_S
  // before the countdown to it can start; a pause there keeps what's ready but starts nothing.
  var AHEAD_S = 60;
  function aheadDue(tl, pos, start) {
    return !!(tl && tl.queue && tl.queue.length) && start !== null && pos >= start - AHEAD_S;
  }
  // Whether the connection can carry the next file beside what plays now, which comes first. here: what plays is
  // on this disk; left: s to its end; ahead: s of it loaded; link: the connection as usually measured (0:
  // unknown), now: as measured just now (0: not); need: the higher of the two files' rates, bits/s.
  var AHEAD_BANK_S = 8,
    AHEAD_LINK = 3;
  function aheadFits(o) {
    if (o.here || o.left - o.ahead <= 0.5) return true;
    var link = o.now > 0 ? Math.min(o.now, o.link || o.now) : o.link;
    return o.ahead >= AHEAD_BANK_S && o.need > 0 && link >= AHEAD_LINK * o.need;
  }
  // Who a start waits for (the server's waitingFor, [{user, name}]), as words: "you and Bob", or ''.
  function waitingWords(list, me) {
    var you = false,
      names = [];
    (list || []).forEach(function (w) {
      if (w && w.user === me) you = true;
      else if (w) names.push(w.name || w.user);
    });
    if (you) names.unshift('you');
    if (names.length < 2) return names[0] || '';
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }
  // -- how each viewer's player is doing (the copy-state frames' state and eta), said to the others --
  // A player says: loading (nothing to play yet), click (the browser wants a click first), stalled (it ran
  // dry), low (a stream coming in slower than it plays, close to running dry), failed, ok. The server adds
  // away: their connection dropped a moment ago, and the room plays on for now (hub.py). eta, s: until it
  // can play again; for low, until it runs dry; null when there's nothing to go by.
  var RATE_WINDOW_MS = 15000, // how far back a stream's speed is looked at
    RATE_MIN_MS = 5000,
    LOW_ON_S = 10, // this little ahead, and dry within LOW_DRY_S, is low; until LOW_OFF_S is ahead
    LOW_OFF_S = 16,
    LOW_DRY_S = 30,
    LATE_MS = 8000, // a wait this long with no estimate says how long it has been
    FAILED_SAID_MS = 30000,
    LOW_SAID_S = 15, // the others hear of a low one only this close to it
    ETA_MAX_S = 600;
  // Seconds of the item coming in per second, from [{t ms, end: where the buffer ends, s}]; null: too little seen
  function fillRate(seen) {
    if (seen.length < 2) return null;
    var a = seen[0],
      b = seen[seen.length - 1];
    if (b.t - a.t < RATE_MIN_MS) return null;
    return Math.max(0, ((b.end - a.end) * 1000) / (b.t - a.t));
  }
  // s: {failed, click, ready: nothing to wait for on this page, loaded: it has had a picture, usualMs: what a
  // load here usually takes, tookMs: this one so far, ahead, need: s wanted ahead to go on, stalled,
  // rate (fillRate), piece: a stream's pieces {s, dur, at} (room-sync.js pieceOf), now: ms, stream, left: s to the item's end, was: the state it was in}
  function playerState(s) {
    if (s.failed) return { state: 'failed', eta: null };
    if (s.click) return { state: 'click', eta: null };
    if (!s.ready || s.stalled) {
      var ms = null;
      if (!s.loaded) ms = s.usualMs > 0 ? s.usualMs - s.tookMs : null;
      // (as many pieces as it takes, less the time the one under way has had)
      else if (s.piece)
        ms = Math.max(1, Math.ceil((s.need - s.ahead) / s.piece.dur)) * s.piece.s * 1000 - (s.now - s.piece.at);
      else if (s.rate > 0.05) ms = (Math.max(0, s.need - s.ahead) * 1000) / s.rate;
      return {
        state: s.stalled ? 'stalled' : 'loading',
        eta: ms > 0 ? Math.min(ETA_MAX_S, Math.ceil(ms / 1000)) : null
      };
    }
    if (s.stream && s.rate !== null && s.rate < 0.95 && s.ahead < s.left - 1) {
      var dry = s.ahead / (1 - s.rate);
      if (s.ahead < (s.was === 'low' ? LOW_OFF_S : LOW_ON_S) && dry < (s.was === 'low' ? 2 : 1) * LOW_DRY_S)
        return { state: 'low', eta: Math.max(1, Math.round(dry)) };
    }
    return { state: 'ok', eta: null };
  }
  // Whether the others should hear of it now. last: {state, eta, at ms} as sent, or null
  function stateDue(last, h, now) {
    if (!last) return h.state !== 'ok';
    if (last.state !== h.state) return true;
    if (h.state === 'ok' || now - last.at < 3000) return false;
    var left = last.eta === null ? null : last.eta - (now - last.at) / 1000;
    if (h.eta === null) return false; // (theirs runs out by itself)
    return left === null || Math.abs(left - h.eta) >= 4;
  }
  // One user's entry of the copy-states frame that came at `at`, its eta run down to now; null: none
  function stateOf(users, user, at, now) {
    var best = null;
    (users || []).forEach(function (u) {
      if (u.user !== user || !u.state) return;
      if (!best || best.state === 'failed' || (u.state === 'ok' && best.state !== 'ok')) best = u; // (two tabs: the one that plays)
    });
    if (!best) return null;
    var left = typeof best.eta === 'number' ? best.eta - (now - at) / 1000 : 0;
    return { state: best.state, eta: left >= 0.5 ? left : null, name: best.name || best.user };
  }
  // 'about 6 s', 'about 40 s', 'about 2 min'
  function aboutS(s) {
    if (s >= 90) return 'about ' + Math.round(s / 60) + ' min';
    return 'about ' + (s > 10 ? Math.round(s / 5) * 5 : Math.max(1, Math.round(s))) + ' s';
  }
  // What a wait says after its words. w: {states: user -> stateOf, sinceMs: how long it has been}
  function waitTail(tl, w) {
    if (!w) return '';
    var users =
      tl.phase === 'waiting'
        ? tl.why === 'dropped'
          ? []
          : [tl.by]
        : (tl.waitingFor || []).map(function (x) {
            return x.user;
          });
    var eta = 0;
    for (var i = 0; i < users.length && eta !== null; i++) {
      var s = w.states[users[i]];
      eta = s && s.eta !== null ? Math.max(eta, s.eta) : null;
    }
    if (eta) return ' ' + aboutS(eta);
    return w.sinceMs >= LATE_MS ? ' ' + Math.floor(w.sinceMs / 1000) + ' s so far' : '';
  }
  // While the room plays: whose player is in trouble, this viewer's first. sinceMs: user -> how long so
  function troubleLine(states, me, sinceMs) {
    var mine = states[me];
    if (mine && mine.state === 'low')
      return (
        'This video comes in slower than it plays. It may stop to load' +
        (mine.eta ? ' in ' + aboutS(mine.eta) : '') +
        '.'
      );
    for (var u in states) {
      var s = states[u];
      if (u === me || !s || !(sinceMs[u] >= 1500)) continue; // (a blink of one isn't worth a line)
      if (s.state === 'failed' && sinceMs[u] > FAILED_SAID_MS) continue; // (said: not over the picture all night)
      if (s.state === 'failed') return s.name + "'s video stopped working. The room goes on without it.";
      if (s.state === 'away')
        return s.name + ' lost the connection. Reconnecting… ' + Math.floor(sinceMs[u] / 1000) + ' s';
      if (s.state === 'click') return s.name + ' has to click on their page before it can play.';
      if (s.state === 'loading' || s.state === 'stalled')
        return s.name + "'s video is loading…" + (s.eta ? ' ' + aboutS(s.eta) : '');
      if (s.state === 'low' && s.eta && s.eta <= LOW_SAID_S)
        return s.name + "'s video is running low. It may stop to load in " + aboutS(s.eta) + '.';
    }
    return '';
  }
  // What a load usually takes in this browser, per way of playing: a running average (ms)
  function usualLoad(was, ms) {
    return Math.round(was > 0 ? was * 0.7 + ms * 0.3 : ms);
  }
  // The status line for a timeline frame. me = this viewer's user name; w: waitTail's, when there is one
  function statusLine(tl, me, w) {
    var s = statusWords(tl, me, w);
    return /…$/.test(s) && tl && tl.item ? s + waitTail(tl, w) : s;
  }
  function statusWords(tl, me, w) {
    if (!tl || !tl.item) return 'Nothing playing. Search above to start something.';
    var who = tl.by === me ? 'You' : tl.byNick || tl.by || 'Someone';
    var held = waitingWords(tl.waitingFor, me),
      many = held.indexOf(' and ') >= 0;
    switch (tl.phase) {
      case 'loading':
        return held ? 'Loading… waiting for ' + held + '.' : 'Loading…';
      case 'starting':
        if (held === 'you') return 'Starting when your player is ready…';
        var only = w && (tl.waitingFor || []).length === 1 && w.states[tl.waitingFor[0].user];
        if (only && only.state === 'click') return 'Starting when ' + held + ' has clicked on their page…';
        return held
          ? 'Starting when ' + held + (many ? ' are' : ' is') + ' ready…'
          : 'Starting when everyone is ready…';
      case 'waiting':
        if (tl.why === 'dropped') return 'Waiting for ' + (tl.byNick || tl.by || 'someone') + ' to come back…';
        return tl.by === me ? 'Waiting for your player to catch up…' : 'Waiting for ' + who + ' (buffering)…';
      case 'paused':
        if (tl.why === 'ended') return 'Finished.';
        if (tl.why === 'pause') return who + ' paused at ' + fmtTime(tl.pos);
        if (tl.why === 'seek') return who + ' moved to ' + fmtTime(tl.pos);
        return 'Paused at ' + fmtTime(tl.pos);
      case 'playing':
        if (tl.stay) return 'Stopping after this one (' + tl.stay + ' cancelled).';
        return ''; // (a next one is the pop-up's and the title card's to say: here it stayed all episode)
    }
    return '';
  }

  // A chat line for a timeline frame (posted through the overlay), or text null for nothing to say.
  // key: the same person's same action at the same spot is one line, whatever the start gate does
  // around it. needsTitle: a load/next names the item, once its title is known.
  function timelineNote(tl, me, title) {
    if (!tl || !tl.item) return { key: '', text: null, icon: '' };
    var key = [tl.item, tl.why, tl.by, tl.pos].join('|'),
      mine = tl.by === me;
    var who = mine ? 'You' : tl.byNick || tl.by || 'Someone';
    var text = null,
      icon = '', // the pop-up's Material icon (chat-overlay.js notice)
      needsTitle = false;
    switch (tl.why) {
      case 'load':
        needsTitle = true;
        icon = 'movie';
        text = title ? who + ' put on ' + title : null;
        break;
      case 'next':
        needsTitle = true;
        icon = 'movie';
        text = title ? 'Next up: ' + title : null;
        break;
      case 'play':
        icon = 'play_arrow';
        text = who + (tl.pos > 1 ? ' resumed at ' + fmtTime(tl.pos) : ' started it');
        break;
      case 'pause':
        icon = 'pause';
        text = who + ' paused at ' + fmtTime(tl.pos);
        break;
      case 'seek':
        icon = 'fast_forward';
        text = who + ' jumped to ' + fmtTime(tl.pos);
        break;
      case 'buffering':
        icon = 'hourglass_empty';
        text = 'Waiting for ' + (mine ? 'you' : who) + ' (buffering)';
        break;
      case 'dropped':
        icon = 'wifi_off';
        text = who + ' dropped';
        break;
      case 'recon':
        icon = 'wifi';
        text = who + ' came back behind: lining up at ' + fmtTime(tl.pos);
        break;
      case 'ended':
        icon = 'stop';
        text = 'Finished';
        break;
    }
    return { key: key, text: text, icon: icon, needsTitle: needsTitle };
  }
  function itemTitle(it) {
    if (!it) return '';
    return it.Type === 'Episode'
      ? it.SeriesName + ' — S' + (it.ParentIndexNumber || 0) + 'E' + (it.IndexNumber || 0) + ' ' + it.Name
      : it.Name;
  }

  // -- the room info view's words and pictures (room-info.js), from a Jellyfin item (/Users/{u}/Items/{id}) --
  // Its pictures as {id, type, tag, index} (only ones Jellyfin has a tag for): an episode's logo and
  // backdrop are its series' (Parent*); the backdrop falls back to a thumb, and an episode's to its still.
  function infoArt(it) {
    var none = { backdrop: null, logo: null, thumb: null };
    if (!it) return none;
    var tags = it.ImageTags || {},
      bd = it.BackdropImageTags || [],
      pbd = it.ParentBackdropImageTags || [];
    var ref = function (id, type, tag, index) {
      return id && tag ? { id: id, type: type, tag: tag, index: index == null ? null : index } : null;
    };
    var backdrop = ref(it.Id, 'Backdrop', bd[0], 0) || ref(it.ParentBackdropItemId, 'Backdrop', pbd[0], 0);
    var thumb = ref(it.Id, 'Thumb', tags.Thumb) || ref(it.ParentThumbItemId, 'Thumb', it.ParentThumbImageTag);
    return {
      backdrop: backdrop || thumb || (it.Type === 'Episode' ? ref(it.Id, 'Primary', tags.Primary) : null),
      logo: ref(it.Id, 'Logo', tags.Logo) || ref(it.ParentLogoItemId, 'Logo', it.ParentLogoImageTag),
      thumb: thumb || backdrop
    };
  }
  function imageUrl(base, ref, w) {
    if (!ref) return null;
    return (
      base +
      '/Items/' +
      ref.id +
      '/Images/' +
      ref.type +
      (ref.index != null ? '/' + ref.index : '') +
      '?tag=' +
      encodeURIComponent(ref.tag) +
      '&maxWidth=' +
      w +
      '&quality=85'
    );
  }
  function runtimeText(ticks) {
    var m = Math.round((ticks || 0) / 6e8);
    if (m <= 0) return '';
    return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  }
  // The facts under the title, as [{k, t}]: year (a show's run), content rating, score, runtime (not
  // a show's), up to three genres.
  function infoMeta(it) {
    if (!it) return [];
    var out = [],
      y = it.ProductionYear || (it.PremiereDate ? +String(it.PremiereDate).slice(0, 4) : 0);
    if (it.Type === 'Series' && y) {
      var end = it.EndDate ? +String(it.EndDate).slice(0, 4) : 0;
      out.push({ k: 'year', t: it.Status === 'Ended' ? (end && end !== y ? y + '–' + end : String(y)) : y + '–' });
    } else if (y) out.push({ k: 'year', t: String(y) });
    if (it.OfficialRating) out.push({ k: 'rating', t: it.OfficialRating });
    if (it.CommunityRating) out.push({ k: 'score', t: '★ ' + (Math.round(it.CommunityRating * 10) / 10).toFixed(1) });
    if (it.Type !== 'Series' && runtimeText(it.RunTimeTicks))
      out.push({ k: 'runtime', t: runtimeText(it.RunTimeTicks) });
    if (it.Genres && it.Genres.length) out.push({ k: 'genres', t: it.Genres.slice(0, 3).join(', ') });
    return out;
  }
  // An episode's place in its show ("Season 2, episode 3"; a special: "Special"), '' for anything else.
  function episodePlace(it) {
    if (!it || it.Type !== 'Episode') return '';
    if (!it.ParentIndexNumber) return 'Special' + (it.IndexNumber ? ' ' + it.IndexNumber : '');
    return 'Season ' + it.ParentIndexNumber + (it.IndexNumber != null ? ', episode ' + it.IndexNumber : '');
  }
  // Who's in the room (the present frame's names), from this viewer's side. mine: this viewer's name there.
  function hereLine(names, mine) {
    var others = (names || []).slice(),
      i = others.indexOf(mine);
    if (i !== -1) others.splice(i, 1);
    if (!others.length) return 'Just you here so far';
    if (others.length > 3)
      return 'You, ' + others.slice(0, 2).join(', ') + ' and ' + (others.length - 2) + ' others are here';
    return (
      (others.length === 1 ? 'You and ' : 'You, ' + others.slice(0, -1).join(', ') + ' and ') +
      others[others.length - 1] +
      ' are here'
    );
  }
  // Who's in the call this viewer isn't in (the overlay's view().members), '' for nobody.
  function callLine(names) {
    var n = (names || []).length;
    if (!n) return '';
    if (n > 3) return names.slice(0, 2).join(', ') + ' and ' + (n - 2) + ' others are in a call';
    return (
      (n === 1 ? names[0] + ' is' : names.slice(0, -1).join(', ') + ' and ' + names[n - 1] + ' are') + ' in a call'
    );
  }

  // The room's shows -> what this browser downloads: each show's next n episodes (lists, in the room's
  // order, each starting at the show's next episode), one round per position, so every show's next
  // episode comes before any show's second.
  function downloadPlan(lists, n) {
    var out = [],
      seen = {};
    for (var k = 0; k < n; k++) {
      for (var i = 0; i < lists.length; i++) {
        var e = lists[i] && lists[i][k];
        if (e && e.Id && !seen[e.Id]) {
          seen[e.Id] = 1;
          out.push(e);
        }
      }
    }
    return out;
  }
  // What goes to local-copy.js as the room's list: its movies, then what plays next (the room's queue:
  // the rest of a season, so only the first n: true episodes ahead, where a show's own list starts at
  // the one on now), then the shows' episodes. Each item once.
  function copyFeed(movies, queue, plan, n) {
    var out = [],
      seen = {};
    movies.concat(queue.slice(0, n), plan).forEach(function (x) {
      if (x && x.Id && !seen[x.Id]) {
        seen[x.Id] = 1;
        out.push(x);
      }
    });
    return out;
  }
  // A listed movie's line in the Shows panel. o: {want (all of it), how (local-copy.js movieHow), roll
  // (rollStatus: what's here in pieces), copy (status: a whole copy), streamOnly}
  function movieLine(o) {
    var sz = function (n) {
      return n >= 1e9 ? (n / 1073741824).toFixed(1) + ' GB' : Math.round((n || 0) / 1048576) + ' MB';
    };
    var c = o.copy || {},
      r = o.roll,
      held = r && r.held;
    if (c.state === 'done') return 'The whole movie is downloaded here';
    if (c.state === 'downloading' || c.state === 'partial')
      return (
        'Whole movie · ' +
        (c.pct == null ? 'part of it' : c.pct + '%') +
        ' here' +
        (c.state === 'downloading' ? ' · downloading' : '')
      );
    if (o.streamOnly && !held) return 'Not downloaded here yet (Streaming only)';
    if (o.want && r && r.nofit)
      return (
        'Whole movie needs ' +
        sz(r.need) +
        ': more than Storage for copies leaves, so it comes in parts · ' +
        sz(held) +
        ' here'
      );
    if (o.want && held)
      return (
        'Whole movie · ' +
        sz(held) +
        (r.size ? ' of ' + sz(r.size) : '') +
        ' here' +
        (r.all ? ' · all of it' : r.fetching ? ' · downloading' : '')
      );
    if (o.how === 'original') return 'Plays as it is, so it downloads whole · not here yet';
    if (held)
      return (
        'In parts · ' +
        sz(held) +
        ' of it here' +
        (r.open && r.aheadS ? ', ' + fmtTime(r.aheadS) + ' ahead of the room' : '') +
        (r.fetching ? ' · downloading' : '')
      );
    return (o.want ? 'Whole movie' : 'In parts') + ' · not downloaded here yet';
  }
  // -- a load of the room's player, as telemetry (room-player.js posts one `play` row per load) --
  // why this load won't ask for a copy at all ('': it asks). o: loadItem's; lc: local-copy.js has answered
  function copyGate(o, lc) {
    return o.noCopy ? o.why || 'error' : !lc ? 'not-ready' : o.burn != null ? 'burned-subs' : '';
  }
  // whether a movie's pieces play this sound: none asked for, or the track the roll's conversion
  // carries (sound: its index; null: it doesn't say, so only what Jellyfin picks by itself). The
  // room's PlaybackInfo now names the pick, so its DefaultAudioStreamIndex IS the pick: not a test.
  function piecesSound(want, sound) {
    return want == null || want < 0 || (sound != null && want === sound);
  }
  function srcKindOf(p) {
    if (p.copy) return p.kind === 'file' ? 'copy' : 'pieces';
    return { DirectPlay: 'direct', DirectStream: 'remux', Transcode: 'transcode' }[p.method] || '';
  }
  // p: the player; action: ok | timeout | stopped | failed; o: {ts, now (ms), user, deviceId, ahead, pct, call,
  // link (bits/s, room.js linkSummary's usual), level (a stream's cap, bits/s)}
  function playRow(p, action, o) {
    return {
      type: 'play',
      ts: o.ts,
      user: o.user,
      deviceId: o.deviceId,
      item: p.info ? itemTitle(p.info) : '',
      itemId: p.item,
      pos: Math.round(p.startAt * 100) / 100,
      srcKind: srcKindOf(p),
      reason: p.why || undefined,
      ahead: o.ahead == null ? undefined : Math.round(o.ahead),
      pct: o.pct == null ? undefined : o.pct,
      trigger: p.trigger,
      durationMs: Math.max(0, o.now - p.t0),
      action: action,
      call: !!o.call,
      hidden: !!o.hidden,
      startHidden: !!p.hidden0,
      // the sound asked for and the one heard (Jellyfin indexes; 2026-11-10's English label over
      // Japanese sound), and the subtitle on (-1 none)
      audioPick: num(p.audioPick),
      sound: num(p.sound),
      soundLang: langOf(p.ms, p.sound),
      sub: num(p.subNow),
      early: p.early || undefined, // (made ready while the item before played: 'info' its details, 'media' its file too)
      // a Jellyfin stream: how late hls.js put the picture, s (0 but for a bug: trueTimeLoader)
      ptsShift: num(p.ptsShift),
      // the connection to the server as this browser usually measures it, and a stream's cap, kbps
      linkKbps: o.link > 0 ? Math.round(o.link / 1000) : undefined,
      levelKbps: o.level > 0 ? Math.round(o.level / 1000) : undefined,
      detail: p.failWhy || undefined
    }; // (what stopped a stream: room-player.js hlsWhy)
  }
  function num(v) {
    return typeof v === 'number' && isFinite(v) ? v : undefined;
  }
  function langOf(ms, index) {
    var s =
      ms &&
      index != null &&
      (ms.MediaStreams || []).filter(function (x) {
        return x.Type === 'Audio' && x.Index === index;
      })[0];
    return s && s.Language ? String(s.Language).slice(0, 8) : undefined;
  }
  function epLabel(e) {
    return e ? 'S' + (e.ParentIndexNumber || 0) + 'E' + (e.IndexNumber || 0) + (e.Name ? ' ' + e.Name : '') : '';
  }
  // a copy's state (local-copy.js status) as a badge
  function copyBadge(st) {
    if (!st) return '';
    if (st.state === 'done') return '✓';
    if (st.state === 'downloading') return (st.pct != null ? st.pct + '%' : '') + '↓';
    if (st.state === 'partial') return st.pct != null ? st.pct + '%' : '…';
    if (st.state === 'stale') return '!';
    return '·';
  }

  // The stream's speed, for downloads alongside it (local-copy.js reads __wpHost.stream()).
  function median(a) {
    if (!a || !a.length) return null;
    var b = a.slice().sort(function (x, y) {
      return x - y;
    });
    return b[Math.floor(b.length / 2)];
  }
  // Per-fragment throughput samples {t, bps, shared} since t0, as bps. shared: loaded while a party
  // copy downloaded alongside the stream (local-copy.js, window.__wpLcShare) -- that fragment shared
  // the connection, so its rate says nothing about the pipe; left out of every decision.
  function cleanBps(samples, t0) {
    var out = [];
    for (var i = 0; i < samples.length; i++) if (samples[i].t >= t0 && !samples[i].shared) out.push(samples[i].bps);
    return out;
  }
  // the download under way (local-copy.js job()) as the bar shows it
  function dlText(j) {
    if (!j) return '';
    var ep = /S\d+E\d+/.exec(j.name || ''),
      who = ep ? ep[0] : j.name || 'a copy';
    return '↓ ' + who + (j.pct != null ? ' ' + j.pct + '%' : '') + (j.share ? ' (alongside)' : '');
  }

  function ago(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 90) return 'just now';
    if (sec < 3600) return Math.round(sec / 60) + ' min ago';
    if (sec < 86400 * 2) return Math.round(sec / 3600) + ' h ago';
    return Math.round(sec / 86400) + ' days ago';
  }
  // what a room holds, by name: the item on, else its shows ('' while Jellyfin's names are still coming)
  function roomOn(card, items) {
    if (card.item && items[card.item]) return itemTitle(items[card.item]);
    var names = (card.shows || [])
      .map(function (x) {
        var it = items[x.series || x.movie];
        return it ? it.Name : '';
      })
      .filter(Boolean);
    return names.length > 2 ? names.slice(0, 2).join(', ') + ' and ' + (names.length - 2) + ' more' : names.join(', ');
  }
  // the homepage list's line under a room's name: who's in it and what's on, or what it holds and when
  // it was last used
  function cardLine(card, items, nowS) {
    var on = card.item && items[card.item] ? itemTitle(items[card.item]) : '';
    if (card.people.length)
      return card.people.join(', ') + ' here' + (on ? (card.phase === 'playing' ? ' · watching ' : ' · on ') + on : '');
    var holds = roomOn(card, items) || (card.shows && card.shows.length ? '' : 'Nothing on yet');
    return (holds ? holds + ' · ' : '') + 'used ' + ago(nowS - card.active);
  }
  var HERO_DOING = {
    playing: 'Watching ',
    paused: 'Paused on ',
    loading: 'Starting ',
    starting: 'Starting ',
    waiting: 'Starting '
  };
  // the homepage's featured room (room-home.js featureRoom), in sentences: what's on (the line under its
  // name), and who's in it or when it was last used
  function heroLines(card, items, nowS) {
    var on = card.item && items[card.item] ? itemTitle(items[card.item]) : '',
      ppl = card.people,
      live = ppl.length > 0;
    var names = ppl.length > 1 ? ppl.slice(0, -1).join(', ') + ' and ' + ppl[ppl.length - 1] : ppl[0];
    return {
      live: live,
      who: live
        ? names + (ppl.length > 1 ? ' are here' : ' is here')
        : 'No one here · last used ' + ago(nowS - card.active),
      on: on
        ? (!live ? 'Left off at ' : HERO_DOING[card.phase] || 'On ') + on
        : roomOn(card, items) || (card.shows && card.shows.length ? '' : 'Nothing on yet')
    };
  }

  // Edit room's Save: what this dialog changed from `opened`, applied to the room's list as it is now
  // (it was moved on or added to while the dialog stood open, and Save writes the whole list).
  function mergeShows(opened, mine, now) {
    function key(x) {
      return x.series || x.movie;
    }
    function byKey(l) {
      var o = Object.create(null);
      l.forEach(function (x) {
        o[key(x)] = x;
      });
      return o;
    }
    var was = byKey(opened),
      cur = byKey(now),
      have = byKey(mine),
      out = [];
    mine.forEach(function (x) {
      var b = was[key(x)],
        c = cur[key(x)];
      if (b && !c) return; // someone took it off
      out.push(
        x.series && b && c && (x.next || null) === (b.next || null) ? { series: x.series, next: c.next || null } : x
      );
    });
    now.forEach(function (x) {
      if (!was[key(x)] && !have[key(x)])
        out.push(x.movie ? { movie: x.movie } : { series: x.series, next: x.next || null });
    });
    return out;
  }
  var helpers = {
    mergeShows: mergeShows,
    clockOffset: clockOffset,
    timelineNote: timelineNote,
    itemTitle: itemTitle,
    median: median,
    cleanBps: cleanBps,
    dlText: dlText,
    piecesHere: piecesHere,
    PIECES_SAFE_S: PIECES_SAFE_S,
    ago: ago,
    cardLine: cardLine,
    heroLines: heroLines,
    copyFeed: copyFeed,
    movieLine: movieLine,
    copyGate: copyGate,
    piecesSound: piecesSound,
    srcKindOf: srcKindOf,
    playRow: playRow,
    downloadPlan: downloadPlan,
    epLabel: epLabel,
    copyBadge: copyBadge,
    targetPos: targetPos,
    driftAction: driftAction,
    bufferAhead: bufferAhead,
    readyEnough: readyEnough,
    stallOver: stallOver,
    needAhead: needAhead,
    bankWant: bankWant,
    slotTakes: slotTakes,
    titleLinger: titleLinger,
    aheadDue: aheadDue,
    aheadFits: aheadFits,
    reachable: reachable,
    subtitleKind: subtitleKind,
    probeCan: probeCan,
    fallbackProfile: fallbackProfile,
    roomProfile: roomProfile,
    audioPos: audioPos,
    toRoomOffset: toRoomOffset,
    syncView: syncView,
    clipCurve: clipCurve,
    duckGain: duckGain,
    directSoundOk: directSoundOk,
    streamSoundOk: streamSoundOk,
    parseVtt: parseVtt,
    cuesAt: cuesAt,
    newRoomId: newRoomId,
    roomIdFrom: roomIdFrom,
    fmtTime: fmtTime,
    endsAt: endsAt,
    statusLine: statusLine,
    fillRate: fillRate,
    playerState: playerState,
    stateDue: stateDue,
    stateOf: stateOf,
    troubleLine: troubleLine,
    usualLoad: usualLoad,
    waitingWords: waitingWords,
    SEEK_OVER_S: SEEK_OVER_S,
    dropPauseOn: dropPauseOn,
    duckSetting: duckSetting,
    SUB_FONTS: SUB_FONTS,
    SUB_STYLE: SUB_STYLE,
    GIF_FILTERS: GIF_FILTERS,
    gifFilter: gifFilter,
    subStyle: subStyle,
    subStyleVars: subStyleVars,
    ACCENTS: ACCENTS,
    themeColors: themeColors,
    themeVars: themeVars,
    themeWith: themeWith,
    leastUsedAccent: leastUsedAccent,
    keptColors: keptColors,
    parseEmoteSets: parseEmoteSets,
    wheelSteps: wheelSteps,
    dropHeld: dropHeld,
    hostPauses: hostPauses,
    infoArt: infoArt,
    imageUrl: imageUrl,
    runtimeText: runtimeText,
    infoMeta: infoMeta,
    episodePlace: episodePlace,
    hereLine: hereLine,
    callLine: callLine,
    liveCheck: liveCheck,
    LIVE_MISSES: LIVE_MISSES,
    lostNote: lostNote,
    backNote: backNote,
    playNote: playNote,
    startAhead: startAhead,
    resumeDue: resumeDue,
    seekStuck: seekStuck,
    visibleMs: visibleMs,
    lateLoad: lateLoad,
    farSeek: farSeek,
    atHole: atHole,
    HOLE_STUCK_MS: HOLE_STUCK_MS,
    pieceTracks: pieceTracks,
    pieceTime: pieceTime,
    pieceStart: pieceStart,
    trueTimeLoader: trueTimeLoader,
    readyStuck: readyStuck,
    READY_STUCK_MS: READY_STUCK_MS,
    hlsRecovery: hlsRecovery,
    LOAD_TIMEOUT_MS: LOAD_TIMEOUT_MS
  };
  helpers.leftShow = leftShow;
  helpers.playedSince = playedSince;
  helpers.healNext = healNext;
  helpers.resumeAt = resumeAt;
  helpers.resumeText = resumeText;
  helpers.epWhere = epWhere;
  helpers.parseSegments = parseSegments;
  helpers.skipAction = skipAction;
  helpers.upNextStart = upNextStart;
  helpers.upNextDeadline = upNextDeadline;
  helpers.upNextArm = upNextArm;
  helpers.upNextView = upNextView;
  helpers.directSound = directSound;
  helpers.roomSoundPick = roomSoundPick;
  helpers.roomSoundSave = roomSoundSave;
  helpers.roomSubPick = roomSubPick;
  helpers.roomSubSave = roomSubSave;
  helpers.ownSub = ownSub;
  helpers.colorSwatches = colorSwatches;
  helpers.validColor = validColor;
  helpers.displayName = displayName;
  helpers.colorForUser = colorForUser;
  helpers.cleanNick = cleanNick;
  helpers.picPath = picPath;
  helpers.whoOf = whoOf;
  helpers.cropSquare = cropSquare;
  // A Jellyfin path or URL with the viewer's key on it. The key goes to Jellyfin only: a subtitle's
  // DeliveryUrl can be absolute and on another host (an external-URL subtitle), and the token there is
  // the viewer's whole Jellyfin account.
  function keyedUrl(u, jf, token) {
    u = /^https?:/.test(u) ? u : jf + u;
    if (u.indexOf(jf + '/') !== 0 || /[?&](api_key|ApiKey)=/i.test(u)) return u;
    return u + (u.indexOf('?') < 0 ? '?' : '&') + 'api_key=' + token;
  }
  helpers.keyedUrl = keyedUrl;
  // -- a viewer's settings for a room: this browser's, and that room's only --
  // Each room keeps its own (2026-11-24; before that every room in a browser shared one value of each):
  // {at, v: {key: value}} under wp_room_set:<id>, by the keys those values had before. What's about the
  // browser rather than the room stays shared: the sign-in, the volume, the storage copies may take
  // (wp_lc_budget_gb: one disk), where they're saved and when watched ones go (wp_lc_store, wp_lc_clean,
  // wp_lc_movie_days), and the tests' own knobs.
  // Streaming only is the server's, per user per room (copy-pref).
  var SET_KEY = 'wp_room_set:',
    SET_ROOMS_MAX = 60;
  var ROOM_SETTING =
    /^(?:wp_lc_(?:ahead|stream_share|quality|play)$|wp_lc_lang:|wp_lc_whole:|wp_room_(?:bitrate$|theme$|audio_|sub_))/;
  function roomSetting(k) {
    return ROOM_SETTING.test(k);
  }
  function roomSettings(ls, id) {
    try {
      var j = JSON.parse(ls.getItem(SET_KEY + id) || 'null');
      if (j && j.v && typeof j.v === 'object') return j;
    } catch (e) {}
    return null;
  }
  function roomSettingGet(ls, id, k, d) {
    var s = id ? roomSettings(ls, id) : null,
      v = s ? s.v[k] : undefined;
    return typeof v === 'string' ? v : d;
  }
  function roomSettingPut(ls, id, k, v, now) {
    if (!id) return;
    var s = roomSettings(ls, id),
      fresh = !s;
    s = s || { v: {} };
    if (v === null) delete s.v[k];
    else s.v[k] = String(v);
    s.at = now;
    try {
      ls.setItem(SET_KEY + id, JSON.stringify(s));
    } catch (e) {}
    if (fresh) pruneRoomSettings(ls);
  }
  // the rooms set longest ago go past SET_ROOMS_MAX (a deleted room's own go when this page hears of it)
  function pruneRoomSettings(ls) {
    var all = [];
    try {
      for (var i = 0; i < ls.length; i++) {
        var k = ls.key(i);
        if (k && k.indexOf(SET_KEY) === 0)
          all.push({ k: k, at: (roomSettings(ls, k.slice(SET_KEY.length)) || {}).at || 0 });
      }
      all
        .sort(function (a, b) {
          return b.at - a.at;
        })
        .slice(SET_ROOMS_MAX)
        .forEach(function (x) {
          ls.removeItem(x.k);
        });
    } catch (e) {}
  }
  // A room from before its settings were its own starts with what this browser had for every room;
  // one made since (created, s, after `since`, ms: when this browser first ran this) with the defaults.
  // -> whether anything was taken over
  function seedRoomSettings(ls, id, created, since, now) {
    if (!id || roomSettings(ls, id) || !(since > 0) || (created > 0 && created * 1000 >= since)) return false;
    var v = {},
      n = 0;
    try {
      for (var i = 0; i < ls.length; i++) {
        var k = ls.key(i);
        if (k && roomSetting(k)) {
          v[k] = String(ls.getItem(k));
          n++;
        }
      }
      ls.setItem(SET_KEY + id, JSON.stringify({ at: now, v: v }));
    } catch (e) {
      return false;
    }
    return n > 0;
  }
  // -- quality levels and the connection to the server (2026-12-11) --
  // One list, bits/s, for the stream (the room bar's Quality) and for party copies (Settings).
  // A level fits a connection that carries it with LINK_HEADROOM to spare (the stream's Auto keeps the
  // same). Copies' Auto takes the highest that fits, never past AUTO_COPY_MAX: what a 1080p copy needs
  // (VMAF 96-97 measured 2026-10-18), and more would fill the storage and the server's cache for nothing.
  var LEVELS = [40e6, 20e6, 10e6, 8e6, 6e6, 5e6, 4e6, 3e6, 2e6],
    LINK_HEADROOM = 0.7,
    AUTO_COPY_MAX = 5e6;
  // The connection, as this browser measured it: [{t, bps, src}] in localStorage (every room's), one
  // sample per source per LINK_EVERY_MS (the latest), LINK_KEEP at most, none older than LINK_DAYS.
  // Only what the connection held back counts: a download at a pace, or waiting for a conversion, says
  // nothing about it (local-copy.js picks its samples).
  var LINK_KEEP = 30,
    LINK_DAYS = 30,
    LINK_EVERY_MS = 5 * 60000,
    LINK_NOW_MS = 3 * 60000;
  // the highest level a connection of bps carries (none fits: the lowest), at most max; 0: bps unknown
  function levelFor(bps, max) {
    if (!(bps > 0)) return 0;
    for (var i = 0; i < LEVELS.length; i++)
      if (LEVELS[i] <= bps * LINK_HEADROOM && !(max > 0 && LEVELS[i] > max)) return LEVELS[i];
    return LEVELS[LEVELS.length - 1];
  }
  function linkAdd(list, s) {
    var out = (Array.isArray(list) ? list : []).filter(function (x) {
      return x && x.bps > 0 && x.t > s.t - LINK_DAYS * 86400000 && !(x.src === s.src && s.t - x.t < LINK_EVERY_MS);
    });
    if (s.bps > 0) out.push({ t: s.t, bps: Math.round(s.bps), src: String(s.src || '') });
    return out.slice(-LINK_KEEP);
  }
  // -> {usual (the median, bits/s; 0: nothing measured), now (the last LINK_NOW_MS's, 0: none), n,
  //     fits (the level usual carries), auto (copies' Auto: AUTO_COPY_MAX while nothing is measured)}
  function linkSummary(list, now) {
    var ok = (Array.isArray(list) ? list : []).filter(function (x) {
      return x && x.bps > 0 && x.t > now - LINK_DAYS * 86400000;
    });
    var bps = function (x) {
        return x.bps;
      },
      usual = Math.round(median(ok.map(bps)) || 0),
      cur = Math.round(
        median(
          ok
            .filter(function (x) {
              return x.t > now - LINK_NOW_MS;
            })
            .map(bps)
        ) || 0
      );
    return {
      usual: usual,
      now: cur,
      n: ok.length,
      fits: levelFor(usual),
      auto: levelFor(usual, AUTO_COPY_MAX) || AUTO_COPY_MAX
    };
  }
  // The connection a load's stream cap can be set from without a speed test first (room-player.js
  // measureBitrate), bits/s; 0: test. The last 3 minutes' if any; else, with LINK_TRUST_N samples in
  // the last LINK_FRESH_MS, their median or the usual, whichever is lower (the 30 days' usual alone
  // could be another network's: a cap too low transcodes, one too high stalls). A test taken while a
  // stream fills its bank would measure what the stream leaves over, so none is taken in the
  // background: a viewer measured only by tests takes one again once those are that old.
  var LINK_TRUST_N = 2,
    LINK_FRESH_MS = 3 * 86400000;
  function linkStandIn(list, now) {
    var sum = linkSummary(list, now);
    if (sum.now > 0) return sum.now;
    var recent = (Array.isArray(list) ? list : [])
      .filter(function (x) {
        return x && x.bps > 0 && x.t > now - LINK_FRESH_MS && x.t <= now;
      })
      .map(function (x) {
        return x.bps;
      });
    if (recent.length < LINK_TRUST_N) return 0;
    return Math.round(Math.min(median(recent), sum.usual || Infinity));
  }
  function fmtMbps(bps) {
    return bps >= 1e6 ? +(bps / 1e6).toFixed(1) + ' Mbps' : Math.round(bps / 1e3) + ' kbps';
  }
  // A slow night (2026-11-20: a viewer's pieces came at a quarter of real time, then the stream
  // stalled): SLOW_STALLS stalls the connection caused (stall-telemetry.js 'network-starved', not a
  // start or a seek) within SLOW_WINDOW_MS of one item -> a pop-up, once per item, pointing at a lower
  // level. stalls: their start times, ms.
  var SLOW_STALLS = 2,
    SLOW_WINDOW_MS = 3 * 60000;
  function slowDue(stalls, now) {
    return (
      stalls.filter(function (t) {
        return t > now - SLOW_WINDOW_MS;
      }).length >= SLOW_STALLS
    );
  }
  // o: {kind: 'stream' | 'copy', now (bits/s measured right now, 0: unknown), need (what it plays at, 0: unknown)}.
  // The numbers only when they show it (a measurement over the need is from before the slow spell)
  function slowText(o) {
    var known = o.now > 0 && o.need > 0 && o.now < o.need;
    var fits = known ? levelFor(o.now) : 0;
    return (
      'Slow connection to the server right now' +
      (known ? ' (about ' + fmtMbps(o.now) + '; this plays at ' + fmtMbps(o.need) + ')' : '') +
      '. ' +
      (o.kind === 'stream'
        ? 'A lower Quality on the room bar keeps it going' + (fits ? ': ' + fmtMbps(fits) + ' fits now.' : '.')
        : 'A lower Quality for copies (Settings → Downloads) helps from the next one' +
          (fits ? ': ' + fmtMbps(fits) + ' fits now.' : '.'))
    );
  }
  helpers.slowDue = slowDue;
  helpers.slowText = slowText;
  helpers.LEVELS = LEVELS;
  helpers.AUTO_COPY_MAX = AUTO_COPY_MAX;
  helpers.levelFor = levelFor;
  helpers.linkAdd = linkAdd;
  helpers.linkSummary = linkSummary;
  helpers.linkStandIn = linkStandIn;
  helpers.fmtMbps = fmtMbps;
  helpers.roomSetting = roomSetting;
  helpers.roomSettingGet = roomSettingGet;
  helpers.roomSettingPut = roomSettingPut;
  helpers.seedRoomSettings = seedRoomSettings;
  helpers.SET_ROOMS_MAX = SET_ROOMS_MAX;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = helpers;
  }
  if (typeof window === 'undefined') return; // node import stops here

  // ---- browser half ----
  // The page's parts share one namespace (window.__wpRoomApp): room.js is the core; room.html loads it,
  // then room-sync, room-shows, room-home and room-player.js in that order. State any part changes
  // lives on R; each part reads the core's helpers once (they're in place before it loads) and calls
  // the others' through R, at call time.
  var R = (window.__wpRoomApp = {});
  var BASE = window.__WATCHPARTY_BASE || '';
  var $ = function (id) {
    return document.getElementById(id);
  };
  R.JF = ''; // Jellyfin as this browser reaches it (config.json jellyfinPublicUrl)
  R.A = null; // {server, user, name, token}: this browser's Quick Connect sign-in
  R.roomId = null;
  var ws = null;
  R.me = '';
  var backoff = 1000;
  R.TL = null; // the last timeline frame
  R.advanceTo = null; // the item the room just moved on to (room-player.js: a listed show follows)
  R.SHOWS = []; // the room's shows (the shows frame; joined carries them)
  R.P = null; // the player for the current item
  var clock = { samples: [], offset: 0, rtt: null };
  R.suboffsets = {};
  R.subfiles = {}; // item -> {sub, key, fmt}: a subtitle the room plays synced to the sound (subsync.py)
  R.subsyncOn = false; // config.json subsync: this server can check subtitles against the sound
  R.sentReadyRev = -1;
  R.sentEndedRev = -1;
  R.waitOn = false;
  R.sentNextRev = -1; // tl-next arm, once per rev
  R.rewaitAt = 0; // when to look again at a player stalled across a reconnect (room-sync.js)
  R.playTimer = null;
  R.seeking = false;
  R.bitrate = null; // measured once per page (or the quality picker's choice)
  R.noteWaiting = null; // a load's chat line waiting for its title
  var showInfo = {}; // series id -> item
  R.roomMeta = {}; // the room's {name, by, created, access, allowed, dropPause, duck, emoteSets, gifFilter, subStyle, theme} (named: kept until deleted)
  R.joined = false; // the room has answered (joined) at least once
  R.present = []; // who's in the room (present frames), and this viewer's name among them
  R.who = []; // the same people as [{user, name, pic}] (whoOf)
  R.myName = '';

  // (a room's setting is that room's: roomSetting)
  function pref(k, d) {
    try {
      if (roomSetting(k)) return roomSettingGet(localStorage, R.roomId, k, d);
      var v = localStorage.getItem(k);
      return v === null ? d : v;
    } catch (e) {
      return d;
    }
  }
  function setPref(k, v) {
    try {
      if (roomSetting(k)) roomSettingPut(localStorage, R.roomId, k, v, Date.now());
      else if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch (e) {}
  }
  // the connection to the server (linkSummary): this browser's, every room's -- not a room setting
  var LINK_KEY = 'wp_link';
  function linkList() {
    try {
      var j = JSON.parse(localStorage.getItem(LINK_KEY) || '[]');
      return Array.isArray(j) ? j : [];
    } catch (e) {
      return [];
    }
  }
  // a measurement, bits/s; src: 'copy' (a download), 'pieces' (a movie in pieces), 'test' (the stream's)
  R.linkSample = function (bps, src) {
    if (!(bps > 0)) return;
    try {
      localStorage.setItem(LINK_KEY, JSON.stringify(linkAdd(linkList(), { t: Date.now(), bps: bps, src: src })));
    } catch (e) {}
  };
  R.link = function () {
    return linkSummary(linkList(), Date.now());
  };
  R.linkStandIn = function () {
    return linkStandIn(linkList(), Date.now());
  };
  function setPrefOf(id, k, v) {
    try {
      roomSettingPut(localStorage, id, k, v, Date.now());
    } catch (e) {}
  }
  // a room made by this browser just now: its settings start empty (nothing to take over, whatever the clocks say)
  function freshRoom(id) {
    try {
      roomSettingPut(localStorage, id, 'wp_lc_ahead', null, Date.now());
    } catch (e) {}
  }
  // when this browser first ran per-room settings (seedRoomSettings)
  if (!(+pref('wp_room_sets_at', 0) > 0)) setPref('wp_room_sets_at', String(Date.now()));
  function sNow() {
    return Date.now() + clock.offset;
  }
  // What the page has to say on the stage, as a small panel; action {label, href | fn} is its button.
  function msg(text, action) {
    var box = $('wp-msg');
    box.innerHTML = '';
    if (!text) return;
    var p = document.createElement('div');
    p.className = 'wp-msgbox';
    p.appendChild(document.createTextNode(text));
    if (action) {
      var a = document.createElement(action.href ? 'a' : 'button');
      a.className = 'wp-primary';
      a.textContent = action.label;
      if (action.href) a.href = action.href;
      else {
        a.type = 'button';
        a.addEventListener('click', action.fn);
      }
      p.appendChild(document.createElement('br'));
      p.appendChild(a);
    }
    box.appendChild(p);
  }
  R.appName = 'Watch Party'; // config.json instanceName (the chat panel's title too)
  // This player can't play the item: it stops counting for the room's start gate (tl-player off),
  // so the others aren't held, and offers Retry (which counts it again).
  R.failed = false;
  function playerFailed(text) {
    R.failed = true;
    send({ type: 'tl-player', on: false });
    msg(text + ' The others carry on without you.', {
      label: 'Retry',
      fn: function () {
        R.failed = false;
        msg('');
        send({ type: 'tl-player', on: true });
        if (R.TL && R.TL.item)
          R.loadItem(R.TL.item, { audio: R.TL.audio, sub: R.TL.sub, start: targetPos(R.TL, sNow()), trigger: 'retry' });
      }
    });
  }
  function status(text) {
    var el = $('wp-status');
    if (el.textContent !== (text || '')) el.textContent = text || ''; // (a wait's seconds: twice a second)
  }
  function err(code, text) {
    var e = new Error(text || code);
    e.code = code;
    return e;
  }

  // -- Jellyfin --
  function deviceId() {
    var d = pref('wp_room_device', '');
    if (!d) {
      d = 'wproom-' + newRoomId() + newRoomId();
      setPref('wp_room_device', d);
    }
    return d;
  }
  function deviceName() {
    var ua = navigator.userAgent;
    return (
      (/Edg\//.test(ua)
        ? 'Edge'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Firefox\//.test(ua)
            ? 'Firefox'
            : /Safari\//.test(ua)
              ? 'Safari'
              : 'Browser') + ' (watch party)'
    );
  }
  function authHeader() {
    return (
      'MediaBrowser Client="watchparty-room", Device="' +
      deviceName() +
      '", DeviceId="' +
      deviceId() +
      '", Version="1"' +
      (R.A && R.A.token ? ', Token="' + R.A.token + '"' : '')
    );
  }
  function abs(u) {
    return /^https?:/.test(u) ? u : R.JF + u;
  }
  function withKey(u) {
    return keyedUrl(u, R.JF, R.A.token);
  }
  // A fetch has no timeout of its own: one that went quiet (a connection dead on a link that roamed
  // or slept) would leave a load on "Loading…", and the room waiting for this viewer. Past
  // JF_TIMEOUT_MS it's stopped and fails as 'timeout'.
  var JF_TIMEOUT_MS = 30000;
  function jf(path, opt) {
    opt = opt || {};
    var h = { Authorization: authHeader() };
    if (opt.body) h['Content-Type'] = 'application/json';
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null,
      late = false;
    var t = setTimeout(function () {
      late = true;
      if (ctrl) ctrl.abort();
    }, JF_TIMEOUT_MS);
    return fetch(abs(path), {
      method: opt.method || 'GET',
      headers: h,
      body: opt.body ? JSON.stringify(opt.body) : undefined,
      keepalive: !!opt.keepalive,
      signal: ctrl ? ctrl.signal : undefined
    })
      .then(function (r) {
        if (r.status === 401) throw err('auth');
        if (!r.ok) {
          var he = err('http', path.split('?')[0] + ' ' + r.status);
          he.status = r.status;
          throw he;
        }
        return r.status === 204
          ? null
          : r.text().then(function (t) {
              return t ? JSON.parse(t) : null;
            });
      })
      .then(
        function (x) {
          clearTimeout(t);
          return x;
        },
        function (e) {
          clearTimeout(t);
          throw late ? err('timeout', path.split('?')[0] + ' took too long') : e;
        }
      );
  }

  // One item, as this user sees it (the full item: MediaSources, UserData). Callers asking for the same
  // item while a request for it is out share that request; nothing is kept after it answers (UserData,
  // a resume position, must be fresh on the next ask). Keyed by an id from the room: prototype-free.
  var itemsOut = Object.create(null);
  function item(id) {
    var k = (R.A && R.A.user) + '/' + id;
    if (itemsOut[k]) return itemsOut[k];
    var pr = (itemsOut[k] = jf('/Users/' + (R.A && R.A.user) + '/Items/' + id).then(
      function (it) {
        if (itemsOut[k] === pr) delete itemsOut[k];
        return it;
      },
      function (e) {
        if (itemsOut[k] === pr) delete itemsOut[k];
        throw e;
      }
    ));
    return pr;
  }
  R.item = item;

  // -- sign-in: Quick Connect, once per browser --
  function loadAuth() {
    try {
      R.A = JSON.parse(pref('wp_room_auth', 'null'));
    } catch (e) {
      R.A = null;
    }
    return R.A && R.A.token ? R.A : (R.A = null);
  }
  function signOut() {
    var done = function () {
      location.reload();
    };
    // Forgotten here first: an open /admin page renews its session with this sign-in, and must not
    // while the rest is under way (the calls below use the copy in memory). Then an administrator's
    // session at /admin, which was opened with it, ends with it (keepalive: the page is leaving).
    setPref('wp_room_auth', null);
    try {
      var adminAt = new URL((BASE || '') + '/admin', location.href);
      fetch(adminAt.pathname + '/session', {
        method: 'DELETE',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', 'X-Jellyfin-Token': (R.A && R.A.token) || '' },
        body: JSON.stringify({ path: adminAt.pathname })
      }).catch(function () {});
    } catch (e) {}
    jf('/Sessions/Logout', { method: 'POST' }).then(done, done); // the token dies in Jellyfin too
  }
  // /admin's sign-in page sends a browser here for Quick Connect (its "Use Quick Connect": admin.py)
  // and leaves a mark in the tab; signed in, the tab goes back there, where that sign-in opens the
  // page. The mark is a time and the page of /admin that was asked for, and is good for a while only.
  var ADMIN_QC_MS = 15 * 60 * 1000;
  function backToAdmin() {
    var m = null;
    try {
      m = JSON.parse(sessionStorage.getItem('wp_admin_qc') || 'null');
      sessionStorage.removeItem('wp_admin_qc');
    } catch (e) {}
    if (!m || !(Date.now() - m.t < ADMIN_QC_MS)) return false;
    location.replace(BASE + '/admin' + (/^#[a-z]+$/.test(m.at || '') ? m.at : ''));
    return true;
  }
  function signIn() {
    R.previewTheme(undefined);
    R.showTheme(null); // (no room's colors here)
    $('wp-signin').hidden = false;
    var note = $('wp-signin-note');
    note.textContent = '';
    jf('/QuickConnect/Enabled')
      .then(function (on) {
        if (on === false) throw err('qc-off');
        return jf('/QuickConnect/Initiate', { method: 'POST' });
      })
      .then(function (qc) {
        $('wp-code').textContent = qc.Code;
        note.innerHTML = '';
        var a = document.createElement('a');
        a.href = R.JF + '/web/#/quickconnect';
        a.target = '_blank';
        a.rel = 'noopener';
        a.className = 'wp-primary wp-signin-go';
        a.textContent = 'Open Quick Connect in Jellyfin';
        note.appendChild(a);
        note.appendChild(
          document.createTextNode(
            'This page carries on by itself once you enter the code. This browser gets its own sign-in (Jellyfin → Devices lists it).'
          )
        );
        var t0 = Date.now();
        (function poll() {
          jf('/QuickConnect/Connect?secret=' + encodeURIComponent(qc.Secret))
            .then(function (st) {
              if (!st || !st.Authenticated) {
                if (Date.now() - t0 > 9 * 60 * 1000) return signIn(); // codes expire: a fresh one
                return setTimeout(poll, 1500);
              }
              return jf('/Users/AuthenticateWithQuickConnect', { method: 'POST', body: { Secret: qc.Secret } }).then(
                function (r) {
                  R.A = {
                    server: r.ServerId,
                    user: r.User && r.User.Id,
                    name: r.User && r.User.Name,
                    token: r.AccessToken
                  };
                  setPref('wp_room_auth', JSON.stringify(R.A));
                  if (backToAdmin()) return;
                  $('wp-signin').hidden = true;
                  afterSignIn();
                }
              );
            })
            .catch(function (e) {
              // Jellyfin turned the secret down (unknown, expired): a fresh code. A blip on the network
              // (a timeout, a 5xx, offline) keeps the code the viewer may be typing in, and asks again.
              var rejected =
                  e && (e.code === 'auth' || (e.code === 'http' && [400, 401, 403, 404].indexOf(e.status) !== -1)),
                expired = Date.now() - t0 > 9 * 60 * 1000;
              setTimeout(rejected || expired ? signIn : poll, 3000);
            });
        })();
      })
      .catch(function (e) {
        note.textContent =
          e.code === 'qc-off'
            ? 'Quick Connect is off in this Jellyfin (Dashboard → General). Ask its admin to turn it on.'
            : "Can't reach Jellyfin at " + R.JF + '. Retrying…';
        if (e.code !== 'qc-off') setTimeout(signIn, 5000);
      });
  }

  // -- the watchparty socket --
  // true when the socket took the frame (a latch on what was said must not outlive a frame that wasn't)
  function send(o) {
    try {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify(o));
        return true;
      }
    } catch (e) {}
    return false;
  }
  // Someone else moved the room's subtitle offset: one pop-up once they stop dragging, not one per step.
  var offNoteT = Object.create(null);
  function offsetNote(m) {
    if (!m.user || m.user === R.me) return;
    var item = m.item,
      v = m.s;
    clearTimeout(offNoteT[m.user]);
    offNoteT[m.user] = setTimeout(function () {
      if (R.suboffsets[item] === v)
        R.notice(
          (m.nick || m.user) + ' set the subtitle offset to ' + (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v) + ' s',
          'subtitles'
        );
    }, 1500);
  }
  // Someone else changed `what`: one pop-up once they're done trying things
  var changeNoteT = Object.create(null);
  function changeNote(user, what, icon) {
    if (!user || user === R.me) return;
    clearTimeout(changeNoteT[what]);
    changeNoteT[what] = setTimeout(function () {
      R.notice(user + ' changed ' + what, icon);
    }, 1500);
  }
  // The room's colors, from its meta; kept in this browser's settings for the room too, as they are drawn, so
  // that a reload starts in them (room.html's first script)
  function roomTheme() {
    var theme = R.roomMeta.theme || null,
      kept = keptColors(theme);
    R.showTheme(theme);
    if (pref('wp_room_theme', null) !== kept) setPref('wp_room_theme', kept);
  }
  // One socket per room tab (review S6): the overlay's chat, call and stickers ride this one, through
  // a WebSocket-shaped channel (__wpHost.socket()). It opens once the room has joined; the overlay's
  // own hello isn't sent -- the room's joined answers it -- and it hears every frame after that. It
  // closes when the room's socket does, and the overlay reconnects the way it always has.
  var joinedRaw = null,
    chans = [];
  function openChannel() {
    var ch = {
      readyState: 0,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: function (data) {
        if (ch.readyState !== 1) return;
        if (/^\{"type":\s*"hello"/.test(data)) {
          // the room's hello stands for it
          setTimeout(function () {
            if (ch.readyState === 1 && ch.onmessage) ch.onmessage({ data: joinedRaw });
          }, 0);
          return;
        }
        try {
          if (ws && ws.readyState === 1) ws.send(data);
        } catch (e) {}
      },
      close: function () {
        dropChannel(ch);
      }
    };
    chans.push(ch);
    if (joinedRaw)
      setTimeout(function () {
        openChan(ch);
      }, 0);
    return ch;
  }
  function openChan(ch) {
    if (ch.readyState !== 0) return;
    ch.readyState = 1;
    if (ch.onopen) ch.onopen({});
  }
  function dropChannel(ch) {
    var was = ch.readyState;
    ch.readyState = 3;
    chans = chans.filter(function (x) {
      return x !== ch;
    });
    if (was !== 3 && ch.onclose) ch.onclose({});
  }
  // this user's party-copies choice for this room (Streaming only), from the server: undefined until
  // joined (local-copy.js starts nothing until then)
  function copyPref(on) {
    R.streamOnly = on;
    var lc = window.__wpLocalCopy;
    if (lc && lc.prefChanged) lc.prefChanged();
  }
  function clockPing() {
    send({ type: 'clock', c: Date.now() });
  }
  function onClock(m) {
    if (!m.c) return; // (the liveness question's answer: not a sample)
    clock.samples.push({ c: m.c, s: m.s, r: Date.now() });
    if (clock.samples.length > 8) clock.samples.shift();
    var best = clockOffset(clock.samples);
    if (best) {
      clock.offset = best.offset;
      clock.rtt = best.rtt;
    }
  }
  function connect() {
    var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + BASE + '/ws';
    ws = new WebSocket(url);
    live.asked = 0;
    live.heard = false;
    live.connecting = 0;
    var mine = (sock = { openAt: 0, heardAt: 0 });
    if (lost) lost.tries++;
    ws.onopen = function () {
      backoff = 1000;
      mine.openAt = Date.now();
      send({
        type: 'hello',
        groupId: 'room:' + R.roomId,
        user: R.A.name || 'guest',
        token: R.A.token,
        player: !R.failed,
        back: lost ? backNote(lost, Date.now()) : undefined,
        play: playNote(R.P, Date.now() + (clock.offset || 0))
      });
    };
    ws.onmessage = function (e) {
      live.heard = true;
      mine.heardAt = Date.now();
      var m;
      try {
        m = JSON.parse(e.data);
      } catch (x) {
        return;
      }
      if (m.type === 'joined') {
        joinedRaw = e.data;
        lost = null;
      } else
        chans.forEach(function (ch) {
          if (ch.readyState === 1 && ch.onmessage) ch.onmessage({ data: e.data });
        });
      if (m.type === 'joined') {
        chans.forEach(openChan);
        R.me = m.you;
        R.suboffsets = m.suboffsets || {};
        R.subfiles = m.subfiles || {};
        R.present = m.present || [];
        R.who = whoOf(m.who, R.present);
        R.myName = m.nick || m.you; // (present lists display names)
        R.roomMeta = m.meta || {};
        R.gifSearch = !!m.gifSearch; // (the server has it: its filter is among the room's settings)
        var took = false; // (the settings first: copies and the player read them from here on)
        try {
          took = seedRoomSettings(localStorage, R.roomId, R.roomMeta.created, +pref('wp_room_sets_at', 0), Date.now());
        } catch (x) {}
        if (took || !R.joined) showSettings();
        roomTheme(); // (after the seeding: a room with a setting of its own takes nothing over)
        copyPref(m.streamOnly === true);
        R.renderRoomName();
        R.renderGifs(m.gifs || []);
        R.renderMyGifs(m.myGifs || []);
        R.renderSubStyle();
        if (typeof m.now === 'number') clock.offset = m.now - Date.now(); // rough until the pings answer
        clock.samples = [];
        for (var i = 0; i < 5; i++) setTimeout(clockPing, i * 200);
        R.rejoined();
        R.onShows(m.shows); // before the timeline: an ended one moves a show on
        R.joined = true; // (the info view waits for the timeline: no lobby flashes up first)
        R.onTimeline(m.timeline, true);
        var want = new URLSearchParams(location.search).get('item');
        if (want && /^[0-9a-f]{32}$/.test(want) && (!m.timeline || !m.timeline.item)) R.startItem(want, true);
      } else if (m.type === 'timeline') R.onTimeline(m);
      else if (m.type === 'tl-waiting') R.onWaiting(m);
      else if (m.type === 'shows') R.onShows(m.shows);
      else if (m.type === 'copy-pref') copyPref(m.streamOnly === true);
      else if (m.type === 'copy-states') {
        R.HOLDERS = m.users || [];
        R.holdersAt = Date.now();
        R.heardStates();
        R.renderShows();
      } else if (m.type === 'present') {
        R.present = m.users || [];
        R.who = whoOf(m.who, R.present);
        R.renderInfo();
      } else if (m.type === 'room-meta') {
        var oldName = R.roomMeta.name || '',
          oldStyle = JSON.stringify(subStyle(R.roomMeta)),
          oldTheme = JSON.stringify(R.roomMeta.theme);
        R.roomMeta = m.meta || {};
        roomTheme();
        if (JSON.stringify(R.roomMeta.theme) !== oldTheme) changeNote(m.user, "the room's colors", 'palette');
        R.renderRoomName();
        R.renderGifs();
        if (JSON.stringify(subStyle(R.roomMeta)) !== oldStyle) {
          R.renderSubStyle();
          changeNote(m.user, 'how the subtitles look', 'subtitles');
        }
        var who = m.user === R.me ? 'You' : m.user;
        if ((R.roomMeta.name || '') !== oldName)
          R.notice(
            R.roomMeta.name
              ? who + ' named the room "' + R.roomMeta.name + '"'
              : who + " took the room's name off (it goes once empty for a while)",
            'edit'
          );
      } else if (m.type === 'room-deleted') {
        ws.onclose = null;
        setPref(SET_KEY + R.roomId, null);
        location.href = BASE + '/?deleted=' + encodeURIComponent(m.user || '');
      } else if (m.type === 'gif-search') {
        R.gifSearch = !!m.id;
        R.renderRoomSet();
      } else if (m.type === 'gifs') R.renderGifs(m.gifs);
      else if (m.type === 'my-gifs') R.renderMyGifs(m.gifs);
      else if (m.type === 'clock') onClock(m);
      else if (m.type === 'suboffset') {
        R.suboffsets[m.item] = m.s;
        R.applyOffset();
        offsetNote(m);
      } else if (m.type === 'subfile') {
        // the room plays a subtitle from its synced copy, or Jellyfin's again
        if (m.key) R.subfiles[m.item] = { sub: m.sub, key: m.key, fmt: m.fmt };
        else delete R.subfiles[m.item];
        R.notice(
          (m.user === R.me ? 'You' : m.nick || m.user) +
            (m.key ? ' synced the subtitles to the sound' : ' put the subtitles back as they were'),
          'subtitles'
        );
        if (R.P && R.P.item === m.item && R.P.subNow != null) R.setSub(R.P.subNow);
      } else if (m.type === 'error' && m.reason === 'room-deleted') {
        // deleted moments ago: refused (review R5)
        ws.onclose = null;
        location.href = BASE + '/?deleted=';
      } else if (m.type === 'error' && m.reason === 'not-invited') {
        ws.onclose = null;
        ws.close();
        R.stopItem();
        R.dropFrame();
        msg('“' + (m.name || 'This room') + '” is invite-only' + (m.by ? ': ask ' + m.by + ' to add you.' : '.'), {
          label: 'All rooms',
          href: BASE + '/'
        });
        R.offline = false; // (closed on purpose: nothing reconnects)
        status('');
      } else if (m.type === 'error' && m.reason === 'rooms-full')
        R.notice("This server keeps as many rooms as it can: the name wasn't saved. Delete a room first.");
      else if (m.type === 'error' && m.reason === 'auth') {
        R.stopItem();
        R.dropFrame();
        setPref('wp_room_auth', null);
        R.A = null;
        ws.close();
        signIn();
      }
    };
    ws.onclose = function (ev) {
      socketGone(ev, false);
    };
  }
  // sock: the current socket's times; lost: how the first socket since the last joined went (lostNote)
  var sock = { openAt: 0, heardAt: 0 },
    lost = null;
  function socketGone(ev, gaveUp) {
    if (!lost) lost = lostNote(sock, ev, gaveUp, Date.now(), navigator.onLine, document.hidden);
    ws = null;
    joinedRaw = null;
    chans.slice().forEach(dropChannel);
    R.offline = !!R.A; // (until the next joined: room-sync.js statusText)
    status(R.A ? 'Reconnecting…' : '');
    setTimeout(
      function () {
        if (R.A && !ws) connect();
      },
      (backoff = Math.min(backoff * 2, 15000))
    );
  }
  // every LIVE_MS (liveCheck). A socket given up is let go without waiting for its close: over a dead
  // connection that handshake never ends. One that can't even open for LIVE_CONNECT_CHECKS goes too.
  var live = { asked: 0, heard: false, connecting: 0 };
  function liveTick() {
    if (!ws || !R.A) return;
    var dead = false;
    if (ws.readyState === 0) dead = ++live.connecting >= LIVE_CONNECT_CHECKS;
    else if (ws.readyState === 1) {
      var heard = live.heard,
        act;
      live.heard = false;
      act = liveCheck(live, heard);
      if (act === 'ask' && !send({ type: 'clock', c: 0 })) live.asked = 0;
      dead = act === 'dead';
    }
    if (!dead) return;
    var old = ws;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try {
      old.close();
    } catch (e) {}
    backoff = 250; // (the first try at once; then the usual waits)
    socketGone(null, true);
  }
  // The network came back: don't sit out the backoff. A socket that isn't open is given up on; its
  // onclose reconnects, at the shortest wait.
  function reconnectNow() {
    if (!R.A || (ws && ws.readyState === 1)) return;
    backoff = 500;
    if (ws) {
      try {
        ws.close();
      } catch (e) {}
    } else connect();
  }

  // the room's settings in their controls (at start, and once the room has answered: its own may have
  // just been taken over, and a room opened without an id has one only then). The download settings
  // are in Settings (room-home.js), drawn from the prefs each time it opens.
  function showSettings() {
    R.qualityMenu();
  }
  // The room bar's Quality (the stream's, this room's): the connection as measured first (a line that
  // can't be picked), Auto with what it measured, and the level the connection usually carries marked.
  // Built again only when what it says changes (a rebuild under an open menu would close it).
  var qualityLook = '';
  R.qualityMenu = function () {
    var q = $('wp-quality');
    if (!q) return;
    var lk = R.link(),
      set = pref('wp_room_bitrate', '0'),
      auto = !(+set > 0) && R.bitrate > 0 && R.bitrate < 1e9 ? 'Auto (≈' + fmtMbps(R.bitrate) + ')' : 'Auto';
    var opts = [['', lk.usual ? 'Your connection: usually ' + fmtMbps(lk.usual) : 'Your connection: not measured yet']]
      .concat([['0', auto]])
      .concat(
        LEVELS.map(function (b) {
          return [String(b), fmtMbps(b) + (b === lk.fits ? ' (recommended)' : '')];
        })
      );
    var look = JSON.stringify(opts) + set;
    if (look !== qualityLook) {
      qualityLook = look;
      q.textContent = '';
      opts.forEach(function (o, i) {
        var op = new Option(o[1], o[0]);
        if (!i) op.disabled = true;
        q.appendChild(op);
      });
    }
    q.value = String(+set > 0 ? +set : 0);
    q.parentNode.title =
      'The most the stream may use, in this browser (Auto: what the connection carries)' +
      (lk.usual ? '. Your connection to the server usually carries ' + fmtMbps(lk.usual) + '.' : '');
  };
  function wireUi() {
    $('wp-pp').addEventListener('click', R.togglePlay);
    window.addEventListener('focus', function () {
      R.focusAt = Date.now(); // (room-sync.js cameBy)
    });
    $('wp-start').addEventListener('click', function () {
      R.seekRoom(0);
    });
    $('wp-back10').addEventListener('click', function () {
      R.seekRoom(R.curPos() - 10);
    });
    $('wp-fwd10').addEventListener('click', function () {
      R.seekRoom(R.curPos() + 10);
    });
    $('wp-next').addEventListener('click', R.playNext);
    $('wp-keepwatching').addEventListener('click', R.togglePlay);
    $('wp-skip').addEventListener('click', R.pressSkip);
    $('wp-upnext-go').addEventListener('click', R.playNext);
    $('wp-upnext-cancel').addEventListener('click', R.cancelNext);
    $('wp-fs').addEventListener('click', R.toggleFullscreen);
    $('wp-off').hidden = true;
    // with nothing on there are no sound or subtitle tracks to pick: a line says so (Quality, a setting
    // of this browser's, stays)
    // (a picker with nothing in it is left out by itself: a movie with no sound track keeps its subtitles)
    function avEmpty() {
      var noAudio = !R.P || !$('wp-audio').options.length,
        noSub = !R.P || !$('wp-sub').options.length;
      $('wp-avnone').hidden = !(noAudio && noSub);
      $('wp-audio').parentNode.hidden = noAudio;
      $('wp-sub').parentNode.hidden = noSub;
    }
    R.avEmpty = avEmpty;
    $('wp-avbtn').addEventListener('click', function (e) {
      e.stopPropagation();
      $('wp-avpop').hidden = !$('wp-avpop').hidden;
      avEmpty();
      wake();
    });
    // A click elsewhere closes the popover, and the Shows panel. On the way DOWN (capture), before the
    // clicked thing's own handler runs: one that opens the panel from outside it (the download chip
    // in the bar, + Movie in the search results) then opens it after this, instead of being undone.
    document.addEventListener(
      'click',
      function (e) {
        if (!$('wp-avpop').hidden && !$('wp-avwrap').contains(e.target)) $('wp-avpop').hidden = true;
        if (!$('wp-shows').hidden && !$('wp-upwrap').contains(e.target)) R.toggleShows(false);
      },
      true
    );
    // fullscreen is the whole page: the bars lie over the picture and go after IDLE_MS without the mouse
    var IDLE_MS = 3000,
      idleT = null;
    function wake() {
      document.body.classList.remove('wp-idle');
      clearTimeout(idleT);
      if (!document.body.classList.contains('wp-fs')) return;
      idleT = setTimeout(function () {
        var busy =
          !$('wp-avpop').hidden ||
          !$('wp-shows').hidden ||
          !$('wp-results').hidden ||
          /INPUT|SELECT|TEXTAREA/.test((document.activeElement && document.activeElement.tagName) || '');
        if (busy) wake();
        else document.body.classList.add('wp-idle');
      }, IDLE_MS);
    }
    ['mousemove', 'mousedown', 'keydown', 'touchstart'].forEach(function (k) {
      document.addEventListener(k, wake, true);
    });
    document.addEventListener('fullscreenchange', function () {
      var fs = !!document.fullscreenElement;
      document.body.classList.toggle('wp-fs', fs);
      $('wp-top').classList.toggle('wp-dark', fs); // (over the picture then: dark on a light page too)
      $('wp-bar').classList.toggle('wp-dark', fs);
      $('wp-fs').firstChild.textContent = fs ? 'fullscreen_exit' : 'fullscreen';
      wake();
    });
    var seek = $('wp-seek');
    seek.addEventListener('input', function () {
      R.dragging = true;
      if (R.P && R.P.duration)
        $('wp-time').textContent = fmtTime((R.P.duration * seek.value) / 1000) + ' / ' + fmtTime(R.P.duration);
    });
    seek.addEventListener('change', function () {
      R.dragging = false;
      if (R.P && R.P.duration) R.seekRoom((R.P.duration * seek.value) / 1000);
    });
    $('wp-audio').addEventListener('change', function () {
      if (!R.P) return;
      setPref('wp_room_audio_' + R.P.show, roomSoundSave(R.P.ms, +this.value)); // (by language: episodes number tracks differently)
      var lc = window.__wpLocalCopy;
      if (lc && lc.soundPick) lc.soundPick(R.P.show, R.P.ms, +this.value); // (the show's next copies carry it)
      R.loadItem(R.P.item, {
        audio: +this.value,
        sub: R.P.subPick,
        start: R.curPos(),
        h264: R.P.h264,
        trigger: 'track'
      });
    });
    $('wp-vol').addEventListener('input', function () {
      R.setVolume(this.value / 100);
    });
    var volWheel = 0; // the wheel over the volume: 5% a step (Shift: 1%), like the arrow keys
    $('wp-vol').addEventListener(
      'wheel',
      function (e) {
        e.preventDefault();
        var w = wheelSteps(volWheel, e.deltaY || e.deltaX, e.deltaMode);
        volWheel = w.acc;
        if (w.steps) R.setVolume(Math.round(+this.value + w.steps * (e.shiftKey ? 1 : 5)) / 100);
      },
      { passive: false }
    );
    $('wp-syncbtn').addEventListener('click', function () {
      R.applySync();
    });
    R.applyVolume();
    // a subtitle picked (the Subtitles list, or the bar's CC button)
    R.pickSub = function (index) {
      if (!R.P) return;
      R.P.subPick = index;
      setPref('wp_room_sub_' + R.P.show, roomSubSave(R.P.ms, index)); // the next episode of the show starts with it
      R.setSub(index);
    };
    $('wp-sub').addEventListener('change', function () {
      R.pickSub(+this.value);
    });
    $('wp-cc').addEventListener('click', function () {
      R.toggleCc();
    });
    $('wp-mute').addEventListener('click', function () {
      R.toggleMute();
    });
    $('wp-syncchip-go').addEventListener('click', function () {
      R.applySync();
    });
    $('wp-syncchip-x').addEventListener('click', function () {
      R.hideSyncChip();
    });
    Array.prototype.forEach.call($('wp-off').querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () {
        if (!R.P) return;
        send({
          type: 'suboffset',
          item: R.P.item,
          s: Math.round((R.subOffset() + +b.getAttribute('data-d')) * 100) / 100
        });
      });
    });
    R.wireSubStyle();
    var q = $('wp-quality');
    R.qualityMenu();
    q.addEventListener('focus', R.qualityMenu); // (what's measured may have changed since)
    q.addEventListener('change', function () {
      setPref('wp_room_bitrate', q.value === '0' ? null : q.value);
      R.bitrate = null;
      if (R.P)
        R.loadItem(R.P.item, {
          audio: R.P.audioPick,
          sub: R.P.subPick,
          start: R.curPos(),
          h264: R.P.h264,
          burn: R.P.burn,
          trigger: 'track'
        });
    });
    $('wp-copy').addEventListener('click', function () {
      var link = location.origin + BASE + '/room/' + R.roomId,
        b = this;
      (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(
        function () {
          b.firstChild.textContent = 'check';
          b.classList.add('wp-done');
          b.title = 'Copied';
          setTimeout(function () {
            b.firstChild.textContent = 'link';
            b.classList.remove('wp-done');
            b.title = "Copy this room's link";
          }, 1500);
        },
        function () {
          window.prompt('Room link:', link);
        }
      );
    });
    $('wp-showsbtn').addEventListener('click', function () {
      R.toggleShows();
    });
    $('wp-editbtn').addEventListener('click', R.openEdit);
    // ← Room while an item is on: the room's home first (room-info.js goHome), the picture in a small window;
    // from there, or with nothing on, ← Home page: the homepage (a middle or modified click opens that as usual)
    $('wp-homelink').href = BASE + '/';
    $('wp-homelink').addEventListener('click', function (e) {
      if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      if (R.goHome()) e.preventDefault();
    });
    $('wp-mini').addEventListener('click', function () {
      R.leaveHome();
    });
    $('wp-copies').addEventListener('click', function () {
      R.toggleShows(false); // (the dialog takes over: the panel would lie over it)
      if (window.__wpLocalCopy) window.__wpLocalCopy.open();
    });
    // this browser's download settings: Settings, at its Downloads
    $('wp-dlsetbtn').addEventListener('click', function () {
      R.toggleShows(false);
      R.openSettings('downloads');
    });
    setInterval(R.sendCopyState, 15000); // how much of what's on this browser holds (the room's Shows panel)
    // Download now turns Streaming only off (local-copy.js downloadNow): with it on, a first click says so
    // on the button, and a second within DLNOW_CONFIRM_MS goes ahead
    var DLNOW_CONFIRM_MS = 4000;
    R.dlConfirmUntil = 0;
    $('wp-dlnow').addEventListener('click', function () {
      var lc = window.__wpLocalCopy,
        ns = lc && lc.nowState ? lc.nowState() : null;
      if (ns && ns.why === 'streamonly' && Date.now() >= R.dlConfirmUntil) {
        R.dlConfirmUntil = Date.now() + DLNOW_CONFIRM_MS;
        setTimeout(R.renderShows, DLNOW_CONFIRM_MS + 100);
        R.renderShows();
        return;
      }
      R.dlConfirmUntil = 0;
      if (lc && lc.downloadNow) lc.downloadNow().then(R.renderShows, R.renderShows);
      R.renderShows();
    });
    setInterval(function () {
      if (!$('wp-shows').hidden) R.renderShows();
    }, 2000); // the badges move
    showSettings();
    var dl = $('wp-dl');
    dl.addEventListener('click', function () {
      R.toggleShows(true);
    });
    setInterval(function () {
      // this browser's download under way, in the bar
      var lc = window.__wpLocalCopy,
        j = lc && lc.job ? lc.job() : null,
        t = dlText(j);
      dl.hidden = !t;
      if (dl.textContent !== t) dl.textContent = t;
      if (j)
        dl.title =
          (j.name || 'A party copy') +
          (j.share
            ? ' — downloading alongside the stream (' +
              (j.mode === 'tail' ? 'it holds the rest of the episode' : 'paced') +
              ')'
            : ' — downloading') +
          ': ' +
          j.text;
    }, 1000);
    var search = $('wp-search'),
      results = $('wp-results'),
      timer = null,
      q = 0; // (bumped per request, pick, or clear: a slower older answer never paints over a newer one)
    search.addEventListener('input', function () {
      clearTimeout(timer);
      var term = search.value.trim();
      if (term.length < 2) {
        q++;
        results.hidden = true;
        return;
      }
      timer = setTimeout(function () {
        var my = ++q;
        jf(
          '/Items?userId=' +
            R.A.user +
            '&searchTerm=' +
            encodeURIComponent(term) +
            '&IncludeItemTypes=Series,Movie,Episode&Recursive=true&Limit=12' +
            '&Fields=ProductionYear'
        )
          .then(function (r) {
            if (my !== q || search.value.trim() !== term) return;
            results.innerHTML = '';
            (r.Items || []).forEach(function (it) {
              var row = document.createElement('div'),
                b = document.createElement('button');
              row.className = 'wp-res';
              b.type = 'button';
              b.textContent =
                it.Type === 'Episode'
                  ? it.SeriesName + ' — S' + (it.ParentIndexNumber || 0) + 'E' + (it.IndexNumber || 0) + ' ' + it.Name
                  : it.Name + (it.Type === 'Series' ? ' (show)' : '');
              var small = document.createElement('small');
              small.textContent = it.ProductionYear ? '  ' + it.ProductionYear : '';
              b.appendChild(small);
              b.title = it.Type === 'Series' ? 'Play its Next Up episode for the room' : 'Play it for the room';
              b.addEventListener('click', function () {
                q++;
                results.hidden = true;
                search.value = '';
                R.startItem(it.Id, it.Type === 'Series');
              });
              row.appendChild(b);
              // a movie goes on the room's list too: everyone downloads its start ahead, in pieces (or all of it)
              if (it.Type === 'Movie') {
                var addm = document.createElement('button');
                addm.type = 'button';
                addm.className = 'wp-add';
                addm.textContent = '+ Movie';
                addm.title =
                  "Add to the room's list: every browser downloads the start of it ahead, as much as its storage allows";
                addm.addEventListener('click', function () {
                  q++;
                  results.hidden = true;
                  search.value = '';
                  R.addMovie(it.Id);
                });
                row.appendChild(addm);
              }
              // a show (or an episode: the show, starting there) goes on the room's list
              if (it.Type === 'Series' || (it.Type === 'Episode' && it.SeriesId)) {
                var add = document.createElement('button');
                add.type = 'button';
                add.className = 'wp-add';
                add.textContent = '+ Show';
                add.title =
                  it.Type === 'Series'
                    ? "Add to the room's shows (from your Next Up); everyone downloads the next episodes"
                    : "Add this show to the room's shows, starting at this episode";
                add.addEventListener('click', function () {
                  q++;
                  results.hidden = true;
                  search.value = '';
                  R.addShow(it.Type === 'Series' ? it.Id : it.SeriesId, it.Type === 'Series' ? null : it.Id);
                });
                row.appendChild(add);
              }
              results.appendChild(row);
            });
            results.hidden = !(r.Items || []).length;
          })
          .catch(function () {});
      }, 250);
    });
    document.addEventListener('keydown', function (e) {
      if (!$('wp-edit').hidden) return; // (Edit room is up: its keys are its own)
      if (document.body.classList.contains('wp-nav-open')) return; // (the menu or Settings: room-home.js's)
      if (e.key === 'Escape' && !e.isComposing && (!$('wp-shows').hidden || !$('wp-avpop').hidden)) {
        // Escape closes an open panel first, from a field inside it too, and focus that was in the
        // panel goes back to the button that opens it (not lost to the page)
        var at = document.activeElement,
          back = $('wp-shows').contains(at) ? $('wp-showsbtn') : $('wp-avpop').contains(at) ? $('wp-avbtn') : null;
        R.toggleShows(false);
        $('wp-avpop').hidden = true;
        if (back) back.focus();
        return;
      }
      if (/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || '')) return;
      if (e.key === ' ' || e.key === 'k') {
        e.preventDefault();
        R.togglePlay('key');
      } else if (e.key === 'ArrowLeft' || e.key === 'j') R.seekRoom(R.curPos() - 10);
      else if (e.key === 'ArrowRight' || e.key === 'l') R.seekRoom(R.curPos() + 10);
      else if (e.key === 'f') R.toggleFullscreen();
      else if (e.key === 'Escape' && !document.fullscreenElement) R.leaveHome();
      else if (e.key === 'm' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) R.toggleMute();
      else if ((e.key === 's' || e.key === 'c') && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 's') R.skipKey();
        else R.cancelNext();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        var by = e.shiftKey ? 1 : 5; // Shift: the fine step
        R.setVolume(Math.round(+$('wp-vol').value + (e.key === 'ArrowUp' ? by : -by)) / 100);
      }
    });
    // the page goes: Jellyfin hears Stopped, the transcode ends
    window.addEventListener('pagehide', function () {
      if (R.P && R.P.reported) R.report('Stopped');
    });
  }

  // What only this page knows, for stall-telemetry.js: a 'wp-tel' event on window (its onTel says what
  // each op means). Kept until that script is in: it loads beside the socket, and an item can start
  // loading first; t is when it happened.
  var telKept = [];
  function telFire(d) {
    try {
      window.dispatchEvent(new CustomEvent('wp-tel', { detail: d }));
    } catch (e) {}
  }
  function tel(op, trigger) {
    var d = { op: op, trigger: trigger, t: performance.now() };
    if (telKept) telKept.push(d);
    else telFire(d);
  }
  function telReady() {
    var kept = telKept;
    telKept = null;
    (kept || []).forEach(telFire);
  }

  var loaded = {};
  function loadScriptOnce(file) {
    if (!loaded[file])
      loaded[file] = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = BASE + '/' + file;
        s.onload = resolve;
        s.onerror = function () {
          delete loaded[file];
          reject(err('load', file));
        };
        document.head.appendChild(s);
      });
    return loaded[file];
  }

  // signed in: the room in the URL (or a new one for ?item=, the homepage's suggestions), else the homepage
  function afterSignIn() {
    if (R.roomId || new URLSearchParams(location.search).get('item')) start();
    else R.startHome();
  }
  var started = false;
  function start() {
    if (started) {
      if (!ws) connect();
      return;
    } // signed in again: the page is up, only the socket went
    started = true;
    if (!R.roomId) {
      R.roomId = newRoomId();
      freshRoom(R.roomId);
      history.replaceState(null, '', BASE + '/room/' + R.roomId + location.search);
    }
    R.startRoomNav(); // the menu (☰) and Settings, as the homepage has them
    window.__wpRoom = {
      _debug: {
        tl: function () {
          return R.TL;
        },
        shows: function () {
          return R.SHOWS;
        },
        player: function () {
          return R.P
            ? {
                item: R.P.item,
                kind: R.P.kind,
                method: R.P.method,
                h264: R.P.h264,
                meta: R.P.meta,
                sub: R.P.subNow,
                ass: !!R.P.octo,
                pgs: !!R.P.pgs,
                cues: R.P.cues ? R.P.cues.length : null,
                t: R.P.v && R.P.v.currentTime,
                rs: R.P.v && R.P.v.readyState,
                end: R.itemEnd(),
                roll: R.P.roll ? R.P.roll.info() : null
              }
            : null;
        },
        sent: function () {
          return {
            ready: R.sentReadyRev,
            ended: R.sentEndedRev,
            next: R.sentNextRev,
            waitOn: R.waitOn,
            failed: R.failed
          };
        },
        fail: function (why) {
          playerFailed(why || 'Test failure.');
        }
      }
    };
    // The page, for the overlay and local-copy.js (window.__wpHost; chat-overlay.js says what each
    // part is), set before either loads.
    var lastPipe = null;
    var apiClient = {
      // the few Jellyfin calls local-copy.js makes (the shape of Jellyfin's ApiClient)
      accessToken: function () {
        return R.A && R.A.token;
      },
      getUrl: function (path) {
        return R.JF + '/' + String(path).replace(/^\//, '');
      },
      getCurrentUserId: function () {
        return R.A && R.A.user;
      },
      deviceId: deviceId,
      getItem: function (uid, id) {
        return uid === (R.A && R.A.user) ? item(id) : jf('/Users/' + uid + '/Items/' + id);
      },
      get _currentUser() {
        return { Name: R.A && R.A.name };
      } // (at call time: signed in after this is made)
    };
    window.__wpHost = {
      // the server's /config.json (the one boot read: room.html asks for it first thing), a promise
      config: function () {
        return configP;
      },
      group: function () {
        return 'room:' + R.roomId;
      },
      user: function () {
        return R.A && R.A.name;
      },
      token: function () {
        return R.A && R.A.token;
      },
      pause: function () {
        if (hostPauses(R.TL)) send({ type: 'tl-cmd', op: 'pause' });
      },
      apiClient: function () {
        return apiClient;
      },
      nowItem: function () {
        return R.P && R.P.info
          ? {
              Id: R.P.item,
              Name: R.P.info.Name,
              SeriesName: R.P.info.SeriesName,
              ParentIndexNumber: R.P.info.ParentIndexNumber,
              IndexNumber: R.P.info.IndexNumber
            }
          : null;
      },
      // stall-telemetry.js: a movie in pieces ({kind, hereS: seconds on disk past the playhead, end:
      // the item's}); null for anything its src tells (a whole copy, a stream)
      source: function (v) {
        if (!v || !R.P || R.P.v !== v || !R.P.roll) return null;
        var end = R.itemEnd();
        return { kind: 'pieces', hereS: piecesHere(R.P.roll.info(), v.currentTime, end), end: end };
      },
      // the stream's pipe (median of the clean samples of the last 120 s; the last such value while
      // none come in) and its content rate, bps, for local-copy.js's downloads alongside it
      stream: function () {
        return stream;
      },
      // a setting this browser keeps for this room alone (local-copy.js's pref asks for each key)
      roomSetting: roomSetting,
      pref: pref,
      setPref: setPref,
      // Streaming only, this user's choice for this room (the server keeps it per user per room)
      streamOnly: function () {
        return R.streamOnly;
      },
      setStreamOnly: function (on) {
        copyPref(!!on);
        send({ type: 'copy-pref', streamOnly: !!on });
      },
      // Settings (room-home.js): where the overlay puts its own parts (Chat, Call, Devices), opening it
      // at a part ('chat', 'call', 'devices', 'downloads', 'room', 'you'), and telling it that its parts
      // changed (the jump bar follows). The page fires 'wp-settings' on window ({open}) as it opens and
      // closes.
      settingsSlot: function () {
        return R.settingsSlot();
      },
      openSettings: function (part) {
        R.openSettings(part);
      },
      settingsChanged: function () {
        R.settingsChanged();
      },
      // the form that adds a GIF, to the viewer's own (`mine`) or to the room, drawn into `box` (room-gifs.js;
      // the chat's picker shows it); done(gif) once it's saved, done(null) when it's given up
      gifForm: function (box, mine, done) {
        R.gifForm(box, mine, done);
      },
      // where the call's cameras go while the room info view is up (its right half), else null; the
      // page fires 'wp-callslot' on window when that changes (overlay-call.js stages the call there)
      callSlot: function () {
        return R.infoSlot();
      },
      // the info view is up ('wp-infoview' on window when that changes): no movie, so the overlay's dock
      // stays; and where stickers land while there's no <video> (the stage)
      infoUp: function () {
        return R.infoShown();
      },
      picture: function () {
        return R.infoShown() ? $('wp-stage') : null;
      },
      // the call lowers the movie while someone talks (call.js, reading these at call time): is that
      // on in this room, and this far down now, 0..1 (how much that is stays here)
      duckOn: function () {
        return R.duckSetting(R.roomMeta).on;
      },
      duck: function (depth) {
        R.duckTo(depth);
      },
      socket: openChannel, // the overlay's socket: a channel on the room's own
      // the connection to the server, as this browser measured it (linkSummary), and a new measurement
      link: function () {
        return R.link();
      },
      linkSample: function (bps, src) {
        R.linkSample(bps, src);
      },
      levels: function () {
        return LEVELS.slice();
      }
    };
    var stream = {
      pipeBps: function () {
        var a = R.P && R.P.abr;
        var m = a ? median(cleanBps(a.tp, Date.now() / 1000 - 120)) : null;
        if (m) lastPipe = m;
        return lastPipe;
      },
      contentBps: function () {
        var fr = R.P && R.P.abr ? R.P.abr.frags.slice(-10) : [],
          by = 0,
          du = 0;
        for (var i = 0; i < fr.length; i++) {
          by += fr[i].bytes;
          du += fr[i].dur;
        }
        return du > 0 ? (by * 8) / du : null;
      }
    };
    R.stream = stream;
    loadScriptOnce('stall-telemetry.js').then(telReady, telReady); // (nothing is kept if it can't load)
    connect();
    window.addEventListener('online', reconnectNow);
    // back to the tab: a socket a sleeping tab lost comes back now, not at its backoff (no-op while open)
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && !(ws && ws.readyState === 0)) reconnectNow(); // (one still connecting: let it)
    });
    loadScriptOnce('chat-overlay.js').catch(function () {}); // chat, call and stickers, in room mode
    // party copies (local-copy.js, room mode): the room's shows download ahead
    loadScriptOnce('local-copy.js').then(
      function () {
        if (window.__wpLocalCopy && window.__wpLocalCopy.onChange)
          window.__wpLocalCopy.onChange(function () {
            R.renderShows();
            R.copyCheck();
          });
        R.feedCopies();
        R.settingsChanged(); // (Settings, if it's up, has downloads now)
      },
      function () {}
    );
    setInterval(R.tick, 250);
    setInterval(function () {
      if (ws && ws.readyState === 1) clockPing();
    }, 30000);
    setInterval(liveTick, LIVE_MS);
    setInterval(slowTick, 2000);
  }
  // the slow-night pop-up (slowDue): stalls counted from the player's health (stall-telemetry.js)
  var slow = { item: null, seen: 0, stalls: [], told: {} };
  function slowTick() {
    var h = window.__wpPlayHealth,
      p = R.P,
      host = window.__wpHost;
    if (!h || !p || !window.__wpNotice) return;
    if (slow.item !== p.item) slow = { item: p.item, seen: h.stalledAt || 0, stalls: [], told: slow.told };
    if (h.stalledAt && h.stalledAt !== slow.seen) {
      slow.seen = h.stalledAt;
      if (h.stallKind === 'network-starved') slow.stalls.push(h.stalledAt);
    }
    var now = Date.now();
    if (slow.told[p.item] || !slowDue(slow.stalls, now)) return;
    slow.told[p.item] = true;
    var o = { kind: p.copy ? 'copy' : 'stream', now: 0, need: 0 };
    try {
      if (p.copy) {
        var lc = window.__wpLocalCopy,
          st = lc && lc.rollStatus ? lc.rollStatus(p.item) : null,
          secs = p.info && p.info.RunTimeTicks ? p.info.RunTimeTicks / 1e7 : 0;
        o.now = R.link().now;
        o.need = st && secs ? ((st.need || st.size || 0) * 8) / secs : 0;
      } else {
        var sm = host && host.stream ? host.stream() : null;
        o.now = (sm && sm.pipeBps()) || 0;
        o.need = (sm && sm.contentBps()) || (R.bitrate < 1e9 ? R.bitrate : 0) || 0;
      }
    } catch (e) {}
    window.__wpNotice.show(slowText(o), 'slow', 'network_check');
  }
  // /config.json: asked for in room.html's <head> (window.__wpConfigP) while the scripts load, once for
  // the page: boot and the overlay and local-copy.js (window.__wpHost.config) share it
  var configP = null;
  function boot() {
    R.roomId = roomIdFrom(location.pathname);
    wireUi();
    configP =
      window.__wpConfigP ||
      fetch(BASE + '/config.json', { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error(r.status);
        return r.json();
      });
    configP
      .then(function (cfg) {
        R.JF = String(cfg.jellyfinPublicUrl || '').replace(/\/+$/, '');
        R.subsyncOn = !!cfg.subsync;
        if (cfg.instanceName) {
          R.appName = cfg.instanceName;
          $('wp-home-title').textContent = R.appName;
          document.title = R.appName;
        }
        if (!R.JF) {
          msg("Party rooms aren't set up on this server yet: its admin sets the Jellyfin address in /admin.");
          return;
        }
        if (!loadAuth()) {
          signIn();
          return;
        }
        try {
          sessionStorage.removeItem('wp_admin_qc'); // (signed in already: nothing will take /admin's mark)
        } catch (e) {}
        var saved = R.A;
        if (saved.user && saved.name) {
          // Who this is, kept from the sign-in: the page comes up now, and Jellyfin is asked alongside (a
          // renamed account, a sign-in it has since dropped). A dropped one is forgotten and the page loaded
          // again, which closes the socket and anything playing, and shows the sign-in.
          afterSignIn();
          jf('/Users/Me').then(
            function (u) {
              if (R.A !== saved) return; // (signed in again meanwhile: the room's socket said auth)
              saved.name = u.Name;
              saved.user = u.Id;
            },
            function (e) {
              if (e.code !== 'auth' || R.A !== saved) return;
              setPref('wp_room_auth', null);
              R.A = null;
              location.reload();
            }
          );
          return;
        }
        jf('/Users/Me')
          .then(function (u) {
            R.A.name = u.Name;
            R.A.user = u.Id;
            afterSignIn();
          })
          .catch(function (e) {
            if (e.code === 'auth') {
              setPref('wp_room_auth', null);
              R.A = null;
              signIn();
            } else msg("Can't reach Jellyfin at " + R.JF + '. Reload to try again.');
          });
      })
      .catch(function () {
        msg("Can't reach the watch party server. Reload to try again.");
      });
  }

  // what the parts use of the core
  R.copyFeed = copyFeed;
  R.movieLine = movieLine;
  R.copyGate = copyGate;
  R.piecesSound = piecesSound;
  R.playRow = playRow;
  R.leftShow = leftShow;
  R.healNext = healNext;
  R.epWhere = epWhere;
  R.$ = $;
  R.BASE = BASE;
  R.abs = abs;
  R.authHeader = authHeader;
  R.bufferAhead = bufferAhead;
  R.cardLine = cardLine;
  R.heroLines = heroLines;
  R.clamp = clamp;
  R.copyBadge = copyBadge;
  R.cuesAt = cuesAt;
  R.deviceId = deviceId;
  R.audioPos = audioPos;
  R.clipCurve = clipCurve;
  R.duckGain = duckGain;
  R.directSoundOk = directSoundOk;
  R.streamSoundOk = streamSoundOk;
  R.directSound = directSound;
  R.roomSoundPick = roomSoundPick;
  R.roomSubPick = roomSubPick;
  R.ownSub = ownSub;
  R.syncView = syncView;
  R.toRoomOffset = toRoomOffset;
  R.downloadPlan = downloadPlan;
  R.driftAction = driftAction;
  R.epLabel = epLabel;
  R.err = err;
  R.fmtTime = fmtTime;
  R.endsAt = endsAt;
  R.itemTitle = itemTitle;
  R.jf = jf;
  R.loadScriptOnce = loadScriptOnce;
  R.msg = msg;
  R.parseVtt = parseVtt;
  R.playerFailed = playerFailed;
  R.pref = pref;
  R.probeCan = probeCan;
  R.reachable = reachable;
  R.readyEnough = readyEnough;
  R.stallOver = stallOver;
  R.needAhead = needAhead;
  R.bankWant = bankWant;
  R.BANK_FOR_MS = BANK_FOR_MS;
  R.READY_AHEAD_S = READY_AHEAD_S;
  R.STALL_OVER_S = STALL_OVER_S;
  R.slotTakes = slotTakes;
  R.SLOT_WAIT_MS = SLOT_WAIT_MS;
  R.titleLinger = titleLinger;
  R.aheadDue = aheadDue;
  R.aheadFits = aheadFits;
  R.roomProfile = roomProfile;
  R.sNow = sNow;
  R.send = send;
  R.setPref = setPref;
  R.setPrefOf = setPrefOf;
  R.freshRoom = freshRoom;
  R.showInfo = showInfo;
  R.mergeShows = mergeShows;
  R.signOut = signOut;
  R.status = status;
  R.statusLine = statusLine;
  R.fillRate = fillRate;
  R.RATE_WINDOW_MS = RATE_WINDOW_MS;
  R.playerState = playerState;
  R.stateDue = stateDue;
  R.stateOf = stateOf;
  R.troubleLine = troubleLine;
  R.usualLoad = usualLoad;
  R.subtitleKind = subtitleKind;
  R.targetPos = targetPos;
  R.timelineNote = timelineNote;
  R.withKey = withKey;
  R.tel = tel;
  R.parseSegments = parseSegments;
  R.skipAction = skipAction;
  R.upNextArm = upNextArm;
  R.upNextStart = upNextStart;
  R.upNextView = upNextView;
  R.dropHeld = dropHeld;
  R.dropPauseOn = dropPauseOn;
  R.duckSetting = duckSetting;
  R.SUB_FONTS = SUB_FONTS;
  R.GIF_FILTERS = GIF_FILTERS;
  R.gifFilter = gifFilter;
  R.subStyle = subStyle;
  R.subStyleVars = subStyleVars;
  R.ACCENTS = ACCENTS;
  R.themeColors = themeColors;
  R.themeVars = themeVars;
  R.themeWith = themeWith;
  R.leastUsedAccent = leastUsedAccent;
  R.keptColors = keptColors;
  R.parseEmoteSets = parseEmoteSets;
  R.colorSwatches = colorSwatches;
  R.validColor = validColor;
  R.displayName = displayName;
  R.colorForUser = colorForUser;
  R.cleanNick = cleanNick;
  R.picPath = picPath;
  R.whoOf = whoOf;
  R.cropSquare = cropSquare;
  R.infoArt = infoArt;
  R.imageUrl = imageUrl;
  R.infoMeta = infoMeta;
  R.episodePlace = episodePlace;
  R.hereLine = hereLine;
  R.callLine = callLine;
  R.startAhead = startAhead;
  R.resumeDue = resumeDue;
  R.seekStuck = seekStuck;
  R.visibleMs = visibleMs;
  R.lateLoad = lateLoad;
  R.farSeek = farSeek;
  R.atHole = atHole;
  R.HOLE_STUCK_MS = HOLE_STUCK_MS;
  R.trueTimeLoader = trueTimeLoader;
  R.readyStuck = readyStuck;
  R.hlsRecovery = hlsRecovery;
  R.LOAD_TIMEOUT_MS = LOAD_TIMEOUT_MS;
  // the page starts once every part is in
  var PARTS = ['sync', 'shows', 'home', 'gifs', 'colors', 'player', 'info'],
    have = {};
  R.ready = function (part) {
    have[part] = true;
    if (
      !PARTS.every(function (p) {
        return have[p];
      })
    )
      return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  };
})();
