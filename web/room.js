/* Party room — watchparty's own watch page (spec docs/superpowers/specs/2026-10-30-watchparty-party-room-design.md).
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
 * them as `video time + offset`. ES5 only, like the injected modules. */
(function () {
  'use strict';

  var READY_AHEAD_S = 2;           // buffered ahead of the start position before tl-ready (a stream)
  var DRIFT_OK_S = 0.05;           // closer than this: playbackRate 1
  var DRIFT_RATE_MAX = 0.08;       // the most playbackRate is nudged (live audio's 1.25x has room for it)
  var SEEK_OVER_S = { file: 1.0, hls: 2.5 };   // further off than this: seek instead (an HLS seek costs a segment)

  // ---- pure helpers (node-tested in test-room-logic.js) ----
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  // Clock samples {c: sent (local ms), s: server ms, r: received (local ms)}: the offset (server -
  // local) from the one with the shortest round trip, where the guess is best (error ≤ rtt/2).
  function clockOffset(samples) {
    var best = null;
    for (var i = 0; i < samples.length; i++) {
      var x = samples[i], rtt = x.r - x.c;
      if (rtt < 0) continue;
      if (!best || rtt < best.rtt) best = { offset: x.s - (x.c + x.r) / 2, rtt: rtt };
    }
    return best;
  }
  // Where the room is at server time `now` (seconds): moving only while playing, and not before `at`.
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
  // left: seconds from the start position to the item's end (0 = unknown): the tail of an item
  // can't have READY_AHEAD_S buffered ahead of it
  function readyEnough(ahead, isFile, left) {
    return !!isFile || ahead >= (left > 0 ? Math.min(READY_AHEAD_S, Math.max(0, left - 0.25)) : READY_AHEAD_S);
  }
  // A position the player can actually reach: never past the item's end (end 0 = unknown).
  function reachable(pos, end) { return end > 0 ? Math.min(pos, Math.max(0, end - 0.05)) : pos; }
  // How a subtitle stream is drawn: 'text' (VTT from Jellyfin), 'ass', 'pgs', 'burn' (Jellyfin draws
  // it into the picture), or null (not a subtitle we know).
  function subtitleKind(codec) {
    var c = String(codec || '').toLowerCase();
    if (c === 'ass' || c === 'ssa') return 'ass';
    if (c === 'pgssub' || c === 'pgs' || c === 'hdmv_pgs_subtitle') return 'pgs';
    if (c === 'dvdsub' || c === 'dvd_subtitle' || c === 'vobsub' || c === 'dvbsub') return 'burn';
    if (c === 'subrip' || c === 'srt' || c === 'vtt' || c === 'webvtt' || c === 'mov_text' || c === 'text' || c === 'ttml' || c === 'sub') return 'text';
    return null;
  }
  // What this browser can decode, per canPlayType (local-copy.js's, with the <video> passed in).
  function probeCan(v) {
    var c = function (t) { try { return !!v.canPlayType(t).replace(/no/, ''); } catch (e) { return false; } };
    return { hevc: c('video/mp4; codecs="hvc1.1.6.L120.90"'), vp9: c('video/webm; codecs="vp9"'), av1: c('video/mp4; codecs="av01.0.08M.08"'),
             mkv: c('video/x-matroska') || c('video/mkv') };
  }
  // A device profile from what the browser decodes (the same copy as local-copy.js's; test-room-logic.js
  // checks they agree). Keeps HEVC to the ranges a browser shows right.
  function fallbackProfile(can) {
    var v = ['h264'].concat(can.hevc ? ['hevc'] : [], can.vp9 ? ['vp9'] : [], can.av1 ? ['av1'] : []).join(',');
    var a = 'aac,mp3,opus,flac', dp = [{ Container: 'mp4,m4v', Type: 'Video', VideoCodec: v, AudioCodec: a }];
    if (can.mkv) dp.push({ Container: 'mkv', Type: 'Video', VideoCodec: v, AudioCodec: a });
    dp.push({ Container: 'webm', Type: 'Video', VideoCodec: 'vp8,vp9,av1', AudioCodec: 'vorbis,opus' });
    return {
      MaxStreamingBitrate: 1e9, MaxStaticBitrate: 1e9, DirectPlayProfiles: dp,
      TranscodingProfiles: [{ Container: 'mp4', Type: 'Video', Context: 'Streaming', Protocol: 'hls', VideoCodec: v, AudioCodec: 'aac', MaxAudioChannels: '2' }],
      ContainerProfiles: [], ResponseProfiles: [],
      CodecProfiles: [{ Type: 'Video', Codec: 'hevc', Conditions: [{ Condition: 'EqualsAny', Property: 'VideoRangeType', IsRequired: false,
        Value: 'SDR|HDR10|HDR10Plus|HLG|DOVIWithHDR10|DOVIWithHDR10Plus|DOVIWithHLG|DOVIWithSDR|DOVIWithEL' }] }],
      SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }, { Format: 'ass', Method: 'External' }, { Format: 'ssa', Method: 'External' }]
    };
  }
  // The room's profile: subtitles the way this page draws them (§6.4), and H.264 only in HLS after
  // the browser refused an HEVC stream (bufferAppendError).
  function roomProfile(can, h264Only, bps) {
    var p = fallbackProfile(can);
    p.MaxStreamingBitrate = p.MaxStaticBitrate = bps || 1e9;
    if (h264Only) p.TranscodingProfiles[0].VideoCodec = 'h264';
    p.SubtitleProfiles = [{ Format: 'vtt', Method: 'External' }, { Format: 'ass', Method: 'External' }, { Format: 'ssa', Method: 'External' },
                          { Format: 'pgssub', Method: 'External' }, { Format: 'dvdsub', Method: 'Encode' }, { Format: 'dvbsub', Method: 'Encode' }];
    return p;
  }
  function vttTime(s) {
    var m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(s.trim());
    if (!m) return null;
    return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+(m[4] + '00').slice(0, 3)) / 1000;
  }
  // WebVTT (what Jellyfin delivers for every text format) -> [{start, end, text}]; tags dropped.
  function parseVtt(text) {
    var out = [], blocks = String(text || '').replace(/\r/g, '').split(/\n\n+/);
    for (var i = 0; i < blocks.length; i++) {
      var lines = blocks[i].split('\n'), j = 0;
      while (j < lines.length && lines[j].indexOf('-->') === -1) j++;
      if (j >= lines.length) continue;
      var parts = lines[j].split('-->'), a = vttTime(parts[0]), b = vttTime((parts[1] || '').trim().split(/\s+/)[0] || '');
      if (a === null || b === null || b <= a) continue;
      var t = lines.slice(j + 1).join('\n').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').trim();
      if (t) out.push({ start: a, end: b, text: t });
    }
    out.sort(function (x, y) { return x.start - y.start; });
    return out;
  }
  // The cues showing at subtitle time t (video time + offset), as one string.
  function cuesAt(cues, t) {
    var on = [];
    for (var i = 0; i < cues.length && cues[i].start <= t; i++) if (t < cues[i].end) on.push(cues[i].text);
    return on.join('\n');
  }
  var ID_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';     // no 0/o/1/l: read aloud or typed, it's unambiguous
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
    var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (x < 10 ? '0' : '') + x;
  }
  // The status line for a timeline frame. me = this viewer's user name.
  function statusLine(tl, me) {
    if (!tl || !tl.item) return 'Nothing playing. Search above to start something.';
    var who = tl.by === me ? 'You' : (tl.byNick || tl.by || 'Someone');
    switch (tl.phase) {
      case 'loading': return 'Loading…';
      case 'starting': return 'Starting when everyone is ready…';
      case 'waiting': return tl.by === me ? 'Waiting for your player to catch up…' : 'Waiting for ' + who + ' (buffering)…';
      case 'paused':
        if (tl.why === 'ended') return 'Finished.';
        if (tl.why === 'pause') return who + ' paused at ' + fmtTime(tl.pos);
        if (tl.why === 'seek') return who + ' moved to ' + fmtTime(tl.pos);
        return 'Paused at ' + fmtTime(tl.pos);
      case 'playing': return tl.why === 'next' ? 'Next up, started by ' + who + '.' : '';
    }
    return '';
  }

  // A chat line for a timeline frame (posted through the overlay), or text null for nothing to say.
  // key: the same person's same action at the same spot is one line, whatever the start gate does
  // around it. needsTitle: a load/next names the item, once its title is known.
  function timelineNote(tl, me, title) {
    if (!tl || !tl.item) return { key: '', text: null };
    var key = [tl.item, tl.why, tl.by, tl.pos].join('|'), mine = tl.by === me;
    var who = mine ? 'You' : (tl.byNick || tl.by || 'Someone');
    var text = null, needsTitle = false;
    switch (tl.why) {
      case 'load': needsTitle = true; text = title ? '🎬 ' + who + ' put on ' + title : null; break;
      case 'next': needsTitle = true; text = title ? '🎬 Next up: ' + title : null; break;
      case 'play': text = '▶ ' + who + (tl.pos > 1 ? ' resumed at ' + fmtTime(tl.pos) : ' started it'); break;
      case 'pause': text = '⏸ ' + who + ' paused at ' + fmtTime(tl.pos); break;
      case 'seek': text = '⏩ ' + who + ' jumped to ' + fmtTime(tl.pos); break;
      case 'buffering': text = '⏳ Waiting for ' + (mine ? 'you' : who) + ' (buffering)'; break;
      case 'ended': text = '■ Finished'; break;
    }
    return { key: key, text: text, needsTitle: needsTitle };
  }
  function itemTitle(it) {
    if (!it) return '';
    return it.Type === 'Episode' ? (it.SeriesName + ' — S' + (it.ParentIndexNumber || 0) + 'E' + (it.IndexNumber || 0) + ' ' + it.Name) : it.Name;
  }

  // The room's shows -> what this browser downloads: each show's next n episodes (lists, in the room's
  // order, each starting at the show's next episode), one round per position, so every show's next
  // episode comes before any show's second.
  function downloadPlan(lists, n) {
    var out = [], seen = {};
    for (var k = 0; k < n; k++) {
      for (var i = 0; i < lists.length; i++) {
        var e = lists[i] && lists[i][k];
        if (e && e.Id && !seen[e.Id]) { seen[e.Id] = 1; out.push(e); }
      }
    }
    return out;
  }
  function epLabel(e) { return e ? 'S' + (e.ParentIndexNumber || 0) + 'E' + (e.IndexNumber || 0) + (e.Name ? ' ' + e.Name : '') : ''; }
  // a copy's state (local-copy.js status) as a badge
  function copyBadge(st) {
    if (!st) return '';
    if (st.state === 'done') return '✓';
    if (st.state === 'downloading') return (st.pct != null ? st.pct + '%' : '') + '↓';
    if (st.state === 'partial') return st.pct != null ? st.pct + '%' : '…';
    if (st.state === 'stale') return '!';
    return '·';
  }

  // The stream's speed, for downloads alongside it (local-copy.js reads __wpHost.stream(), abr-lite's
  // __wpAbr in jellyfin-web): the same copies as abr-lite.js's (test-room-logic.js checks they agree).
  function median(a) { if (!a || !a.length) return null; var b = a.slice().sort(function (x, y) { return x - y; }); return b[Math.floor(b.length / 2)]; }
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
    var ep = /S\d+E\d+/.exec(j.name || ''), who = ep ? ep[0] : (j.name || 'a copy');
    return '↓ ' + who + (j.pct != null ? ' ' + j.pct + '%' : '') + (j.share ? ' (alongside)' : '');
  }

  // A room from what someone pasted: a room link (…/room/<id>) or the id alone; else null
  function roomIdFromLink(text) {
    var t = String(text || '').trim(), m = /\/room\/([a-z0-9]{6,32})(?:[\/?#]|$)/.exec(t);
    if (m) return m[1];
    return /^[a-z0-9]{6,32}$/.test(t) ? t : null;
  }
  function ago(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 90) return 'just now';
    if (sec < 3600) return Math.round(sec / 60) + ' min ago';
    if (sec < 86400 * 2) return Math.round(sec / 3600) + ' h ago';
    return Math.round(sec / 86400) + ' days ago';
  }
  // the homepage card's second line: who's in it and what's on, or how long it's been
  function cardLine(card, items, nowS) {
    var on = card.item && items[card.item] ? itemTitle(items[card.item]) : '';
    if (card.people.length) return card.people.join(', ') + ' here' + (on ? (card.phase === 'playing' ? ' · watching ' : ' · on ') + on : '');
    return 'Empty · used ' + ago(nowS - card.active) + (on ? ' · was on ' + on : '');
  }

  var helpers = { clockOffset: clockOffset, timelineNote: timelineNote, itemTitle: itemTitle, median: median, cleanBps: cleanBps, dlText: dlText,
                  roomIdFromLink: roomIdFromLink, ago: ago, cardLine: cardLine,
                  downloadPlan: downloadPlan, epLabel: epLabel, copyBadge: copyBadge, targetPos: targetPos, driftAction: driftAction, bufferAhead: bufferAhead,
                  readyEnough: readyEnough, reachable: reachable, subtitleKind: subtitleKind, probeCan: probeCan, fallbackProfile: fallbackProfile,
                  roomProfile: roomProfile, parseVtt: parseVtt, cuesAt: cuesAt, newRoomId: newRoomId, roomIdFrom: roomIdFrom,
                  fmtTime: fmtTime, statusLine: statusLine, SEEK_OVER_S: SEEK_OVER_S };
  if (typeof module !== 'undefined' && module.exports) { module.exports = helpers; }
  if (typeof window === 'undefined') return;   // node import stops here

  // ---- browser half ----
  var BASE = window.__WATCHPARTY_BASE || '';
  var $ = function (id) { return document.getElementById(id); };
  var JF = '';                     // Jellyfin as this browser reaches it (config.json jellyfinPublicUrl)
  var A = null;                    // {server, user, name, token}: this browser's Quick Connect sign-in
  var roomId = null, ws = null, me = '', backoff = 1000;
  var TL = null;                   // the last timeline frame
  var SHOWS = [];                  // the room's shows (the shows frame; joined carries them)
  var P = null;                    // the player for the current item
  var clock = { samples: [], offset: 0, rtt: null };
  var suboffsets = {};
  var sentReadyRev = -1, sentEndedRev = -1, waitOn = false, waitTimer = null, playTimer = null, seeking = false;
  var bitrate = null;              // measured once per page (or the quality picker's choice)
  var noteKey = null, noteWaiting = null;   // the last chat line's key; a load waiting for its title
  var showInfo = {}, showEps = {}, showsSig = '';   // series id -> item; -> {next, n, eps (from next), at}
  var roomMeta = {};                // the room's {name, by, created, access, allowed} (named: kept until deleted)

  function pref(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
  function setPref(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function sNow() { return Date.now() + clock.offset; }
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
      a.className = 'wp-primary'; a.textContent = action.label;
      if (action.href) a.href = action.href; else { a.type = 'button'; a.addEventListener('click', action.fn); }
      p.appendChild(document.createElement('br'));
      p.appendChild(a);
    }
    box.appendChild(p);
  }
  var appName = 'Watch Party';      // config.json instanceName (the chat panel's title too)
  // This player can't play the item: it stops counting for the room's start gate (tl-player off),
  // so the others aren't held, and offers Retry (which counts it again).
  var failed = false;
  function playerFailed(text) {
    failed = true;
    send({ type: 'tl-player', on: false });
    msg(text + ' The others carry on without you.', { label: 'Retry', fn: function () {
      failed = false; msg('');
      send({ type: 'tl-player', on: true });
      if (TL && TL.item) loadItem(TL.item, { audio: TL.audio, sub: TL.sub, start: targetPos(TL, sNow()) });
    } });
  }
  function status(text) { $('wp-status').textContent = text || ''; }
  function err(code, text) { var e = new Error(text || code); e.code = code; return e; }

  // -- Jellyfin --
  function deviceId() {
    var d = pref('wp_room_device', '');
    if (!d) { d = 'wproom-' + newRoomId() + newRoomId(); setPref('wp_room_device', d); }
    return d;
  }
  function deviceName() {
    var ua = navigator.userAgent;
    return (/Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser') + ' (watch party)';
  }
  function authHeader() {
    return 'MediaBrowser Client="watchparty-room", Device="' + deviceName() + '", DeviceId="' + deviceId() + '", Version="1"' +
      (A && A.token ? ', Token="' + A.token + '"' : '');
  }
  function abs(u) { return /^https?:/.test(u) ? u : JF + u; }
  function withKey(u) { u = abs(u); return /[?&](api_key|ApiKey)=/i.test(u) ? u : u + (u.indexOf('?') < 0 ? '?' : '&') + 'api_key=' + A.token; }
  function jf(path, opt) {
    opt = opt || {};
    var h = { Authorization: authHeader() };
    if (opt.body) h['Content-Type'] = 'application/json';
    return fetch(abs(path), { method: opt.method || 'GET', headers: h, body: opt.body ? JSON.stringify(opt.body) : undefined,
                              keepalive: !!opt.keepalive }).then(function (r) {
      if (r.status === 401) throw err('auth');
      if (!r.ok) throw err('http', path.split('?')[0] + ' ' + r.status);
      return r.status === 204 ? null : r.text().then(function (t) { return t ? JSON.parse(t) : null; });
    });
  }

  // -- sign-in: Quick Connect, once per browser --
  function loadAuth() { try { A = JSON.parse(pref('wp_room_auth', 'null')); } catch (e) { A = null; } return A && A.token ? A : (A = null); }
  function signOut() {
    var done = function () { setPref('wp_room_auth', null); location.reload(); };
    jf('/Sessions/Logout', { method: 'POST' }).then(done, done);       // the token dies in Jellyfin too
  }
  function signIn() {
    $('wp-signin').hidden = false;
    var note = $('wp-signin-note');
    note.textContent = '';
    jf('/QuickConnect/Enabled').then(function (on) {
      if (on === false) throw err('qc-off');
      return jf('/QuickConnect/Initiate', { method: 'POST' });
    }).then(function (qc) {
      $('wp-code').textContent = qc.Code;
      note.innerHTML = '';
      note.appendChild(document.createTextNode('This browser gets its own sign-in (Jellyfin → Devices lists it). '));
      var a = document.createElement('a'); a.href = JF + '/web/#/quickconnect'; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = 'Open Quick Connect'; a.style.color = 'inherit'; note.appendChild(a);
      var t0 = Date.now();
      (function poll() {
        jf('/QuickConnect/Connect?secret=' + encodeURIComponent(qc.Secret)).then(function (st) {
          if (!st || !st.Authenticated) {
            if (Date.now() - t0 > 9 * 60 * 1000) return signIn();     // codes expire: a fresh one
            return setTimeout(poll, 1500);
          }
          return jf('/Users/AuthenticateWithQuickConnect', { method: 'POST', body: { Secret: qc.Secret } }).then(function (r) {
            A = { server: r.ServerId, user: r.User && r.User.Id, name: r.User && r.User.Name, token: r.AccessToken };
            setPref('wp_room_auth', JSON.stringify(A));
            $('wp-signin').hidden = true;
            afterSignIn();
          });
        }).catch(function () { setTimeout(signIn, 3000); });
      })();
    }).catch(function (e) {
      note.textContent = e.code === 'qc-off' ? 'Quick Connect is off in this Jellyfin (Dashboard → General). Ask its admin to turn it on.'
        : 'Can\'t reach Jellyfin at ' + JF + '. Retrying…';
      if (e.code !== 'qc-off') setTimeout(signIn, 5000);
    });
  }

  // -- the watchparty socket --
  function send(o) { try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); } catch (e) {} }
  // One socket per room tab (review S6): the overlay's chat, call and stickers ride this one, through
  // a WebSocket-shaped channel (__wpHost.socket()). It opens once the room has joined; the overlay's
  // own hello isn't sent -- the room's joined answers it -- and it hears every frame after that. It
  // closes when the room's socket does, and the overlay reconnects the way it always has.
  var joinedRaw = null, chans = [];
  function openChannel() {
    var ch = { readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null,
      send: function (data) {
        if (ch.readyState !== 1) return;
        if (/^\{"type":\s*"hello"/.test(data)) {           // the room's hello stands for it
          setTimeout(function () { if (ch.readyState === 1 && ch.onmessage) ch.onmessage({ data: joinedRaw }); }, 0);
          return;
        }
        try { if (ws && ws.readyState === 1) ws.send(data); } catch (e) {}
      },
      close: function () { dropChannel(ch); } };
    chans.push(ch);
    if (joinedRaw) setTimeout(function () { openChan(ch); }, 0);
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
    chans = chans.filter(function (x) { return x !== ch; });
    if (was !== 3 && ch.onclose) ch.onclose({});
  }
  function clockPing() { send({ type: 'clock', c: Date.now() }); }
  function onClock(m) {
    clock.samples.push({ c: m.c, s: m.s, r: Date.now() });
    if (clock.samples.length > 8) clock.samples.shift();
    var best = clockOffset(clock.samples);
    if (best) { clock.offset = best.offset; clock.rtt = best.rtt; }
  }
  function connect() {
    var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + BASE + '/ws';
    ws = new WebSocket(url);
    ws.onopen = function () {
      backoff = 1000;
      send({ type: 'hello', groupId: 'room:' + roomId, user: A.name || 'guest', token: A.token, player: !failed });
    };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.type === 'joined') joinedRaw = e.data;
      else chans.forEach(function (ch) { if (ch.readyState === 1 && ch.onmessage) ch.onmessage({ data: e.data }); });
      if (m.type === 'joined') {
        chans.forEach(openChan);
        me = m.you; suboffsets = m.suboffsets || {};
        roomMeta = m.meta || {}; renderRoomName();
        if (typeof m.now === 'number') clock.offset = m.now - Date.now();     // rough until the pings answer
        clock.samples = [];
        for (var i = 0; i < 5; i++) setTimeout(clockPing, i * 200);
        sentReadyRev = -1;
        onShows(m.shows);                // before the timeline: an ended one moves a show on
        onTimeline(m.timeline, true);
        var want = new URLSearchParams(location.search).get('item');
        if (want && /^[0-9a-f]{32}$/.test(want) && (!m.timeline || !m.timeline.item)) startItem(want, true);
      } else if (m.type === 'timeline') onTimeline(m);
      else if (m.type === 'shows') onShows(m.shows);
      else if (m.type === 'room-meta') {
        roomMeta = m.meta || {}; renderRoomName();
        var who = m.user === me ? 'You' : m.user;
        chatLine(roomMeta.name ? '✏️ ' + who + ' named the room "' + roomMeta.name + '"' : '✏️ ' + who + ' took the room\'s name off (it goes once empty for a while)');
      } else if (m.type === 'room-deleted') {
        ws.onclose = null;
        location.href = BASE + '/?deleted=' + encodeURIComponent(m.user || '');
      }
      else if (m.type === 'clock') onClock(m);
      else if (m.type === 'suboffset') { suboffsets[m.item] = m.s; applyOffset(); }
      else if (m.type === 'error' && m.reason === 'room-deleted') {       // deleted moments ago: refused (review R5)
        ws.onclose = null;
        location.href = BASE + '/?deleted=';
      }
      else if (m.type === 'error' && m.reason === 'not-invited') {
        ws.onclose = null; ws.close();
        stopItem();
        msg('“' + (m.name || 'This room') + '” is invite-only' + (m.by ? ': ask ' + m.by + ' to add you.' : '.'), { label: 'All rooms', href: BASE + '/' });
        status('');
      }
      else if (m.type === 'error' && m.reason === 'auth') { setPref('wp_room_auth', null); A = null; ws.onclose = null; ws.close(); signIn(); }
    };
    ws.onclose = function () {
      ws = null;
      joinedRaw = null;
      chans.slice().forEach(dropChannel);
      status('Reconnecting…');
      setTimeout(function () { if (A) connect(); }, backoff = Math.min(backoff * 2, 15000));
    };
  }

  // -- what the room says --
  function chatLine(text) { try { if (text && window.__wpChat) window.__wpChat.systemLine(text); } catch (e) {} }
  function narrate(tl, quiet) {
    var title = P && tl && P.item === tl.item && P.info ? itemTitle(P.info) : '';
    var n = timelineNote(tl, me, title);
    if (n.key === noteKey) return;
    noteKey = n.key;
    noteWaiting = null;
    if (quiet) return;                                  // what the room was doing when we came in
    if (n.needsTitle && !n.text) { noteWaiting = tl; return; }
    chatLine(n.text);
  }
  function onTimeline(tl, quiet) {
    TL = tl;
    if (tl) delete TL.type;
    narrate(tl, quiet);
    renderStatus();
    if (tl && tl.why === 'ended' && P && P.info && P.info.SeriesId) advanceShow(P.info.SeriesId, P.item, 1);
    if (!tl || !tl.item) { stopItem(); msg('Nothing playing yet. Pick one of the room\'s shows (Shows), or search above.'); return; }
    if (!P || P.item !== tl.item) {
      if (failed) { failed = false; msg(''); send({ type: 'tl-player', on: true }); }
      loadItem(tl.item, { audio: tl.audio, sub: tl.sub, start: targetPos(tl, sNow()) });
      return;
    }
    apply();
  }
  function renderStatus() { status(TL && TL.item ? statusLine(TL, me) : ''); renderBar(); }      // (nothing on: the stage says so)
  function seekTo(t) {
    if (!P || !P.v) return;
    seeking = true;
    try { P.v.currentTime = Math.max(0, t); } catch (e) {}
  }
  // A tab nobody has clicked in may not play sound: then the next click anywhere starts this
  // player only (never a room command: ▶ would pause everyone).
  function playSafe() {
    if (!P || !P.v || !P.v.paused) return;
    var r = P.v.play();
    if (r && r.catch) r.catch(function (e) {
      if (!e || e.name !== 'NotAllowedError' || !P) return;
      P.needGesture = true;
      msg('Click anywhere to join with sound.');
      document.addEventListener('click', function unlock(ev) {
        if (!P) return;
        P.needGesture = false; msg('');
        if (ev) ev.stopPropagation();
        apply();
      }, { once: true, capture: true });
    });
  }
  function apply() {
    var v = P && P.v;
    if (!v || !P.meta || !TL) return;
    clearTimeout(playTimer);
    var now = sNow();
    if (TL.phase === 'playing') {
      if (now < TL.at) {
        if (Math.abs(v.currentTime - TL.pos) > 0.3) seekTo(TL.pos);
        v.pause();
        playTimer = setTimeout(function () { playSafe(); }, TL.at - now);
      } else {
        var d = v.currentTime - targetPos(TL, now);
        if (driftAction(d, P.kind).seek) seekTo(targetPos(TL, now) + (P.kind === 'file' ? 0.05 : 0.3));
        playSafe();
      }
    } else {
      v.pause();
      v.playbackRate = 1;
      var at = reachable(TL.pos, itemEnd());
      if (Math.abs(v.currentTime - at) > 0.3) seekTo(at);
      checkReady();
    }
    if (P.reported) report('Progress');
    renderBar();
  }
  // tl-ready once per rev, when this player can play from the start position
  function checkReady() {
    var v = P && P.v;
    if (!v || !P.meta || !TL || (TL.phase !== 'loading' && TL.phase !== 'starting') || sentReadyRev === TL.rev) return;
    var end = itemEnd(), at = reachable(TL.pos, end);
    if (seeking || v.readyState < 3 || Math.abs(v.currentTime - at) > 0.5) return;
    if (!readyEnough(bufferAhead(v.buffered, v.currentTime), P.kind === 'file', end ? end - at : 0)) return;
    sentReadyRev = TL.rev;
    send({ type: 'tl-ready', rev: TL.rev });
  }
  function itemEnd() {
    var d = P && P.v ? P.v.duration : NaN;
    return isFinite(d) && d > 0 ? Math.min(d, P.duration || d) : (P && P.duration) || 0;
  }
  function nearEnd() { var e = itemEnd(); return !!(P && P.v && e && P.v.currentTime >= e - 1); }
  function sendEnded() {
    if (!TL || (TL.phase !== 'playing' && TL.phase !== 'waiting') || sentEndedRev === TL.rev) return;
    sentEndedRev = TL.rev;
    send({ type: 'tl-ended', rev: TL.rev });
  }
  // every 250 ms: the drift loop, the ready check, a stall that cleared
  function tick() {
    var v = P && P.v;
    if (!v || !P.meta || !TL) return;
    checkReady();
    if (waitOn && v.readyState >= 3 && (P.kind === 'file' || bufferAhead(v.buffered, v.currentTime) >= 1)) {
      waitOn = false;
      send({ type: 'tl-wait', rev: TL.rev, on: false });
    }
    if (TL.phase === 'playing' && nearEnd() && targetPos(TL, sNow()) >= itemEnd() + 2) sendEnded();
    if (TL.phase === 'playing' && sNow() >= TL.at && !v.paused && !seeking && v.readyState >= 3 && !nearEnd()) {
      var target = targetPos(TL, sNow()), act = driftAction(v.currentTime - target, P.kind);
      if (act.seek) seekTo(target + (P.kind === 'file' ? 0.05 : 0.3));
      else if (v.playbackRate !== act.rate) v.playbackRate = act.rate;
    }
    renderBar();
  }

  // -- what the viewer does --
  function togglePlay() {
    if (!TL || !TL.item || (P && P.needGesture)) return;
    if (TL.phase === 'playing' || TL.phase === 'starting' || TL.phase === 'waiting') { send({ type: 'tl-cmd', op: 'pause' }); return; }
    var end = itemEnd();
    // finished (seeks stop a second short of the end, so only the end itself is this close): from the top
    if (TL.why === 'ended' || (end && TL.pos >= end - 0.5)) send({ type: 'tl-cmd', op: 'seek', pos: 0, rev: TL.rev });
    send({ type: 'tl-cmd', op: 'play' });
  }
  // never past the last second: a start there could never get everyone ready
  function seekRoom(pos) {
    if (!TL || !TL.item) return;
    var end = itemEnd();
    send({ type: 'tl-cmd', op: 'seek', pos: Math.max(0, end ? Math.min(pos, end - 1) : pos), rev: TL.rev });
  }
  function curPos() { return TL ? targetPos(TL, sNow()) : 0; }
  // Start an item for the room: paused at Jellyfin's resume position the first time (a room link
  // with ?item=), from the start when picked from the search; episodes queue the rest of the season.
  // A series or a season (Watch together on its page) stands for an episode: the series' Next Up
  // (else its first episode), the season's first unwatched (else its first).
  function playableItem(it) {
    if (it.Type === 'Series') {
      return jf('/Shows/NextUp?userId=' + A.user + '&seriesId=' + it.Id + '&limit=1').then(function (r) {
        return (r.Items || [])[0] || jf('/Shows/' + it.Id + '/Episodes?userId=' + A.user + '&limit=1').then(function (e) { return (e.Items || [])[0]; });
      }).then(function (ep) { if (!ep) throw err('empty', 'this series has no episodes'); return jf('/Users/' + A.user + '/Items/' + ep.Id); });
    }
    if (it.Type === 'Season') {
      return jf('/Shows/' + it.SeriesId + '/Episodes?userId=' + A.user + '&seasonId=' + it.Id + '&fields=').then(function (r) {
        var eps = r.Items || [], ep = eps.filter(function (e) { return !(e.UserData && e.UserData.Played); })[0] || eps[0];
        if (!ep) throw err('empty', 'this season has no episodes');
        return jf('/Users/' + A.user + '/Items/' + ep.Id);
      });
    }
    return Promise.resolve(it);
  }
  function startItem(id0, resume) {
    var id = id0;
    jf('/Users/' + A.user + '/Items/' + id0).then(playableItem).then(function (it) {
      id = it.Id;
      var pos = resume && it.UserData ? (it.UserData.PlaybackPositionTicks || 0) / 1e7 : 0;
      var q = it.Type === 'Episode' && it.SeriesId
        ? jf('/Shows/' + it.SeriesId + '/Episodes?userId=' + A.user + '&startItemId=' + id + '&limit=30&fields=').then(function (r) {
          return (r.Items || []).map(function (e) { return e.Id; }).filter(function (x) { return x !== id; });
        }, function () { return []; })
        : Promise.resolve([]);
      return q.then(function (queue) {
        send({ type: 'tl-load', item: id, pos: Math.round(pos * 1000) / 1000, queue: queue, play: false });
      });
    }).catch(function (e) { msg('Couldn\'t open that item (' + (e.message || e) + ').'); });
  }

  // -- the room's shows (spec 2026-10-30 §12): what every browser downloads ahead --
  function roomShows() { return SHOWS; }
  function onShows(list) {
    SHOWS = list || [];
    var sig = JSON.stringify(SHOWS);
    if (sig !== showsSig) { showsSig = sig; refreshShows(); }
  }
  function showOf(series) { var l = roomShows(); for (var i = 0; i < l.length; i++) if (l[i].series === series) return l[i]; return null; }
  // episodes of each show kept ahead: local-copy.js ahead(); before it has loaded (the panel's select is
  // built first), the same setting read here
  function aheadN() {
    var lc = window.__wpLocalCopy;
    if (lc && lc.ahead) return lc.ahead();
    var v = pref('wp_lc_ahead', ''), n = v === '' ? 2 : Math.floor(+v); return n >= 0 && n <= 9 ? n : 2;
  }
  function myNextUp(series) {
    return jf('/Shows/NextUp?userId=' + A.user + '&seriesId=' + series + '&limit=1').then(function (r) {
      var up = (r.Items || [])[0];
      return up ? up.Id : jf('/Shows/' + series + '/Episodes?userId=' + A.user + '&limit=1&fields=').then(function (e) { return ((e.Items || [])[0] || {}).Id || null; });
    });
  }
  function addShow(series, next) {
    if (showOf(series)) { toggleShows(true); return; }
    (next ? Promise.resolve(next) : myNextUp(series)).then(function (n) {
      send({ type: 'shows', op: 'add', series: series, next: n || null });
      toggleShows(true);
    }, function () { msg('Couldn\'t look that show up.'); });
  }
  function setNext(series, next) { if (next) send({ type: 'shows', op: 'next', series: series, next: next }); }
  // the room moved on in a listed show: its start is the episode on now (or `by` after it)
  function advanceShow(series, epId, by) {
    var sh = showOf(series);
    if (!sh) return;
    if (!by) { if (sh.next !== epId) setNext(series, epId); return; }
    jf('/Shows/' + series + '/Episodes?userId=' + A.user + '&startItemId=' + epId + '&limit=2&fields=').then(function (r) {
      var e = (r.Items || [])[by];
      if (e && sh.next !== e.Id) setNext(series, e.Id);
    }, function () {});
  }
  function refreshShows() {
    if (!A) return Promise.resolve();
    var list = roomShows(), n = Math.max(1, aheadN());
    var need = list.filter(function (x) { return !showInfo[x.series]; }).map(function (x) { return x.series; });
    var p1 = need.length ? jf('/Items?userId=' + A.user + '&Ids=' + need.join(',')).then(function (r) {
      (r.Items || []).forEach(function (it) { showInfo[it.Id] = it; });
    }, function () {}) : Promise.resolve();
    var p2 = Promise.all(list.map(function (x) {
      var c = showEps[x.series];
      if (!x.next || (c && c.next === x.next && c.n >= n && Date.now() - c.at < 600000)) return null;
      return jf('/Shows/' + x.series + '/Episodes?userId=' + A.user + '&startItemId=' + x.next + '&limit=' + n + '&fields=MediaSources').then(function (r) {
        showEps[x.series] = { next: x.next, n: n, eps: r.Items || [], at: Date.now() };
      }, function () {});
    }));
    return Promise.all([p1, p2]).then(function () { renderShows(); feedCopies(); });
  }
  function showList(x) { var c = showEps[x.series]; return c && c.next === x.next ? c.eps.slice(0, aheadN()) : []; }
  function feedCopies() {
    var lc = window.__wpLocalCopy;
    if (lc && lc.setRoomList) lc.setRoomList(aheadN() ? downloadPlan(roomShows().map(showList), aheadN()) : []);
  }
  function toggleShows(force) {
    var el = $('wp-shows'), open = force === undefined ? el.hidden : force;
    el.hidden = !open;
    if (open) { $('wp-results').hidden = true; refreshShows(); }
  }
  function mkIconBtn(icon, title, fn, cls) {
    var b = mkBtn('', title, fn);
    b.className = 'wp-icon' + (cls ? ' ' + cls : '');
    b.setAttribute('aria-label', title);
    b.innerHTML = '<span class="material-icons">' + icon + '</span>';
    return b;
  }
  function mkBtn(text, title, fn) {
    var b = document.createElement('button');
    b.type = 'button'; b.textContent = text; b.title = title;
    b.addEventListener('click', function (e) { e.stopPropagation(); fn(); });
    return b;
  }
  function renderShows() {
    var box = $('wp-showlist'), list = roomShows(), lc = window.__wpLocalCopy;
    $('wp-showsbtn').textContent = list.length ? 'Shows (' + list.length + ')' : 'Shows';
    if ($('wp-shows').hidden) return;
    box.innerHTML = '';
    if (!list.length) {
      var e = document.createElement('div'); e.id = 'wp-upempty';
      e.textContent = 'No shows yet: Edit room adds them (or + Show in the search). Every browser here downloads the next episodes of each.';
      box.appendChild(e);
      return;
    }
    list.forEach(function (x, i) {
      var info = showInfo[x.series], eps = showList(x), row = document.createElement('div');
      row.className = 'wp-show';
      var h = document.createElement('div'); h.className = 'wp-show-h';
      var name = document.createElement('b'); name.textContent = info ? info.Name : '…'; h.appendChild(name);
      if (x.next) h.appendChild(mkIconBtn('play_arrow', 'Play the next episode for the room', function () { toggleShows(false); startItem(x.next, true); }, 'wp-play'));
      row.appendChild(h);
      var n = document.createElement('div'); n.className = 'wp-show-n';
      var lbl = document.createElement('span');
      lbl.textContent = x.next ? 'Next: ' + (eps[0] ? epLabel(eps[0]) : '…') : 'All watched';
      n.appendChild(lbl);
      row.appendChild(n);
      if (eps.length && lc && lc.status) {
        var d = document.createElement('div'); d.className = 'wp-eps';
        eps.forEach(function (ep) {
          var st = lc.status(ep.Id), b = document.createElement('span');
          b.className = 'wp-badge-dl' + (st.state === 'done' ? ' wp-done' : '');
          b.textContent = 'E' + (ep.IndexNumber || '?') + ' ' + copyBadge(st);
          b.title = epLabel(ep) + ' — ' + (st.state === 'done' ? 'downloaded here' : st.state === 'downloading' ? 'downloading' : st.state === 'partial' ? 'partly downloaded' : 'not downloaded yet');
          d.appendChild(b);
        });
        row.appendChild(d);
      }
      box.appendChild(row);
    });
  }

  // -- the room editor (Create a room on the homepage, Edit room in a room): a name, and the shows
  // with where each starts (season and episode; the default is the adder's Jellyfin Next Up) --
  function makeEditor(box, init, opt) {
    box.innerHTML = '';
    var name = document.createElement('input');
    name.type = 'text'; name.className = 'wp-ed-name'; name.maxLength = 60; name.value = init.name || '';
    name.placeholder = 'Room name, e.g. Friday Movie Night (a named room stays until someone deletes it)';
    var list = document.createElement('div'), rows = [];
    var find = document.createElement('div'); find.className = 'wp-ed-find';
    var q = document.createElement('input'); q.type = 'search'; q.placeholder = 'Add a show…'; q.autocomplete = 'off';
    var res = document.createElement('div'); res.className = 'wp-ed-res'; res.hidden = true;
    find.appendChild(q); find.appendChild(res);
    var access = opt.access ? accessPicker(init) : null;
    var foot = document.createElement('div'); foot.className = 'wp-ed-foot';
    if (opt.onDelete) { var del = mkBtn('Delete room', 'Delete it for everyone: its chat, shows and place go too', opt.onDelete); del.className = 'wp-danger'; foot.appendChild(del); }
    if (opt.onCancel) foot.appendChild(mkBtn('Cancel', '', opt.onCancel));
    var save = mkBtn(opt.action, '', function () {
      save.disabled = true;
      var v = { name: name.value.trim(), shows: rows.map(function (r) { return { series: r.series, next: r.next || null }; }) };
      if (access) { var a = access.get(); v.access = a.access; v.allowed = a.allowed; }
      Promise.resolve(opt.onSave(v))
        .then(function () { save.disabled = false; }, function (e) { save.disabled = false; window.alert('Couldn\'t save: ' + (e && e.message || e)); });
    });
    save.className = 'wp-primary';
    foot.appendChild(save);
    [name, list, find].concat(access ? [access.el] : [], [foot]).forEach(function (el) { box.appendChild(el); });
    function addRow(series, next, info) {
      if (rows.some(function (r) { return r.series === series; })) return;
      var r = { series: series, next: next }, el = document.createElement('div');
      el.className = 'wp-ed-row';
      var nm = document.createElement('b'), season = document.createElement('select'), ep = document.createElement('select');
      nm.textContent = info ? info.Name : '…';
      var up = mkIconBtn('arrow_upward', 'Earlier in the list (its episodes download first)', function () {
        var k = rows.indexOf(r); if (k > 0) { rows.splice(k, 1); rows.splice(k - 1, 0, r); list.insertBefore(el, rows[k].el); }
      });
      var rm = mkIconBtn('close', 'Take it off', function () { rows.splice(rows.indexOf(r), 1); list.removeChild(el); });
      [nm, season, ep, up, rm].forEach(function (x) { el.appendChild(x); });
      r.el = el; rows.push(r); list.appendChild(el);
      if (!info) jf('/Users/' + A.user + '/Items/' + series).then(function (it) { nm.textContent = it.Name; }, function () {});
      function episodes(seasonId, want) {
        ep.innerHTML = '';
        return jf('/Shows/' + series + '/Episodes?userId=' + A.user + '&seasonId=' + seasonId + '&fields=').then(function (j) {
          var eps = j.Items || [], pick = want || ((eps.filter(function (e) { return !(e.UserData && e.UserData.Played); })[0] || eps[0] || {}).Id);
          eps.forEach(function (e) {
            ep.appendChild(new Option('E' + (e.IndexNumber || '?') + ' ' + (e.Name || '') + (e.UserData && e.UserData.Played ? ' ✓' : ''), e.Id, false, e.Id === pick));
          });
          r.next = pick || null;
        });
      }
      jf('/Shows/' + series + '/Seasons?userId=' + A.user).then(function (j) {
        var seasons = j.Items || [];
        seasons.forEach(function (x) { season.appendChild(new Option(x.Name || ('Season ' + x.IndexNumber), x.Id)); });
        return (r.next ? jf('/Users/' + A.user + '/Items/' + r.next).then(function (it) { return it.SeasonId; }, function () { return null; }) : Promise.resolve(null))
          .then(function (sid) {
            sid = sid || (seasons[0] && seasons[0].Id);
            if (!sid) return;
            season.value = sid;
            return episodes(sid, r.next);
          });
      }, function () {});
      season.addEventListener('change', function () { episodes(season.value, null); });
      ep.addEventListener('change', function () { r.next = ep.value; });
    }
    (init.shows || []).forEach(function (x) { addRow(x.series, x.next, showInfo[x.series]); });
    var t = null;
    q.addEventListener('input', function () {
      clearTimeout(t);
      var term = q.value.trim();
      if (term.length < 2) { res.hidden = true; return; }
      t = setTimeout(function () {
        jf('/Items?userId=' + A.user + '&searchTerm=' + encodeURIComponent(term) + '&IncludeItemTypes=Series&Recursive=true&Limit=10&Fields=ProductionYear').then(function (j) {
          res.innerHTML = '';
          (j.Items || []).forEach(function (it) {
            res.appendChild(mkBtn(it.Name + (it.ProductionYear ? '  (' + it.ProductionYear + ')' : ''), 'Add it, starting at your Jellyfin Next Up', function () {
              res.hidden = true; q.value = '';
              myNextUp(it.Id).then(function (n) { addRow(it.Id, n, it); }, function () { addRow(it.Id, null, it); });
            }));
          });
          res.hidden = !(j.Items || []).length;
        }, function () {});
      }, 250);
    });
  }
  // Who can join (the room's creator only, user 10-31): anyone signed in, or only the people ticked.
  // The names are Jellyfin's accounts (its full list needs an admin's sign-in; else the users shown on
  // Jellyfin's sign-in screen), plus any typed in.
  function accessPicker(init) {
    var el = document.createElement('div'), list = init.access === 'list', ticked = {};
    (init.allowed || []).forEach(function (n) { ticked[n] = true; });
    el.className = 'wp-ed-access';
    el.innerHTML = '<b>Who can join</b>';
    var mk = function (val, text) {
      var l = document.createElement('label'), r = document.createElement('input');
      r.type = 'radio'; r.name = 'wp-acc-' + Math.random().toString(36).slice(2, 7); r.value = val; r.checked = (val === 'list') === list;
      l.appendChild(r); l.appendChild(document.createTextNode(' ' + text));
      return { l: l, r: r };
    };
    var any = mk('anyone', 'Anyone signed in'), only = mk('list', 'Only these people:');
    only.r.name = any.r.name;
    var people = document.createElement('div'); people.className = 'wp-ed-people';
    var add = document.createElement('input'); add.type = 'text'; add.className = 'wp-ed-addp';
    add.placeholder = 'Someone else? Their Jellyfin user name, then Enter';
    var note = document.createElement('div'); note.className = 'wp-ed-note';
    note.textContent = 'You can always join. A room needs a name to keep a guest list.';
    [any.l, only.l, people, add, note].forEach(function (x) { el.appendChild(x); });
    function person(n, on) {
      if (n === A.name || people.querySelector('input[value="' + n.replace(/"/g, '') + '"]')) return;
      var l = document.createElement('label'), c = document.createElement('input');
      c.type = 'checkbox'; c.value = n; c.checked = !!on;
      l.appendChild(c); l.appendChild(document.createTextNode(' ' + n));
      people.appendChild(l);
    }
    function shown() { people.hidden = add.hidden = !only.r.checked; }
    any.r.addEventListener('change', shown); only.r.addEventListener('change', shown);
    add.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var n = add.value.trim(); if (n) person(n, true); add.value = '';
    });
    jf('/Users').then(null, function () { return jf('/Users/Public'); }).then(function (users) {
      (users || []).map(function (u) { return u.Name; }).sort().forEach(function (n) { person(n, ticked[n]); });
      Object.keys(ticked).forEach(function (n) { person(n, true); });      // (typed in before: not in Jellyfin's list)
    }, function () { Object.keys(ticked).forEach(function (n) { person(n, true); }); });
    shown();
    return { el: el, get: function () {
      if (!only.r.checked) return { access: 'anyone', allowed: [] };
      return { access: 'list', allowed: Array.prototype.filter.call(people.querySelectorAll('input'), function (c) { return c.checked; }).map(function (c) { return c.value; }) };
    } };
  }
  function roomsApi(method, path, body) {
    var h = { 'X-Jellyfin-Token': A.token };
    if (body) h['Content-Type'] = 'application/json';
    return fetch(BASE + path, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }).then(function (r) {
      if (r.status === 401) throw err('auth', 'not signed in');
      if (!r.ok) throw err('http', path + ' ' + r.status);
      return r.status === 204 ? null : r.json();
    });
  }
  function renderRoomName() {
    var n = roomMeta && roomMeta.name ? roomMeta.name : '';
    $('wp-roomname').textContent = n;
    if (n) document.title = n + ' · ' + appName;
  }
  function closeEdit() { $('wp-edit').hidden = true; $('wp-editor').innerHTML = ''; }
  function openEdit() {
    toggleShows(false);
    $('wp-edit').hidden = false;
    var mine = !roomMeta.by || roomMeta.by === me;     // its creator (or nobody's: an unnamed room)
    makeEditor($('wp-editor'), { name: roomMeta.name || '', shows: roomShows(), access: roomMeta.access, allowed: roomMeta.allowed }, {
      action: 'Save', onCancel: closeEdit, access: mine,
      onDelete: !mine ? null : function () {
        if (!window.confirm('Delete this room for everyone? Its chat, shows and place go too.')) return;
        roomsApi('DELETE', '/rooms/' + roomId).then(function () { location.href = BASE + '/'; }, function (e) { window.alert('Couldn\'t delete it: ' + e.message); });
      },
      onSave: function (v) {
        // one frame: the name, the shows and who can join land together or not at all
        var meta = { type: 'room-meta', name: v.name, shows: v.shows };
        if (mine) { meta.access = v.access; meta.allowed = v.allowed; }
        send(meta);
        closeEdit();
      }
    });
  }

  // -- the homepage (watchparty's own address, no room in it): join a room, or create one --
  var homeItems = {};
  function startHome() {
    document.body.classList.add('wp-home-mode');
    $('wp-home').hidden = false;
    document.title = appName;
    $('wp-home-signout').addEventListener('click', signOut);
    $('wp-joinform').addEventListener('submit', function (e) {
      e.preventDefault();
      var id = roomIdFromLink($('wp-joinlink').value);
      if (id) location.href = BASE + '/room/' + id; else $('wp-joinlink').value = '';
    });
    makeEditor($('wp-create'), { name: '', shows: [] }, {
      action: 'Create room', access: true,
      onSave: function (v) { return roomsApi('POST', '/rooms', v).then(function (r) { location.href = BASE + '/room/' + r.id; }); }
    });
    var gone = new URLSearchParams(location.search).get('deleted');
    if (gone !== null) {
      var note = document.createElement('p'); note.className = 'wp-dim';
      note.textContent = 'The room you were in was deleted' + (gone ? ' by ' + gone : '') + '.';
      $('wp-roomlist').parentNode.insertBefore(note, $('wp-roomlist'));
    }
    loadRooms();
    setInterval(loadRooms, 15000);
  }
  function loadRooms() {
    roomsApi('GET', '/rooms.json').then(function (j) {
      var rooms = j.rooms || [], need = {};
      rooms.forEach(function (c) {
        if (c.item && !homeItems[c.item]) need[c.item] = 1;
        c.shows.forEach(function (x) { if (!homeItems[x.series]) need[x.series] = 1; });
      });
      var ids = Object.keys(need);
      return (ids.length ? jf('/Items?userId=' + A.user + '&Ids=' + ids.join(',')).then(function (r) {
        (r.Items || []).forEach(function (it) { homeItems[it.Id] = it; });
      }, function () {}) : Promise.resolve()).then(function () { renderRooms(rooms); });
    }).catch(function (e) {
      if (e.code === 'auth') { setPref('wp_room_auth', null); location.reload(); return; }
      $('wp-roomlist').textContent = 'Can\'t load the rooms right now.';
    });
  }
  function renderRooms(rooms) {
    var box = $('wp-roomlist'), now = Date.now() / 1000;
    box.innerHTML = '';
    if (!rooms.length) { box.innerHTML = '<p class="wp-dim">No rooms yet: create one.</p>'; return; }
    rooms.forEach(function (c) {
      var card = document.createElement('div'), b = document.createElement('div'), t = document.createElement('b'), l1 = document.createElement('span');
      card.className = 'wp-card'; b.className = 'wp-card-b';
      if (c.access === 'list') {
        var lock = document.createElement('span'); lock.className = 'material-icons'; lock.textContent = 'lock';
        t.appendChild(lock);
        t.title = 'Invite-only: ' + [c.by].concat(c.allowed).join(', ');
      }
      t.appendChild(document.createTextNode(c.name || 'Unnamed room'));
      l1.textContent = cardLine(c, homeItems, now);
      if (c.people.length) l1.classList.add('wp-live');
      b.appendChild(t); b.appendChild(l1);
      if (c.shows.length) {
        var l2 = document.createElement('span');
        l2.textContent = c.shows.map(function (x) { return homeItems[x.series] ? homeItems[x.series].Name : '…'; }).join(' · ');
        b.appendChild(l2);
      }
      card.appendChild(b);
      var join = mkBtn('Join', 'Go into ' + (c.name || 'this room'), function () { location.href = BASE + '/room/' + c.id; });
      join.className = c.people.length ? 'wp-primary' : '';
      card.appendChild(join);
      box.appendChild(card);
    });
  }

  // -- the player --
  function measureBitrate() {
    var forced = +pref('wp_room_bitrate', 0);
    if (forced > 0) return Promise.resolve(bitrate = forced);
    if (bitrate) return Promise.resolve(bitrate);
    var t0 = performance.now(), size = 2000000;
    return fetch(JF + '/Playback/BitrateTest?size=' + size, { headers: { Authorization: authHeader() }, cache: 'no-store' })
      .then(function (r) { return r.arrayBuffer(); }).then(function (b) {
        var s = (performance.now() - t0) / 1000, bps = b.byteLength * 8 / Math.max(0.05, s);
        return (bitrate = Math.round(clamp(bps * 0.7, 1.5e6, 1e9)));      // jellyfin-web's 0.7 headroom
      }, function () { return (bitrate = 1e9); });
  }
  function stopItem() {
    clearTimeout(playTimer);
    if (!P) return;
    var p = P; P = null;
    if (p.reported) report('Stopped', p);
    clearInterval(p.progress);
    dropSubs(p);
    if (p.hls) { try { p.hls.destroy(); } catch (e) {} }
    try { p.v.removeAttribute('src'); p.v.load(); } catch (e) {}
    if (p.v.parentNode) p.v.parentNode.removeChild(p.v);
  }
  // o: {audio, sub, start, h264, burn}: tracks the room asked for, where to start, and the fallbacks
  function loadItem(id, o) {
    o = o || {};
    stopItem();
    sentReadyRev = -1; sentEndedRev = -1; waitOn = false; seeking = false;
    P = { item: id, loading: true, meta: false, kind: 'hls', audioPick: o.audio, subPick: o.sub, h264: !!o.h264, burn: o.burn };
    msg('Loading…');
    var me0 = P;
    Promise.all([jf('/Users/' + A.user + '/Items/' + id), measureBitrate()]).then(function (r) {
      if (P !== me0) return;
      var it = r[0];
      P.info = it;
      var show = it.SeriesId || it.Id;
      P.show = show;
      if (P.audioPick == null && pref('wp_room_audio_' + show, '') !== '') P.audioPick = o.audio = +pref('wp_room_audio_' + show, '');
      if (P.subPick == null && pref('wp_room_sub_' + show, '') !== '') P.subPick = +pref('wp_room_sub_' + show, '');
      P.duration = (it.RunTimeTicks || 0) / 1e7;
      $('wp-title').textContent = itemTitle(it);
      if (it.Type === 'Episode' && it.SeriesId) advanceShow(it.SeriesId, it.Id, 0);   // a listed show is up to this one now
      if (noteWaiting && noteWaiting.item === id) { chatLine(timelineNote(noteWaiting, me, itemTitle(it)).text); noteWaiting = null; }
      document.title = it.Name + ' · ' + appName;
      var v = document.createElement('video');
      var body = { UserId: A.user, DeviceProfile: roomProfile(probeCan(v), P.h264, r[1]), MaxStreamingBitrate: r[1],
                   AutoOpenLiveStream: true, EnableDirectPlay: true, EnableDirectStream: true, EnableTranscoding: true };
      if (o.audio != null && o.audio >= 0) body.AudioStreamIndex = o.audio;
      if (o.burn != null) body.SubtitleStreamIndex = o.burn;
      return jf('/Items/' + id + '/PlaybackInfo', { method: 'POST', body: body }).then(function (pi) {
        if (P !== me0) return;
        var ms = pi.MediaSources && pi.MediaSources[0];
        if (!ms) throw err('nosource', 'no way to play this item');
        // a non-default sound track can't be picked on a direct-play <video>: ask again without it
        var defA = ms.DefaultAudioStreamIndex;
        if (ms.SupportsDirectPlay && o.audio != null && o.audio >= 0 && defA != null && o.audio !== defA && !o.noDirect) {
          o.noDirect = true; body.EnableDirectPlay = false;
          return jf('/Items/' + id + '/PlaybackInfo', { method: 'POST', body: body }).then(function (pi2) { return begin(pi2, v); });
        }
        return begin(pi, v);
      });
    }).catch(function (e) {
      if (P !== me0) return;
      if (e.code === 'auth') { setPref('wp_room_auth', null); location.reload(); return; }
      playerFailed('Can\'t play this here: ' + (e.message || e) + '.');
    });

    function begin(pi, v) {
      if (P !== me0) return;
      var ms = pi.MediaSources[0];
      P.ms = ms; P.psid = pi.PlaySessionId; P.v = v;
      v.playsInline = true; v.preload = 'auto';
      $('wp-video').appendChild(v);
      wireVideo(v);
      // a complete party copy of it here plays from disk (not with a burned-in subtitle or another
      // sound track than the copy's: those stream)
      var lc = window.__wpLocalCopy, copyOk = lc && lc.copyUrlFor && !o.noCopy && o.burn == null &&
        (o.audio == null || o.audio === ms.DefaultAudioStreamIndex);
      return (copyOk ? lc.copyUrlFor(id) : Promise.resolve(null)).then(function (url) {
        if (P !== me0) return;
        if (url) {
          P.kind = 'file'; P.method = 'DirectPlay'; P.copy = true;
          v.src = url;
          var tag = document.createElement('span'); tag.id = 'wp-copytag'; tag.textContent = '· your copy';
          $('wp-title').appendChild(tag);
          fillTracks(); P.loading = false; setMediaSession();
          return;
        }
        stream();
      });
    }
    function stream() {
      var ms = P.ms, v = P.v, pi = { PlaySessionId: P.psid }, startAt = o.start || 0;
      if (ms.SupportsDirectPlay && !o.noDirect && o.burn == null) {
        P.kind = 'file'; P.method = 'DirectPlay';
        v.src = JF + '/Videos/' + id + '/stream?static=true&mediaSourceId=' + encodeURIComponent(ms.Id) + '&deviceId=' + encodeURIComponent(deviceId()) +
          '&api_key=' + A.token + '&PlaySessionId=' + encodeURIComponent(pi.PlaySessionId) + (ms.ETag ? '&Tag=' + ms.ETag : '');
      } else if (ms.TranscodingUrl) {
        P.kind = 'hls'; P.method = ms.SupportsDirectStream ? 'DirectStream' : 'Transcode';
        loadScriptOnce('hls.min.js').then(function () {
          if (P !== me0) return;
          // the deep buffer jellyfin-web has with the ops repo's patch (600 s; the byte cap above
          // Chrome's MSE quota): a stall-proof bank, and what downloads alongside the stream judge by
          var hls = P.hls = new window.Hls({ startPosition: startAt, maxBufferLength: 600, maxMaxBufferLength: 600,
                                             maxBufferSize: 200e6, backBufferLength: 90 });
          var abr = P.abr = { tp: [], frags: [] };
          hls.on(window.Hls.Events.FRAG_LOADED, function (_, d) {
            try {
              var stt = d.frag.stats, dt = (stt.loading.end - stt.loading.start) / 1000, bytes = stt.loaded || stt.total;
              var shared = false; try { shared = !!(window.__wpLcShare && window.__wpLcShare()); } catch (e) {}
              if (dt > 0 && bytes > 0) { abr.tp.push({ t: Date.now() / 1000, bps: bytes * 8 / dt, shared: shared }); if (abr.tp.length > 400) abr.tp.shift(); }
            } catch (e) {}
          });
          hls.on(window.Hls.Events.FRAG_BUFFERED, function (_, d) {
            try { abr.frags.push({ bytes: d.frag.stats.total, dur: d.frag.duration }); if (abr.frags.length > 60) abr.frags.shift(); } catch (e) {}
          });
          var recovered = 0;
          hls.on(window.Hls.Events.ERROR, function (_, d) {
            if (!d.fatal || P !== me0) return;
            // the browser refused this stream's video (HEVC in fMP4): the same item again as H.264
            if (d.details === 'bufferAppendError' && !P.h264) { loadItem(id, { audio: P.audioPick, sub: P.subPick, start: curPos(), h264: true }); return; }
            if (d.type === window.Hls.ErrorTypes.NETWORK_ERROR && recovered++ < 5) { hls.startLoad(); return; }
            if (d.type === window.Hls.ErrorTypes.MEDIA_ERROR && recovered++ < 3) { hls.recoverMediaError(); return; }
            playerFailed('Playback failed (' + d.details + ').');
          });
          hls.loadSource(abs(ms.TranscodingUrl));
          hls.attachMedia(v);
        });
      } else throw err('nosource', 'Jellyfin offered no way to play it in this browser');
      fillTracks();
      P.loading = false;
      setMediaSession();
    }
  }
  function wireVideo(v) {
    v.addEventListener('loadedmetadata', function () {
      if (!P || P.v !== v) return;
      P.meta = true;
      msg('');
      setSub(currentSub());
      if (!P.reported) { P.reported = true; report('Playing'); P.progress = setInterval(function () { report('Progress'); }, 10000); }
      apply();
    });
    v.addEventListener('seeked', function () { seeking = false; checkReady(); });
    v.addEventListener('canplay', checkReady);
    v.addEventListener('progress', checkReady);
    // a stall that lasts: the room waits for us (no cap; spec §10 Q4)
    v.addEventListener('waiting', function () {
      clearTimeout(waitTimer);
      waitTimer = setTimeout(function () {
        if (!P || P.v !== v || !TL || TL.phase !== 'playing' || sNow() < TL.at || v.readyState >= 3 || waitOn) return;
        if (nearEnd()) { sendEnded(); return; }       // stuck at the very end: that's the end, not buffering
        waitOn = true;
        send({ type: 'tl-wait', rev: TL.rev, on: true });
      }, 1000);
    });
    v.addEventListener('ended', function () { if (P && P.v === v) sendEnded(); });
    v.addEventListener('error', function () { if (P && P.v === v && !P.hls) playerFailed('Playback failed (error ' + (v.error && v.error.code) + ').'); });
    v.addEventListener('click', togglePlay);
    v.addEventListener('dblclick', toggleFullscreen);
  }
  // Jellyfin's session: Continue Watching / Played, and Stopped ends the transcode at once.
  function report(kind, p) {
    p = p || P;
    if (!p || !p.ms) return;
    var v = p.v, body = { ItemId: p.item, MediaSourceId: p.ms.Id, PlaySessionId: p.psid, PlayMethod: p.method,
                          PositionTicks: Math.round(((v && v.currentTime) || 0) * 1e7), IsPaused: !v || v.paused, CanSeek: true,
                          AudioStreamIndex: p.audioPick != null ? p.audioPick : p.ms.DefaultAudioStreamIndex,
                          SubtitleStreamIndex: p.subNow != null ? p.subNow : -1 };
    jf('/Sessions/Playing' + (kind === 'Playing' ? '' : '/' + kind), { method: 'POST', body: body, keepalive: kind === 'Stopped' }).catch(function () {});
  }

  // -- tracks --
  function streams(type) { return P && P.ms ? (P.ms.MediaStreams || []).filter(function (s) { return s.Type === type; }) : []; }
  function currentSub() {
    if (P.subPick != null && (P.subPick === -1 || streams('Subtitle').some(function (x) { return x.Index === P.subPick; }))) return P.subPick;
    var d = P.ms.DefaultSubtitleStreamIndex;
    return d == null ? -1 : d;
  }
  function fillTracks() {
    var a = $('wp-audio'), s = $('wp-sub');
    a.innerHTML = ''; s.innerHTML = '';
    var cur = P.audioPick != null ? P.audioPick : P.ms.DefaultAudioStreamIndex;
    streams('Audio').forEach(function (x) { a.appendChild(new Option(x.DisplayTitle || x.Language || ('Track ' + x.Index), x.Index, false, x.Index === cur)); });
    s.appendChild(new Option('Off', -1));
    var sc = currentSub();
    streams('Subtitle').forEach(function (x) {
      var kind = subtitleKind(x.Codec);
      if (!kind) return;
      s.appendChild(new Option((x.DisplayTitle || x.Language || ('Track ' + x.Index)) + (kind === 'burn' ? ' (burned in)' : ''), x.Index, false, x.Index === sc));
    });
    s.value = String(sc);
  }
  function dropSubs(p) {
    p = p || P;
    if (!p) return;
    if (p.octo) { try { p.octo.dispose(); } catch (e) {} p.octo = null; }
    if (p.pgs) { try { p.pgs.dispose(); } catch (e) {} p.pgs = null; }
    p.cues = null;
    $('wp-textsubs').textContent = '';
  }
  function subOffset() { return P && suboffsets[P.item] ? suboffsets[P.item] : 0; }
  function setSub(index) {
    if (!P || !P.ms) return;
    dropSubs();
    P.subNow = index;
    var s = streams('Subtitle').filter(function (x) { return x.Index === index; })[0];
    $('wp-off').hidden = !s;                     // the room's subtitle timing: only with a subtitle on
    if (!s) return;
    var kind = subtitleKind(s.Codec), p = P, off = subOffset();
    if (kind === 'burn') {
      if (P.burn !== index) loadItem(P.item, { audio: P.audioPick, sub: index, start: curPos(), h264: P.h264, burn: index });
      return;
    }
    if (P.burn != null) { loadItem(P.item, { audio: P.audioPick, sub: index, start: curPos(), h264: P.h264 }); return; }
    if (!s.DeliveryUrl) return;
    var url = withKey(s.DeliveryUrl);
    if (kind === 'text') {
      fetch(url).then(function (r) { return r.text(); }).then(function (t) { if (P === p && p.subNow === index) p.cues = parseVtt(t); });
    } else if (kind === 'ass') {
      loadScriptOnce('subtitles-octopus.js').then(function () {
        if (P !== p || p.subNow !== index) return;
        var fonts = (p.ms.MediaAttachments || []).filter(function (a) { return /font|ttf|otf/i.test((a.MimeType || '') + (a.FileName || '')); })
          .map(function (a) { return withKey(a.DeliveryUrl); });
        var here = location.origin + BASE;
        p.octo = new window.SubtitlesOctopus({ video: p.v, subUrl: url, fonts: fonts, fallbackFont: here + '/libass-default.woff2',
          workerUrl: here + '/subtitles-octopus-worker.js', legacyWorkerUrl: here + '/subtitles-octopus-worker.js', timeOffset: off,
          onError: function () { msg('These subtitles failed to load.'); } });
      });
    } else if (kind === 'pgs') {
      import(location.origin + BASE + '/libpgs.js').then(function (m) {
        if (P !== p || p.subNow !== index) return;
        p.pgs = new m.PgsRenderer({ video: p.v, subUrl: url, workerUrl: location.origin + BASE + '/libpgs.worker.js', timeOffset: off, aspectRatio: 'contain' });
      });
    }
  }
  function applyOffset() {
    var off = subOffset();
    $('wp-offv').textContent = (off > 0 ? '+' : '') + off.toFixed(1) + ' s';
    if (!P) return;
    if (P.octo) P.octo.timeOffset = off;
    if (P.pgs) P.pgs.timeOffset = off;
  }
  function drawTextSubs() {
    if (P && P.cues && P.v) {
      var t = cuesAt(P.cues, P.v.currentTime + subOffset()), el = $('wp-textsubs');
      if (el.textContent !== t) el.textContent = t;
    }
    requestAnimationFrame(drawTextSubs);
  }

  // -- the bar --
  var dragging = false;
  function renderBar() {
    var dur = (P && P.duration) || 0, pos = P && P.v && P.meta ? P.v.currentTime : (TL ? TL.pos : 0);
    var ppi = $('wp-pp').firstChild, pp = TL && (TL.phase === 'playing' || TL.phase === 'starting') ? 'pause' : 'play_arrow';
    if (ppi.textContent !== pp) ppi.textContent = pp;
    $('wp-time').textContent = fmtTime(pos) + ' / ' + fmtTime(dur);
    if (!dragging && dur) $('wp-seek').value = String(Math.round(1000 * pos / dur));
    applyOffset();
  }
  function toggleFullscreen() {
    var el = document.documentElement;        // the whole page: the chat and the call stay with the movie
    if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen();
  }
  function setMediaSession() {
    if (!('mediaSession' in navigator) || !P || !P.info) return;
    try {
      navigator.mediaSession.metadata = new window.MediaMetadata({ title: P.info.Name, artist: P.info.SeriesName || '' });
      navigator.mediaSession.setActionHandler('play', togglePlay);
      navigator.mediaSession.setActionHandler('pause', togglePlay);
      navigator.mediaSession.setActionHandler('seekbackward', function () { seekRoom(curPos() - 10); });
      navigator.mediaSession.setActionHandler('seekforward', function () { seekRoom(curPos() + 10); });
    } catch (e) {}
  }
  function wireUi() {
    $('wp-pp').addEventListener('click', togglePlay);
    $('wp-fs').addEventListener('click', toggleFullscreen);
    $('wp-off').hidden = true;
    $('wp-avbtn').addEventListener('click', function (e) { e.stopPropagation(); $('wp-avpop').hidden = !$('wp-avpop').hidden; wake(); });
    document.addEventListener('click', function (e) {          // a click elsewhere closes the popover
      if (!$('wp-avpop').hidden && !$('wp-avwrap').contains(e.target)) $('wp-avpop').hidden = true;
    });
    // fullscreen is the whole page: the bars lie over the picture and go after IDLE_MS without the mouse
    var IDLE_MS = 3000, idleT = null;
    function wake() {
      document.body.classList.remove('wp-idle');
      clearTimeout(idleT);
      if (!document.body.classList.contains('wp-fs')) return;
      idleT = setTimeout(function () {
        var busy = !$('wp-avpop').hidden || !$('wp-shows').hidden || !$('wp-results').hidden ||
          /INPUT|SELECT|TEXTAREA/.test((document.activeElement && document.activeElement.tagName) || '');
        if (busy) wake(); else document.body.classList.add('wp-idle');
      }, IDLE_MS);
    }
    ['mousemove', 'mousedown', 'keydown', 'touchstart'].forEach(function (k) { document.addEventListener(k, wake, true); });
    document.addEventListener('fullscreenchange', function () {
      var fs = !!document.fullscreenElement;
      document.body.classList.toggle('wp-fs', fs);
      $('wp-fs').firstChild.textContent = fs ? 'fullscreen_exit' : 'fullscreen';
      wake();
    });
    var seek = $('wp-seek');
    seek.addEventListener('input', function () {
      dragging = true;
      if (P && P.duration) $('wp-time').textContent = fmtTime(P.duration * seek.value / 1000) + ' / ' + fmtTime(P.duration);
    });
    seek.addEventListener('change', function () { dragging = false; if (P && P.duration) seekRoom(P.duration * seek.value / 1000); });
    $('wp-audio').addEventListener('change', function () {
      if (!P) return;
      setPref('wp_room_audio_' + P.show, this.value);
      loadItem(P.item, { audio: +this.value, sub: P.subPick, start: curPos(), h264: P.h264 });
    });
    $('wp-sub').addEventListener('change', function () {
      if (!P) return;
      P.subPick = +this.value;
      setPref('wp_room_sub_' + P.show, this.value);     // the next episode of the show starts with it
      setSub(+this.value);
    });
    Array.prototype.forEach.call($('wp-off').querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () {
        if (!P) return;
        send({ type: 'suboffset', item: P.item, s: Math.round((subOffset() + +b.getAttribute('data-d')) * 100) / 100 });
      });
    });
    var q = $('wp-quality'), cur = pref('wp_room_bitrate', '0');
    [['0', 'Auto'], ['40000000', '40 Mbps'], ['20000000', '20 Mbps'], ['10000000', '10 Mbps'], ['8000000', '8 Mbps'],
     ['6000000', '6 Mbps'], ['4000000', '4 Mbps'], ['3000000', '3 Mbps'], ['2000000', '2 Mbps']].forEach(function (o) {
      q.appendChild(new Option(o[1], o[0], false, o[0] === cur));
    });
    q.addEventListener('change', function () {
      setPref('wp_room_bitrate', q.value === '0' ? null : q.value);
      bitrate = null;
      if (P) loadItem(P.item, { audio: P.audioPick, sub: P.subPick, start: curPos(), h264: P.h264, burn: P.burn });
    });
    $('wp-copy').addEventListener('click', function () {
      var link = location.origin + BASE + '/room/' + roomId, b = this;
      (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function () {
        b.firstChild.textContent = 'check'; b.classList.add('wp-done'); b.title = 'Copied';
        setTimeout(function () { b.firstChild.textContent = 'link'; b.classList.remove('wp-done'); b.title = 'Copy this room\'s link'; }, 1500);
      }, function () { window.prompt('Room link:', link); });
    });
    $('wp-signout').addEventListener('click', signOut);
    $('wp-showsbtn').addEventListener('click', function () { toggleShows(); });
    $('wp-editbtn').addEventListener('click', openEdit);
    $('wp-homelink').href = BASE + '/';
    var ah = $('wp-ahead');
    [0, 1, 2, 3, 4, 5].forEach(function (n) { ah.appendChild(new Option(n ? String(n) : 'Off', String(n), false, n === aheadN())); });
    ah.addEventListener('change', function () { setPref('wp_lc_ahead', ah.value); refreshShows(); });
    $('wp-copies').addEventListener('click', function () { if (window.__wpLocalCopy) window.__wpLocalCopy.open(); });
    setInterval(function () { if (!$('wp-shows').hidden) renderShows(); }, 2000);     // the badges move
    var share = $('wp-share');
    share.checked = pref('wp_lc_stream_share', 'off') === 'on';
    share.addEventListener('change', function () { setPref('wp_lc_stream_share', share.checked ? 'on' : 'off'); });
    var dl = $('wp-dl');
    dl.addEventListener('click', function () { toggleShows(true); });
    setInterval(function () {        // this browser's download under way, in the bar
      var lc = window.__wpLocalCopy, j = lc && lc.job ? lc.job() : null, t = dlText(j);
      dl.hidden = !t;
      if (dl.textContent !== t) dl.textContent = t;
      if (j) dl.title = (j.name || 'A party copy') + (j.share ? ' — downloading alongside the stream (' + (j.mode === 'tail' ? 'it holds the rest of the episode' : 'paced') + ')' : ' — downloading') + ': ' + j.text;
    }, 1000);
    var search = $('wp-search'), results = $('wp-results'), timer = null;
    search.addEventListener('input', function () {
      clearTimeout(timer);
      var term = search.value.trim();
      if (term.length < 2) { results.hidden = true; return; }
      timer = setTimeout(function () {
        jf('/Items?userId=' + A.user + '&searchTerm=' + encodeURIComponent(term) + '&IncludeItemTypes=Series,Movie,Episode&Recursive=true&Limit=12' +
           '&Fields=ProductionYear').then(function (r) {
          results.innerHTML = '';
          (r.Items || []).forEach(function (it) {
            var row = document.createElement('div'), b = document.createElement('button');
            row.className = 'wp-res';
            b.type = 'button';
            b.textContent = it.Type === 'Episode' ? it.SeriesName + ' — S' + (it.ParentIndexNumber || 0) + 'E' + (it.IndexNumber || 0) + ' ' + it.Name
              : it.Name + (it.Type === 'Series' ? ' (show)' : '');
            var small = document.createElement('small');
            small.textContent = it.ProductionYear ? '  ' + it.ProductionYear : '';
            b.appendChild(small);
            b.title = it.Type === 'Series' ? 'Play its Next Up episode for the room' : 'Play it for the room';
            b.addEventListener('click', function () { results.hidden = true; search.value = ''; startItem(it.Id, it.Type === 'Series'); });
            row.appendChild(b);
            // a show (or an episode: the show, starting there) goes on the room's list
            if (it.Type === 'Series' || (it.Type === 'Episode' && it.SeriesId)) {
              var add = document.createElement('button');
              add.type = 'button'; add.className = 'wp-add'; add.textContent = '+ Show';
              add.title = it.Type === 'Series' ? 'Add to the room\'s shows (from your Next Up); everyone downloads the next episodes'
                : 'Add this show to the room\'s shows, starting at this episode';
              add.addEventListener('click', function () {
                results.hidden = true; search.value = '';
                addShow(it.Type === 'Series' ? it.Id : it.SeriesId, it.Type === 'Series' ? null : it.Id);
              });
              row.appendChild(add);
            }
            results.appendChild(row);
          });
          results.hidden = !(r.Items || []).length;
        }).catch(function () {});
      }, 250);
    });
    document.addEventListener('keydown', function (e) {
      if (/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || '')) return;
      if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'ArrowLeft' || e.key === 'j') seekRoom(curPos() - 10);
      else if (e.key === 'ArrowRight' || e.key === 'l') seekRoom(curPos() + 10);
      else if (e.key === 'f') toggleFullscreen();
    });
    // the browser's own pagehide only (not a synthetic one): Jellyfin hears Stopped, the transcode ends
    window.addEventListener('pagehide', function (e) {
      if (e.target !== document && typeof PageTransitionEvent === 'function' && !(e instanceof PageTransitionEvent)) return;
      if (P && P.reported) report('Stopped');
    });
  }

  var loaded = {};
  function loadScriptOnce(file) {
    if (!loaded[file]) loaded[file] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = BASE + '/' + file; s.onload = resolve; s.onerror = function () { delete loaded[file]; reject(err('load', file)); };
      document.head.appendChild(s);
    });
    return loaded[file];
  }

  // signed in: the room in the URL (or a new one for ?item=, Watch together's), else the homepage
  function afterSignIn() {
    if (roomId || new URLSearchParams(location.search).get('item')) start(); else startHome();
  }
  function start() {
    if (!roomId) {
      roomId = newRoomId();
      history.replaceState(null, '', BASE + '/room/' + roomId + location.search);
    }
    window.__wpRoom = { _debug: { tl: function () { return TL; }, shows: function () { return SHOWS; }, clock: function () { return clock; },
      player: function () { return P ? { item: P.item, kind: P.kind, method: P.method, h264: P.h264, meta: P.meta, sub: P.subNow,
                                          ass: !!P.octo, pgs: !!P.pgs, cues: P.cues ? P.cues.length : null,
                                          t: P.v && P.v.currentTime, rs: P.v && P.v.readyState, end: itemEnd() } : null; },
      sent: function () { return { ready: sentReadyRev, ended: sentEndedRev, waitOn: waitOn, failed: failed }; },
      fail: function (why) { playerFailed(why || 'Test failure.'); } } };
    // The page, for the overlay and local-copy.js (window.__wpHost; chat-overlay.js says what each
    // part is), set before either loads.
    var lastPipe = null;
    var apiClient = {              // the few ApiClient calls local-copy.js makes (jellyfin-web's in the overlay's home)
      accessToken: function () { return A && A.token; },
      getUrl: function (path) { return JF + '/' + String(path).replace(/^\//, ''); },
      getCurrentUserId: function () { return A && A.user; },
      deviceId: deviceId,
      getItem: function (uid, id) { return jf('/Users/' + uid + '/Items/' + id); },
      _currentUser: { Name: A && A.name }
    };
    window.__wpHost = {
      kind: 'room',
      group: function () { return 'room:' + roomId; },
      user: function () { return A && A.name; },
      token: function () { return A && A.token; },
      pause: function () { if (TL && (TL.phase === 'playing' || TL.phase === 'starting')) send({ type: 'tl-cmd', op: 'pause' }); },
      apiClient: function () { return apiClient; },
      nowItem: function () {
        return P && P.info ? { Id: P.item, Name: P.info.Name, ParentIndexNumber: P.info.ParentIndexNumber, IndexNumber: P.info.IndexNumber } : null;
      },
      // the stream's pipe (median of the clean samples of the last 120 s; the last such value while
      // none come in) and its content rate, bps, for local-copy.js's downloads alongside it
      stream: function () { return stream; },
      socket: openChannel                 // the overlay's socket: a channel on the room's own
    };
    var stream = {
      pipeBps: function () { var a = P && P.abr; var m = a ? median(cleanBps(a.tp, Date.now() / 1000 - 120)) : null; if (m) lastPipe = m; return lastPipe; },
      contentBps: function () {
        var fr = P && P.abr ? P.abr.frags.slice(-10) : [], by = 0, du = 0;
        for (var i = 0; i < fr.length; i++) { by += fr[i].bytes; du += fr[i].dur; }
        return du > 0 ? by * 8 / du : null;
      }
    };
    connect();
    loadScriptOnce('chat-overlay.js').catch(function () {});   // chat, call and stickers, in room mode
    // party copies (local-copy.js, room mode): the room's shows download ahead
    loadScriptOnce('local-copy.js').then(function () {
      if (window.__wpLocalCopy && window.__wpLocalCopy.onChange) window.__wpLocalCopy.onChange(function () { renderShows(); });
      feedCopies();
    }, function () {});
    setInterval(tick, 250);
    setInterval(function () { if (ws && ws.readyState === 1) clockPing(); }, 30000);
    requestAnimationFrame(drawTextSubs);
  }
  function boot() {
    roomId = roomIdFrom(location.pathname);
    wireUi();
    fetch(BASE + '/config.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (cfg) {
      JF = String(cfg.jellyfinPublicUrl || '').replace(/\/+$/, '');
      if (cfg.instanceName) { appName = cfg.instanceName; $('wp-home-title').textContent = appName; document.title = appName; }
      if (!JF) { msg('Party rooms aren\'t set up on this server yet: its admin sets the Jellyfin address in /admin.'); return; }
      if (!loadAuth()) { signIn(); return; }
      jf('/Users/Me').then(function (u) {
        A.name = u.Name; A.user = u.Id;
        afterSignIn();
      }).catch(function (e) {
        if (e.code === 'auth') { setPref('wp_room_auth', null); A = null; signIn(); }
        else msg('Can\'t reach Jellyfin at ' + JF + '. Reload to try again.');
      });
    }).catch(function () { msg('Can\'t reach the watch party server. Reload to try again.'); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
