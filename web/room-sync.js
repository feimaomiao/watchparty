/* Party room: following the room's timeline (what the room says, what the viewer does).
 * A part of room.js (its header says what the page does): room.html loads it after room.js, whose
 * window.__wpRoomApp (R) it shares. ES5 only. */
(function () {
  'use strict';
  const R = window.__wpRoomApp;
  const $ = R.$,
    driftAction = R.driftAction,
    dropHeld = R.dropHeld,
    err = R.err,
    itemTitle = R.itemTitle,
    jf = R.jf,
    msg = R.msg,
    reachable = R.reachable,
    readyEnough = R.readyEnough,
    sNow = R.sNow,
    send = R.send,
    status = R.status,
    statusLine = R.statusLine,
    targetPos = R.targetPos,
    timelineNote = R.timelineNote;
  const parseSegments = R.parseSegments,
    skipAction = R.skipAction,
    upNextArm = R.upNextArm,
    upNextStart = R.upNextStart,
    upNextView = R.upNextView;
  const resumeDue = R.resumeDue,
    seekStuck = R.seekStuck,
    stallOver = R.stallOver,
    startAhead = R.startAhead;
  const fillRate = R.fillRate,
    needAhead = R.needAhead,
    playerState = R.playerState,
    stateDue = R.stateDue,
    stateOf = R.stateOf,
    troubleLine = R.troubleLine;

  // -- what the room says --
  let noteKey = null; // the last chat line's key
  // (a pop-up, chat-overlay.js's notice: what happened in the room isn't a chat line)
  function notice(text, icon) {
    try {
      if (text && window.__wpNotice) window.__wpNotice.show(text, null, icon);
    } catch (e) {}
  }
  function narrate(tl, quiet) {
    const title = R.P && tl && R.P.item === tl.item && R.P.info ? itemTitle(R.P.info) : '';
    const n = timelineNote(tl, R.me, title);
    if (n.key === noteKey) return;
    noteKey = n.key;
    R.noteWaiting = null;
    if (quiet) return; // what the room was doing when we came in
    if (n.needsTitle && !n.text) {
      R.noteWaiting = tl;
      return;
    }
    notice(n.text, n.icon);
  }
  function onTimeline(tl, quiet) {
    const prev = R.TL;
    R.TL = tl;
    if (tl) delete R.TL.type;
    narrate(tl, quiet);
    renderStatus();
    R.renderInfo(); // (before loadItem: a title card stands for "Loading…")
    R.feedCopies(); // (what's queued downloads ahead, listed or not)
    renderSkip();
    if (tl && tl.why === 'ended' && R.P && R.P.info && R.P.info.SeriesId) R.advanceShow(R.P.info.SeriesId, R.P.item, 1);
    noteLeft(prev, tl, quiet);
    if (!tl || !tl.item) {
      R.stopItem();
      R.dropAhead();
      R.dropFrame();
      msg('');
      return;
    } // nothing on: the stage shows the lobby (room-info.js)
    askSegments(tl.item);
    R.askItem(tl.queue && tl.queue[0]); // the up-next panel's title
    if (!R.P || R.P.item !== tl.item) {
      if (R.P && tl.why === 'next' && !quiet && !R.failed) R.P.done = true; // the room moved on: for Jellyfin it's watched (report)
      if (R.failed) {
        R.failed = false;
        msg('');
        send({ type: 'tl-player', on: true });
      }
      R.advanceTo = quiet ? null : tl.item;
      R.loadItem(tl.item, {
        audio: tl.audio,
        sub: tl.sub,
        start: targetPos(tl, sNow()),
        trigger: quiet ? 'join' : 'item'
      });
      return;
    }
    apply();
  }
  // The room left the episode on screen for another item, or for nothing: where it left it, so the
  // show moves on past an episode watched to the line (R.leftShow). Settled once the next item is
  // known (room-player.js: same show or not), or now, with nothing on.
  function noteLeft(prev, tl, quiet) {
    if (quiet || !prev || !prev.item || (tl && tl.item === prev.item)) return;
    const info = R.P && R.P.item === prev.item ? R.P.info : null;
    if (!info || info.Type !== 'Episode' || !info.SeriesId) return;
    R.leftItem = {
      item: prev.item,
      series: info.SeriesId,
      pos: targetPos(prev, sNow()),
      dur: R.P.duration || (info.RunTimeTicks || 0) / 1e7
    };
    if (!tl || !tl.item) R.settleLeft(null);
  }
  R.settleLeft = function (now) {
    const l = R.leftItem;
    R.leftItem = null;
    if (l && R.leftShow(l, now, R.showOf(l.series))) R.advanceShow(l.series, l.item, 1);
  };
  // who a start waits for changed, with no new timeline (a tl-ready that didn't open it, a join, a leave)
  function onWaiting(m) {
    if (!R.TL || m.rev !== R.TL.rev) return;
    R.TL.waitingFor = m.waitingFor || [];
    renderStatus();
    R.renderInfo();
  }
  // -- how this player is doing, told to the room; how the others' are, said in the status line --
  const health = { sent: null, now: { state: 'ok', eta: null }, seen: [], p: null, rev: -1, revAt: 0 };
  let others = Object.create(null); // user -> {state, at: since when}
  let linesAt = 0; // when the lines that count seconds were last drawn
  // a Jellyfin stream's pieces: {s: what one takes to come in, by the speed it has had lately, dur: how much
  // it plays, at: when the last one came}; null: not known
  function pieceOf(p) {
    const f = p.abr && p.abr.frags[p.abr.frags.length - 1],
      pipe = p.abr && R.stream ? R.stream.pipeBps() : null,
      bps = p.abr && R.stream ? R.stream.contentBps() : null;
    return f && f.dur > 0 && pipe > 0 && bps > 0 ? { s: (f.dur * bps) / pipe, dur: f.dur, at: f.at } : null;
  }
  function healthNow() {
    const p = R.P,
      v = p && p.v,
      tl = R.TL,
      now = Date.now(),
      end = itemEnd();
    if (health.p !== p) {
      health.p = p;
      health.seen = [];
    }
    const ahead = v && p.meta ? startAhead(v.buffered, v.currentTime, v.readyState >= 3) : 0,
      seen = health.seen,
      last = seen[seen.length - 1];
    if (v && p.meta) {
      // (dry, the place may be past what's here: the room's, a moment on. Nothing came in for that)
      const to = ahead > 0 || !last ? v.currentTime + ahead : last.end;
      if (last && to < last.end - 1) seen.length = 0; // (a jump back, out of it: another stretch of the stream)
      seen.push({ t: now, end: to });
      while (seen.length && now - seen[0].t > R.RATE_WINDOW_MS) seen.shift();
    }
    const gate = tl.phase === 'loading' || tl.phase === 'starting',
      stream = !!p && p.kind !== 'file' && !p.roll;
    return playerState({
      failed: R.failed,
      click: !!(p && p.needGesture),
      ready: gate ? R.sentReadyRev === tl.rev : !!(v && p.meta && p.hadPicture),
      loaded: !!(p && p.hadPicture),
      usualMs: p && R.usualLoadMs ? R.usualLoadMs(p) : 0,
      tookMs: p ? now - p.t0 : 0,
      ahead: ahead,
      need: needAhead(wantAhead(R.READY_AHEAD_S), end && v ? Math.max(0.01, end - v.currentTime) : 0),
      stalled: !!R.waitOn,
      rate: stream ? fillRate(seen) : null,
      piece: p && stream ? pieceOf(p) : null,
      now: now,
      stream: stream && !!v && !v.paused && tl.phase === 'playing',
      left: end && v ? end - v.currentTime : 0,
      was: health.now.state
    });
  }
  // every tick: said when it changes, or when its estimate turns out well off (R.sendCopyState carries it)
  function healthTick() {
    const on = !!(R.TL && R.TL.item && R.P && R.P.item === R.TL.item);
    health.now = on ? healthNow() : { state: 'ok', eta: null };
    if (on && stateDue(health.sent, health.now, Date.now())) R.sendCopyState();
    if (Date.now() - linesAt >= 500) renderLine();
  }
  // for the copy-state frame, which goes out every 15 s too
  function sayHealth(sent) {
    if (sent) health.sent = { state: health.now.state, eta: health.now.eta, at: Date.now() };
    return health.now;
  }
  function heardStates() {
    const now = Date.now(),
      next = Object.create(null);
    (R.HOLDERS || []).forEach(function (u) {
      const s = stateOf(R.HOLDERS, u.user, now, now),
        was = others[u.user];
      if (s) next[u.user] = { state: s.state, at: was && was.state === s.state ? was.at : now };
    });
    others = next;
    renderLine();
  }
  function statusText() {
    const tl = R.TL;
    if (R.offline) return 'Reconnecting…'; // (what the others do isn't known now)
    if (!tl || !tl.item) return '';
    const now = Date.now(),
      states = Object.create(null),
      since = Object.create(null);
    if (health.rev !== tl.item + tl.phase) {
      health.rev = tl.item + tl.phase;
      health.revAt = now;
    }
    for (const u in others) {
      states[u] = stateOf(R.HOLDERS, u, R.holdersAt, now);
      since[u] = now - others[u].at;
    }
    states[R.me] = health.now; // (its own: no round trip)
    return (
      statusLine(tl, R.me, { states: states, sinceMs: now - health.revAt }) ||
      (tl.phase === 'playing' ? troubleLine(states, R.me, since) : '')
    );
  }
  function renderLine() {
    linesAt = Date.now();
    status(statusText());
    if (R.infoState) R.infoState();
  }
  function renderStatus() {
    renderLine();
    renderDrop();
    R.renderBar();
  } // (nothing on: the stage says so; room.css hides it under the info view)
  // who dropped, and Keep watching: gone as soon as the room moves on (a page that gave up can't steer)
  function renderDrop() {
    const on = dropHeld(R.TL) && !R.failed,
      box = $('wp-drop');
    box.hidden = !on;
    if (on) $('wp-drop-who').textContent = (R.TL.byNick || R.TL.by || 'Someone') + ' dropped';
  }
  // asked: to where the room stands (a jump, a pause), not the drift loop's
  function seekTo(t, asked) {
    if (!R.P || !R.P.v) return;
    const v = R.P.v;
    // a jump out of what a Jellyfin stream has loaded: a fresh load there (room.js farSeek)
    if (R.P.jf && R.P.kind === 'hls' && R.farSeek(v.buffered, v.currentTime, t, R.P.ptsShift != null, asked)) {
      R.reloadAt(t, 'far-seek');
      return;
    }
    R.seeking = true;
    R.seekAt = Date.now(); // (tick lets a flag go whose 'seeked' never came)
    try {
      R.P.v.currentTime = Math.max(0, t);
    } catch (e) {}
  }
  // A tab nobody has clicked in may not play sound: then the next click anywhere starts this
  // player only (never a room command: ▶ would pause everyone).
  function playSafe() {
    if (!R.P || !R.P.v || !R.P.v.paused) return;
    const r = R.P.v.play();
    if (r && r.catch)
      r.catch(function (e) {
        if (!e || e.name !== 'NotAllowedError' || !R.P) return;
        R.P.needGesture = true;
        msg('Click anywhere to join with sound.');
        document.addEventListener(
          'click',
          function unlock(ev) {
            if (!R.P) return;
            R.P.needGesture = false;
            msg('');
            if (ev) ev.stopPropagation();
            apply();
          },
          { once: true, capture: true }
        );
      });
  }
  function apply() {
    const v = R.P && R.P.v;
    if (!v || !R.P.meta || !R.TL) return;
    clearTimeout(R.playTimer);
    const now = sNow();
    if (R.TL.phase === 'playing') {
      if (now < R.TL.at) {
        if (Math.abs(v.currentTime - R.TL.pos) > 0.3) seekTo(R.TL.pos, true);
        v.pause();
        R.playTimer = setTimeout(function () {
          playSafe();
        }, R.TL.at - now);
      } else {
        const d = v.currentTime - targetPos(R.TL, now);
        if (driftAction(d, R.P.kind).seek) seekTo(targetPos(R.TL, now) + (R.P.kind === 'file' ? 0.05 : 0.3));
        playSafe();
      }
    } else {
      v.pause();
      v.playbackRate = 1;
      if (R.TL.phase === 'paused') R.tel('held');
      const at = reachable(R.TL.pos, itemEnd());
      if (Math.abs(v.currentTime - at) > 0.3) seekTo(at, true);
      checkReady();
    }
    if (R.P.reported) R.report('Progress');
    R.renderBar();
  }
  // -- may this page start sound? --
  // A browser won't start sound in a page nobody has clicked in (one just reloaded, or opened from a
  // link) unless it already trusts the site. Such a player says it is ready for a START only once it
  // has been clicked, so the room waits for that viewer by name instead of starting without them
  // (2026-11-09: after a reload the room played on while the viewer sat on "Click anywhere"). Asked
  // once, with a silent sound of its own: the movie's player isn't touched. No answer, or anything
  // but a refusal, counts as yes (playSafe still catches a start that is refused after all).
  const SOUND_ASK_MS = 3000;
  const sound = { state: '', asked: false, since: 0, held: false }; // state: '' not known yet | 'ok' | 'need' (a click first)
  function silentWav() {
    const n = 400,
      b = new DataView(new ArrayBuffer(44 + n * 2));
    const str = function (o, s) {
      for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i));
    };
    str(0, 'RIFF');
    b.setUint32(4, 36 + n * 2, true);
    str(8, 'WAVEfmt ');
    b.setUint32(16, 16, true);
    b.setUint16(20, 1, true);
    b.setUint16(22, 1, true);
    b.setUint32(24, 8000, true);
    b.setUint32(28, 16000, true);
    b.setUint16(32, 2, true);
    b.setUint16(34, 16, true);
    str(36, 'data');
    b.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' }));
  }
  function soundAnswer(s) {
    if (sound.state === 'ok' || sound.state === s) return;
    sound.state = s;
    if (s === 'ok') soundRelease();
  }
  // the room isn't waiting on this page's click any more (clicked, or the start was called off)
  function soundRelease() {
    if (!sound.held) return;
    sound.held = false;
    if (R.P) R.P.needGesture = false;
    msg('');
  }
  function onGesture(ev) {
    document.removeEventListener('click', onGesture, true);
    document.removeEventListener('keydown', onGesture, true);
    // (the press that lets this page in is never also a room command: ▶ would pause everyone)
    if (sound.held && ev && ev.stopPropagation) ev.stopPropagation();
    soundAnswer('ok');
    checkReady();
  }
  function askSound() {
    if (sound.asked) return;
    sound.asked = true;
    sound.since = Date.now();
    if (typeof document === 'undefined' || typeof navigator === 'undefined') {
      sound.state = 'ok';
      return;
    }
    const ua = navigator.userActivation;
    if (ua && ua.hasBeenActive) {
      sound.state = 'ok';
      return;
    }
    document.addEventListener('click', onGesture, true);
    document.addEventListener('keydown', onGesture, true);
    // (a hidden tab that never played loads no media: its answer comes once it is looked at)
    document.addEventListener('visibilitychange', function () {
      sound.since = Date.now();
    });
    try {
      const a = new Audio(),
        url = silentWav();
      const over = function (s) {
        try {
          a.pause();
          URL.revokeObjectURL(url);
        } catch (e) {}
        soundAnswer(s);
        checkReady();
      };
      a.src = url;
      const p = a.play();
      if (!p || !p.then) {
        over('ok');
        return;
      }
      p.then(
        function () {
          over('ok');
        },
        function (e) {
          over(e && e.name === 'NotAllowedError' ? 'need' : 'ok');
        }
      );
    } catch (e) {
      soundAnswer('ok');
    }
  }
  // for a start: true once this page may play with sound; else it says what it needs and the room waits
  function soundReady() {
    askSound();
    if (!sound.state && !document.hidden && Date.now() - sound.since > SOUND_ASK_MS) soundAnswer('ok');
    if (sound.state === 'ok') return true;
    if (sound.state === 'need' && !sound.held && R.P) {
      sound.held = true;
      R.P.needGesture = true;
      msg('Click anywhere to join. The room is waiting for you.');
      R.tel('needclick');
    }
    return false;
  }
  // tl-ready once per rev, when this player can play from the start position
  function checkReady() {
    const v = R.P && R.P.v;
    if (sound.held && (!R.TL || R.TL.phase !== 'starting' || !R.P || !R.P.needGesture)) soundRelease(); // called off, or another item's player
    if (
      !v ||
      !R.P.meta ||
      !R.TL ||
      (R.TL.phase !== 'loading' && R.TL.phase !== 'starting') ||
      R.sentReadyRev === R.TL.rev
    )
      return;
    const end = itemEnd(),
      at = reachable(R.TL.pos, end);
    if (R.seeking || v.readyState < 3 || Math.abs(v.currentTime - at) > 0.5) return;
    const ahead = startAhead(v.buffered, v.currentTime, true);
    if (!readyEnough(ahead, R.P.kind === 'file', end ? end - at : 0, wantAhead(R.READY_AHEAD_S))) return;
    if (R.TL.phase === 'starting' && !soundReady()) return;
    R.sentReadyRev = R.TL.rev;
    send({ type: 'tl-ready', rev: R.TL.rev });
    R.tel('ready');
  }
  // The backstop for a player that never gets ready (room.js readyStuck): its looked-at time stuck
  // short of the start position this rev, then a fresh load there.
  function stuckCheck(v) {
    if (!R.P.jf) return; // (a copy or a movie in pieces waits on its download)
    const tl = R.TL,
      p = R.P,
      sent = R.sentReadyRev === tl.rev,
      waiting = (tl.phase === 'loading' || tl.phase === 'starting') && !sent,
      stuck =
        waiting && (R.seeking || v.readyState < 3 || Math.abs(v.currentTime - reachable(tl.pos, itemEnd())) > 0.5);
    if (!stuck) {
      p.stuckFor = null;
      return;
    }
    if (!p.stuckFor || p.stuckFor.rev !== tl.rev) p.stuckFor = { ms: 0, at: 0, rev: tl.rev };
    const ms = R.visibleMs(p.stuckFor, Date.now(), document.hidden);
    if (
      R.readyStuck({
        phase: tl.phase,
        sent: sent,
        stuck: stuck,
        stream: !!p.jf,
        needGesture: !!p.needGesture,
        failed: !!R.failed,
        ms: ms
      })
    ) {
      R.reloadAt(R.curPos(), 'not-ready');
    }
  }
  // A player standing at a hole in a Jellyfin stream while the room isn't playing (room.js atHole):
  // loaded again there. One try per place: a hole still there after a fresh load is the stream's own,
  // and the ready backstop above has it.
  function holeCheck(v) {
    const p = R.P,
      at = p.jf && p.kind === 'hls' && v.paused && !nearEnd() && R.atHole(v.buffered, v.currentTime);
    if (!at || R.failed || (R.holeAt && R.holeAt.item === p.item && Math.abs(R.holeAt.pos - v.currentTime) < 1)) {
      p.holeFor = null;
      return;
    }
    if (!p.holeFor) p.holeFor = { ms: 0, at: 0 };
    if (R.visibleMs(p.holeFor, Date.now(), document.hidden) < R.HOLE_STUCK_MS) return;
    R.holeAt = { item: p.item, pos: v.currentTime };
    R.reloadAt(R.curPos(), 'hole');
  }
  function itemEnd() {
    // a movie in pieces still converting: its player knows only as far as the server has converted
    if (R.P && R.P.roll && !R.P.roll.done() && R.P.duration) return R.P.duration;
    const d = R.P && R.P.v ? R.P.v.duration : NaN;
    return isFinite(d) && d > 0 ? Math.min(d, R.P.duration || d) : (R.P && R.P.duration) || 0;
  }
  function nearEnd() {
    const e = itemEnd();
    return !!(R.P && R.P.v && e && R.P.v.currentTime >= e - 1);
  }
  // (latched only if the socket took it: the tick and the player's 'ended' say it again)
  function sendEnded() {
    if (!R.TL || (R.TL.phase !== 'playing' && R.TL.phase !== 'waiting') || R.sentEndedRev === R.TL.rev) return;
    if (send({ type: 'tl-ended', rev: R.TL.rev })) R.sentEndedRev = R.TL.rev;
  }
  // a stall that lasts: the room waits for us (no cap; spec §10 Q4)
  function sayStalled(v) {
    if (!R.P || R.P.v !== v || !R.TL || R.TL.phase !== 'playing' || sNow() < R.TL.at || v.readyState >= 3 || R.waitOn)
      return;
    if (nearEnd()) {
      sendEnded();
      return;
    } // stuck at the very end: that's the end, not buffering
    R.waitOn = send({ type: 'tl-wait', rev: R.TL.rev, on: true });
    if (!R.waitOn) return;
    if (dry.item !== R.P.item) dry = { item: R.P.item, at: [] };
    dry.at.push(Date.now());
  }
  // how often this item ran dry here lately, and so how much it wants ahead before it goes on (bankWant)
  let dry = { item: null, at: [] };
  function wantAhead(want) {
    const now = Date.now(),
      at = R.P && dry.item === R.P.item ? dry.at : [],
      n = at.filter(function (t) {
        return now - t < R.BANK_FOR_MS;
      }).length;
    return R.bankWant(want, n, n ? now - at[at.length - 1] : 0);
  }
  // A new socket (joined): the server forgot what the old one said, so all of it may be said again. The
  // 'waiting' event that started a stall won't fire twice: a player stalled across the reconnect (the
  // frame lost, or the old socket's waiter gone with it) is looked at again a moment on.
  function rejoined() {
    R.offline = false;
    R.sentReadyRev = -1;
    R.sentEndedRev = -1;
    R.waitOn = false;
    R.sentNextRev = -1;
    R.rewaitAt = R.P && R.P.v ? Date.now() + 1000 : 0;
    health.sent = null; // (and how this player is doing)
    R.HOLDERS = [];
    others = Object.create(null);
  }
  // every 250 ms: the drift loop, the ready check, a stall that cleared
  function tick() {
    R.duckLease();
    askSound(); // (early: the answer is in before the first start)
    const v = R.P && R.P.v;
    renderSkip(); // (first: with no player it has to go)
    healthTick();
    if (!v || !R.P.meta || !R.TL) return;
    if (seekStuck(R.seeking, v.seeking, Date.now() - (R.seekAt || 0))) R.seeking = false;
    checkReady();
    stuckCheck(v);
    if (R.P && R.P.v === v) holeCheck(v); // (not if that one loaded it again)
    if (!R.P || R.P.v !== v) return;
    upNextTick();
    R.aheadTick();
    if (R.rewaitAt && Date.now() >= R.rewaitAt) {
      R.rewaitAt = 0;
      sayStalled(v);
    }
    if (
      R.waitOn &&
      stallOver(
        v.readyState,
        startAhead(v.buffered, v.currentTime, true),
        R.P.kind === 'file',
        v.currentTime,
        itemEnd(),
        wantAhead(R.STALL_OVER_S)
      )
    ) {
      R.waitOn = false;
      send({ type: 'tl-wait', rev: R.TL.rev, on: false });
    }
    if (R.TL.phase === 'playing' && nearEnd() && targetPos(R.TL, sNow()) >= itemEnd() + 2) sendEnded();
    // the browser paused it, not the room (apply() plays only on a timeline frame): on again, in step below
    if (
      resumeDue(R.TL, sNow(), {
        paused: v.paused,
        ended: v.ended,
        nearEnd: nearEnd(),
        needGesture: R.P.needGesture,
        failed: R.failed
      })
    )
      playSafe();
    if (R.TL.phase === 'playing' && sNow() >= R.TL.at && !v.paused && !R.seeking && v.readyState >= 3 && !nearEnd()) {
      const target = targetPos(R.TL, sNow()),
        act = driftAction(v.currentTime - target, R.P.kind);
      if (act.seek) seekTo(target + (R.P.kind === 'file' ? 0.05 : 0.3));
      else if (v.playbackRate !== act.rate) v.playbackRate = act.rate;
    }
    R.renderBar();
  }

  // -- skip and up next: what the room's position says (spec 2026-11-06) --
  const segItems = {}; // item -> its MediaSegments Items, for the page's life (a failure isn't kept)
  let segFor = null,
    segKnown = null; // the item asked for; the item whose answer (or failure) is in
  let segMemo = null;
  let skipNow = null,
    upNow = null; // what the box shows now (skipAction, upNextView)
  let autoAt = 0; // tl-next auto again no sooner than this
  // once per item change. Any failure is no segments: never a sign-out (jf only throws), and the next time
  // the room comes to this item asks again
  function askSegments(item) {
    if (item === segFor) return;
    segFor = item;
    segKnown = null;
    const done = function () {
      if (segFor === item) {
        segKnown = item;
        renderSkip();
      }
    };
    if (segItems[item]) {
      done();
      return;
    }
    jf('/MediaSegments/' + item).then(function (r) {
      segItems[item] = (r && r.Items) || [];
      done();
    }, done);
  }
  // parsed at use: the item's end isn't known when the answer comes, and moves when the <video> says
  function segments(item, end) {
    const raw = segItems[item];
    if (!segMemo || segMemo.item !== item || segMemo.end !== end || segMemo.raw !== raw)
      segMemo = { item: item, end: end, raw: raw, segs: parseSegments(raw, end) };
    return segMemo.segs;
  }
  function setText(el, t) {
    if (el.textContent !== t) el.textContent = t;
  }
  function setShown(el, on) {
    if (el.hidden === on) el.hidden = !on;
  }
  // Not under a title card, without a player, or on a failed page (hub.py ignores its tl-* frames).
  // Someone cancelled: a press on the tail plays it out rather than moving the room on after all.
  function renderSkip() {
    const tl = R.TL,
      on = !!(tl && tl.item && R.P && R.P.meta) && !R.failed && !R.infoShown(),
      now = sNow();
    const end = on ? itemEnd() : 0,
      q = on && tl.queue && tl.queue.length > 0;
    skipNow = on ? skipAction(segments(tl.item, end), targetPos(tl, now), end, q && !tl.stay) : null;
    upNow = on ? upNextView(tl, now, end, q ? R.itemInfo(tl.queue[0]) : null) : null;
    if (upNow && skipNow && skipNow.act === 'next') skipNow = null; // Play now is that press
    setShown($('wp-skip'), !!skipNow);
    if (skipNow) setText($('wp-skip'), skipNow.label);
    setShown($('wp-upnext'), !!upNow);
    if (!upNow) return;
    setText($('wp-upnext-text'), upNow.text);
    setText($('wp-upnext-title'), upNow.title);
    setText($('wp-upnext-go'), upNow.go);
    setShown($('wp-upnext-cancel'), upNow.cancel);
  }
  function sayNext(op, pos) {
    return send({ type: 'tl-next', op: op, item: R.TL.item, rev: R.TL.rev, pos: pos });
  }
  // every tick: the first player to reach the countdown arms it (latched only if the socket took it);
  // at zero, auto, again a second on if the room hasn't moved (the other clock may be behind)
  function upNextTick() {
    const tl = R.TL,
      end = itemEnd(),
      now = sNow();
    if (R.failed) return;
    const dl =
      segKnown === tl.item && R.sentNextRev !== tl.rev ? upNextArm(tl, now, segments(tl.item, end), end) : null;
    if (dl !== null && sayNext('arm', dl)) R.sentNextRev = tl.rev;
    const up = upNextView(tl, now, end, null);
    if (up && up.auto && Date.now() >= autoAt && sayNext('auto')) autoAt = Date.now() + 1000;
  }
  // where the countdown to the next item can start, or null while that isn't known
  function nextStart() {
    return R.TL && segKnown === R.TL.item ? upNextStart(segments(R.TL.item, itemEnd()), itemEnd()) : null;
  }
  function playNext() {
    if (R.TL && R.TL.item) sayNext('go');
  }
  function cancelNext() {
    renderSkip();
    if (upNow && upNow.cancel) sayNext('stay');
  }
  function pressSkip() {
    renderSkip();
    if (!skipNow) return;
    if (skipNow.act === 'next') playNext();
    else seekRoom(skipNow.to);
  }
  function skipKey() {
    renderSkip();
    if (upNow) playNext();
    else pressSkip();
  }

  // -- what the viewer does --
  // from: what asked, for the server's log (who pressed what, on a night of quick pauses): its name, or the
  // click itself: on the picture, 'refocus' when that click also brought this window to the front
  function cameBy(from) {
    if (typeof from === 'string') return from;
    const el = from && from.currentTarget;
    if (!el || el.tagName !== 'VIDEO') return 'button';
    return Date.now() - (R.focusAt || 0) < 500 ? 'refocus' : 'picture';
  }
  function togglePlay(from) {
    const via = cameBy(from);
    if (!R.TL || !R.TL.item || (R.P && R.P.needGesture)) return;
    if (dropHeld(R.TL)) {
      send({ type: 'tl-cmd', op: 'play', via: via });
      return;
    } // Keep watching
    if (R.TL.phase === 'playing' || R.TL.phase === 'starting' || R.TL.phase === 'waiting') {
      send({ type: 'tl-cmd', op: 'pause', via: via });
      return;
    }
    const end = itemEnd();
    // finished (seeks stop a second short of the end, so only the end itself is this close): the next
    // one when something is queued (11-26: a ▶ on a finished episode restarted it, and the room sat on
    // it till the next night), else from the top
    if (R.TL.why === 'ended' || (end && R.TL.pos >= end - 0.5)) {
      if (R.TL.queue && R.TL.queue.length) {
        playNext();
        return;
      }
      send({ type: 'tl-cmd', op: 'seek', pos: 0, rev: R.TL.rev });
    }
    send({ type: 'tl-cmd', op: 'play', via: via });
  }
  // A media key, a headset or the system's own controls: they say which, so play never pauses the room
  function mediaKey(op) {
    const going = !!R.TL && !dropHeld(R.TL) && /^(playing|starting|waiting)$/.test(R.TL.phase);
    if (going === (op === 'pause')) togglePlay('media');
  }
  // the title card's Play again on a finished item: from the top, even with something queued
  function playAgain() {
    if (!R.TL || !R.TL.item || (R.P && R.P.needGesture)) return;
    send({ type: 'tl-cmd', op: 'seek', pos: 0, rev: R.TL.rev });
    send({ type: 'tl-cmd', op: 'play', via: 'button' });
  }
  // never past the last second: a start there could never get everyone ready
  function seekRoom(pos) {
    if (!R.TL || !R.TL.item) return;
    const end = itemEnd();
    send({ type: 'tl-cmd', op: 'seek', pos: Math.max(0, end ? Math.min(pos, end - 1) : pos), rev: R.TL.rev });
  }
  function curPos() {
    return R.TL ? targetPos(R.TL, sNow()) : 0;
  }
  // Start an item for the room: paused at Jellyfin's resume position the first time (a room link
  // with ?item=), from the start when picked from the search; episodes queue the rest of the season.
  // A series stands for an episode: its Next Up (else its first episode).
  function playableItem(it) {
    if (it.Type === 'Series') {
      return jf('/Shows/NextUp?userId=' + R.A.user + '&seriesId=' + it.Id + '&limit=1')
        .then(function (r) {
          return (
            (r.Items || [])[0] ||
            jf('/Shows/' + it.Id + '/Episodes?userId=' + R.A.user + '&limit=1').then(function (e) {
              return (e.Items || [])[0];
            })
          );
        })
        .then(function (ep) {
          if (!ep) throw err('empty', 'this series has no episodes');
          return R.item(ep.Id);
        });
    }
    // any other folder (a season, a collection: an old Watch together link) is nothing the room can load
    if (it.IsFolder) return Promise.reject(err('folder', 'pick an episode or a movie'));
    return Promise.resolve(it);
  }
  function startItem(id0, resume) {
    let id = id0;
    R.item(id0)
      .then(playableItem)
      .then(function (it) {
        id = it.Id;
        const pos = resume && it.UserData ? (it.UserData.PlaybackPositionTicks || 0) / 1e7 : 0;
        const q =
          it.Type === 'Episode' && it.SeriesId
            ? jf(
                '/Shows/' + it.SeriesId + '/Episodes?userId=' + R.A.user + '&startItemId=' + id + '&limit=30&fields='
              ).then(
                function (r) {
                  return (r.Items || [])
                    .map(function (e) {
                      return e.Id;
                    })
                    .filter(function (x) {
                      return x !== id;
                    });
                },
                function () {
                  return [];
                }
              )
            : Promise.resolve([]);
        return q.then(function (queue) {
          // a failed player picking something is its Retry: it steers again, and what it picked loads
          if (R.failed) {
            R.failed = false;
            msg('');
            send({ type: 'tl-player', on: true });
            R.stopItem();
          }
          send({ type: 'tl-load', item: id, pos: Math.round(pos * 1000) / 1000, queue: queue, play: false });
        });
      })
      .catch(function (e) {
        msg("Couldn't open that item (" + (e.message || e) + ').');
      });
  }

  R.apply = apply;
  R.checkReady = checkReady;
  R.curPos = curPos;
  R.itemEnd = itemEnd;
  R.nextStart = nextStart;
  R.notice = notice;
  R.onTimeline = onTimeline;
  R.onWaiting = onWaiting;
  R.seekRoom = seekRoom;
  R.sendEnded = sendEnded;
  R.cancelNext = cancelNext;
  R.playNext = playNext;
  R.playAgain = playAgain;
  R.pressSkip = pressSkip;
  R.skipKey = skipKey;
  R.rejoined = rejoined;
  R.sayHealth = sayHealth;
  R.heardStates = heardStates;
  R.statusText = statusText;
  R.sayStalled = sayStalled;
  R.startItem = startItem;
  R.tick = tick;
  R.togglePlay = togglePlay;
  R.mediaKey = mediaKey;
  R.ready('sync');
})();
