/* Party room: following the room's timeline (what the room says, what the viewer does).
 * A part of room.js (its header says what the page does): room.html loads it after room.js, whose
 * window.__wpRoomApp (R) it shares. ES5 only. */
(function () {
  'use strict';
  var R = window.__wpRoomApp;
  var $ = R.$, bufferAhead = R.bufferAhead, driftAction = R.driftAction, dropHeld = R.dropHeld, err = R.err, itemTitle = R.itemTitle, jf = R.jf,
    msg = R.msg, reachable = R.reachable, readyEnough = R.readyEnough, sNow = R.sNow, send = R.send,
    status = R.status, statusLine = R.statusLine, targetPos = R.targetPos, timelineNote = R.timelineNote;

  // -- what the room says --
  var noteKey = null;              // the last chat line's key
  // (a pop-up, chat-overlay.js's notice: what happened in the room isn't a chat line)
  function notice(text) { try { if (text && window.__wpNotice) window.__wpNotice.show(text); } catch (e) {} }
  function narrate(tl, quiet) {
    var title = R.P && tl && R.P.item === tl.item && R.P.info ? itemTitle(R.P.info) : '';
    var n = timelineNote(tl, R.me, title);
    if (n.key === noteKey) return;
    noteKey = n.key;
    R.noteWaiting = null;
    if (quiet) return;                                  // what the room was doing when we came in
    if (n.needsTitle && !n.text) { R.noteWaiting = tl; return; }
    notice(n.text);
  }
  function onTimeline(tl, quiet) {
    R.TL = tl;
    if (tl) delete R.TL.type;
    narrate(tl, quiet);
    renderStatus();
    R.renderInfo();                                     // (before loadItem: a title card stands for "Loading…")
    R.feedCopies();                                     // (what's queued downloads ahead, listed or not)
    if (tl && tl.why === 'ended' && R.P && R.P.info && R.P.info.SeriesId) R.advanceShow(R.P.info.SeriesId, R.P.item, 1);
    if (!tl || !tl.item) { R.stopItem(); msg(''); return; }        // nothing on: the stage shows the lobby (room-info.js)
    if (!R.P || R.P.item !== tl.item) {
      if (R.failed) { R.failed = false; msg(''); send({ type: 'tl-player', on: true }); }
      R.advanceTo = quiet ? null : tl.item;
      R.loadItem(tl.item, { audio: tl.audio, sub: tl.sub, start: targetPos(tl, sNow()), trigger: quiet ? 'join' : 'item' });
      return;
    }
    apply();
  }
  function renderStatus() { status(R.TL && R.TL.item ? statusLine(R.TL, R.me) : ''); renderDrop(); R.renderBar(); }      // (nothing on: the stage says so; room.css hides it under the info view)
  // who dropped, and Keep watching: gone as soon as the room moves on (a page that gave up can't steer)
  function renderDrop() {
    var on = dropHeld(R.TL) && !R.failed, box = $('wp-drop');
    box.hidden = !on;
    if (on) $('wp-drop-who').textContent = (R.TL.byNick || R.TL.by || 'Someone') + ' dropped';
  }
  function seekTo(t) {
    if (!R.P || !R.P.v) return;
    R.seeking = true;
    try { R.P.v.currentTime = Math.max(0, t); } catch (e) {}
  }
  // A tab nobody has clicked in may not play sound: then the next click anywhere starts this
  // player only (never a room command: ▶ would pause everyone).
  function playSafe() {
    if (!R.P || !R.P.v || !R.P.v.paused) return;
    var r = R.P.v.play();
    if (r && r.catch) r.catch(function (e) {
      if (!e || e.name !== 'NotAllowedError' || !R.P) return;
      R.P.needGesture = true;
      msg('Click anywhere to join with sound.');
      document.addEventListener('click', function unlock(ev) {
        if (!R.P) return;
        R.P.needGesture = false; msg('');
        if (ev) ev.stopPropagation();
        apply();
      }, { once: true, capture: true });
    });
  }
  function apply() {
    var v = R.P && R.P.v;
    if (!v || !R.P.meta || !R.TL) return;
    clearTimeout(R.playTimer);
    var now = sNow();
    if (R.TL.phase === 'playing') {
      if (now < R.TL.at) {
        if (Math.abs(v.currentTime - R.TL.pos) > 0.3) seekTo(R.TL.pos);
        v.pause();
        R.playTimer = setTimeout(function () { playSafe(); }, R.TL.at - now);
      } else {
        var d = v.currentTime - targetPos(R.TL, now);
        if (driftAction(d, R.P.kind).seek) seekTo(targetPos(R.TL, now) + (R.P.kind === 'file' ? 0.05 : 0.3));
        playSafe();
      }
    } else {
      v.pause();
      v.playbackRate = 1;
      if (R.TL.phase === 'paused') R.tel('held');
      var at = reachable(R.TL.pos, itemEnd());
      if (Math.abs(v.currentTime - at) > 0.3) seekTo(at);
      checkReady();
    }
    if (R.P.reported) R.report('Progress');
    R.renderBar();
  }
  // tl-ready once per rev, when this player can play from the start position
  function checkReady() {
    var v = R.P && R.P.v;
    if (!v || !R.P.meta || !R.TL || (R.TL.phase !== 'loading' && R.TL.phase !== 'starting') || R.sentReadyRev === R.TL.rev) return;
    var end = itemEnd(), at = reachable(R.TL.pos, end);
    if (R.seeking || v.readyState < 3 || Math.abs(v.currentTime - at) > 0.5) return;
    if (!readyEnough(bufferAhead(v.buffered, v.currentTime), R.P.kind === 'file', end ? end - at : 0)) return;
    R.sentReadyRev = R.TL.rev;
    send({ type: 'tl-ready', rev: R.TL.rev });
    R.tel('ready');
  }
  function itemEnd() {
    // a movie in pieces still converting: its player knows only as far as the server has converted
    if (R.P && R.P.roll && !R.P.roll.done() && R.P.duration) return R.P.duration;
    var d = R.P && R.P.v ? R.P.v.duration : NaN;
    return isFinite(d) && d > 0 ? Math.min(d, R.P.duration || d) : (R.P && R.P.duration) || 0;
  }
  function nearEnd() { var e = itemEnd(); return !!(R.P && R.P.v && e && R.P.v.currentTime >= e - 1); }
  // (latched only if the socket took it: the tick and the player's 'ended' say it again)
  function sendEnded() {
    if (!R.TL || (R.TL.phase !== 'playing' && R.TL.phase !== 'waiting') || R.sentEndedRev === R.TL.rev) return;
    if (send({ type: 'tl-ended', rev: R.TL.rev })) R.sentEndedRev = R.TL.rev;
  }
  // a stall that lasts: the room waits for us (no cap; spec §10 Q4)
  function sayStalled(v) {
    if (!R.P || R.P.v !== v || !R.TL || R.TL.phase !== 'playing' || sNow() < R.TL.at || v.readyState >= 3 || R.waitOn) return;
    if (nearEnd()) { sendEnded(); return; }             // stuck at the very end: that's the end, not buffering
    R.waitOn = send({ type: 'tl-wait', rev: R.TL.rev, on: true });
  }
  // A new socket (joined): the server forgot what the old one said, so all of it may be said again. The
  // 'waiting' event that started a stall won't fire twice: a player stalled across the reconnect (the
  // frame lost, or the old socket's waiter gone with it) is looked at again a moment on.
  function rejoined() {
    R.sentReadyRev = -1; R.sentEndedRev = -1; R.waitOn = false;
    R.rewaitAt = R.P && R.P.v ? Date.now() + 1000 : 0;
  }
  // every 250 ms: the drift loop, the ready check, a stall that cleared
  function tick() {
    R.duckLease();
    var v = R.P && R.P.v;
    if (!v || !R.P.meta || !R.TL) return;
    checkReady();
    if (R.rewaitAt && Date.now() >= R.rewaitAt) { R.rewaitAt = 0; sayStalled(v); }
    if (R.waitOn && v.readyState >= 3 && (R.P.kind === 'file' || bufferAhead(v.buffered, v.currentTime) >= 1)) {
      R.waitOn = false;
      send({ type: 'tl-wait', rev: R.TL.rev, on: false });
    }
    if (R.TL.phase === 'playing' && nearEnd() && targetPos(R.TL, sNow()) >= itemEnd() + 2) sendEnded();
    if (R.TL.phase === 'playing' && sNow() >= R.TL.at && !v.paused && !R.seeking && v.readyState >= 3 && !nearEnd()) {
      var target = targetPos(R.TL, sNow()), act = driftAction(v.currentTime - target, R.P.kind);
      if (act.seek) seekTo(target + (R.P.kind === 'file' ? 0.05 : 0.3));
      else if (v.playbackRate !== act.rate) v.playbackRate = act.rate;
    }
    R.renderBar();
  }

  // -- what the viewer does --
  function togglePlay() {
    if (!R.TL || !R.TL.item || (R.P && R.P.needGesture)) return;
    if (dropHeld(R.TL)) { send({ type: 'tl-cmd', op: 'play' }); return; }     // Keep watching
    if (R.TL.phase === 'playing' || R.TL.phase === 'starting' || R.TL.phase === 'waiting') { send({ type: 'tl-cmd', op: 'pause' }); return; }
    var end = itemEnd();
    // finished (seeks stop a second short of the end, so only the end itself is this close): from the top
    if (R.TL.why === 'ended' || (end && R.TL.pos >= end - 0.5)) send({ type: 'tl-cmd', op: 'seek', pos: 0, rev: R.TL.rev });
    send({ type: 'tl-cmd', op: 'play' });
  }
  // never past the last second: a start there could never get everyone ready
  function seekRoom(pos) {
    if (!R.TL || !R.TL.item) return;
    var end = itemEnd();
    send({ type: 'tl-cmd', op: 'seek', pos: Math.max(0, end ? Math.min(pos, end - 1) : pos), rev: R.TL.rev });
  }
  function curPos() { return R.TL ? targetPos(R.TL, sNow()) : 0; }
  // Start an item for the room: paused at Jellyfin's resume position the first time (a room link
  // with ?item=), from the start when picked from the search; episodes queue the rest of the season.
  // A series or a season (Watch together on its page) stands for an episode: the series' Next Up
  // (else its first episode), the season's first unwatched (else its first).
  function playableItem(it) {
    if (it.Type === 'Series') {
      return jf('/Shows/NextUp?userId=' + R.A.user + '&seriesId=' + it.Id + '&limit=1').then(function (r) {
        return (r.Items || [])[0] || jf('/Shows/' + it.Id + '/Episodes?userId=' + R.A.user + '&limit=1').then(function (e) { return (e.Items || [])[0]; });
      }).then(function (ep) { if (!ep) throw err('empty', 'this series has no episodes'); return jf('/Users/' + R.A.user + '/Items/' + ep.Id); });
    }
    if (it.Type === 'Season') {
      return jf('/Shows/' + it.SeriesId + '/Episodes?userId=' + R.A.user + '&seasonId=' + it.Id + '&fields=').then(function (r) {
        var eps = r.Items || [], ep = eps.filter(function (e) { return !(e.UserData && e.UserData.Played); })[0] || eps[0];
        if (!ep) throw err('empty', 'this season has no episodes');
        return jf('/Users/' + R.A.user + '/Items/' + ep.Id);
      });
    }
    return Promise.resolve(it);
  }
  function startItem(id0, resume) {
    var id = id0;
    jf('/Users/' + R.A.user + '/Items/' + id0).then(playableItem).then(function (it) {
      id = it.Id;
      var pos = resume && it.UserData ? (it.UserData.PlaybackPositionTicks || 0) / 1e7 : 0;
      var q = it.Type === 'Episode' && it.SeriesId
        ? jf('/Shows/' + it.SeriesId + '/Episodes?userId=' + R.A.user + '&startItemId=' + id + '&limit=30&fields=').then(function (r) {
          return (r.Items || []).map(function (e) { return e.Id; }).filter(function (x) { return x !== id; });
        }, function () { return []; })
        : Promise.resolve([]);
      return q.then(function (queue) {
        // a failed player picking something is its Retry: it steers again, and what it picked loads
        if (R.failed) { R.failed = false; msg(''); send({ type: 'tl-player', on: true }); R.stopItem(); }
        send({ type: 'tl-load', item: id, pos: Math.round(pos * 1000) / 1000, queue: queue, play: false });
      });
    }).catch(function (e) { msg('Couldn\'t open that item (' + (e.message || e) + ').'); });
  }

  R.apply = apply; R.checkReady = checkReady; R.curPos = curPos; R.itemEnd = itemEnd; R.notice = notice;
    R.nearEnd = nearEnd; R.onTimeline = onTimeline; R.seekRoom = seekRoom; R.sendEnded = sendEnded;
    R.rejoined = rejoined; R.sayStalled = sayStalled; R.startItem = startItem; R.tick = tick; R.togglePlay = togglePlay;
  R.ready('sync');
})();
