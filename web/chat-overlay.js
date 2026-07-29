/* Jellyfin Watch Party Chat overlay. Injected into the web client. */
(function () {
  'use strict';

  var POLL_MS = 4000;

  // ---- pure helpers (exported for node tests) ----
  function pickGroupId(groups, username) {
    if (!Array.isArray(groups) || !username) return null;
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      var p = (g && g.Participants) || [];
      if (Array.isArray(p) && p.indexOf(username) !== -1) return g.GroupId;
    }
    return null;
  }
  function newMsgLabel(n) { return n + ' new message' + (n === 1 ? '' : 's') + ' ↓'; }
  function reactionView(users, me) {
    var list = Array.isArray(users) ? users : [];
    return { count: list.length, mine: list.indexOf(me) !== -1 };
  }
  function tokenizeEmotes(text, map) {
    var s = String(text == null ? '' : text);
    var parts = s.split(/(\s+)/); // keep whitespace runs as their own tokens
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var w = parts[i];
      if (w && map && Object.prototype.hasOwnProperty.call(map, w)) {
        out.push({ type: 'emote', name: w, url: map[w].url, srcset: map[w].srcset, zw: !!map[w].zw });
      } else if (w !== '') {
        out.push({ type: 'text', value: w });
      }
    }
    return out.length ? out : [{ type: 'text', value: '' }];
  }
  function filterEmotes(map, query) {
    var q = String(query == null ? '' : query).toLowerCase();
    var out = [];
    var names = map ? Object.keys(map) : [];
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      if (!q || name.toLowerCase().indexOf(q) !== -1) out.push({ name: name, url: map[name].url, srcset: map[name].srcset });
    }
    return out;
  }
  function deriveWsUrl(base) {
    var b = String(base || '').replace(/\/+$/, '');
    return b.replace(/^http/, 'ws') + '/ws';
  }
  // Old vs new emote map -> up to two system lines naming what changed. Pure: the caller
  // decides whether to print (it stays silent on first load) and handles the unread badge.
  function emoteChangeLines(oldMap, newMap, cap) {
    var o = oldMap || {}, n = newMap || {};
    var lim = (typeof cap === 'number' && cap > 0) ? cap : 6;
    function missingFrom(a, b) {          // names present in b, absent from a
      var out = [];
      Object.keys(b).forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(a, k)) out.push(k);
      });
      return out.sort();
    }
    function line(verb, names) {
      if (!names.length) return null;
      var extra = names.length - lim;
      return '— emotes ' + verb + ': ' + names.slice(0, lim).join(', ')
             + (extra > 0 ? ' (+' + extra + ' more)' : '') + ' —';
    }
    var out = [];
    var added = line('added', missingFrom(o, n));
    var removed = line('removed', missingFrom(n, o));
    if (added) out.push(added);
    if (removed) out.push(removed);
    return out;
  }
  function groupEmoteStacks(tokens) {
    var groups = [];
    var cur = null; // currently-open stack group, or null
    var list = Array.isArray(tokens) ? tokens : [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (t && t.type === 'emote') {
        if (t.zw && cur) {
          cur.overlays.push({ name: t.name, url: t.url, srcset: t.srcset });
        } else {
          cur = { type: 'stack', base: { name: t.name, url: t.url, srcset: t.srcset }, overlays: [] };
          groups.push(cur);
        }
      } else {
        var isWs = !!(t && t.type === 'text' && /^\s+$/.test(t.value));
        var next = list[i + 1];
        if (isWs && cur && next && next.type === 'emote' && next.zw) {
          continue; // absorb the gap before a stacking overlay
        }
        groups.push({ type: 'text', value: (t && t.value) || '' });
        cur = null;
      }
    }
    return groups;
  }
  function currentWord(text, caret) {
    var s = String(text == null ? '' : text);
    var c = caret == null ? s.length : caret;
    if (c < 0) c = 0;
    if (c > s.length) c = s.length;
    var start = c;
    while (start > 0 && !/\s/.test(s.charAt(start - 1))) start--;
    return { word: s.slice(start, c), start: start, end: c };
  }
  function emoteSuggestions(map, query, limit) {
    var q = String(query == null ? '' : query).toLowerCase();
    var lim = limit || 8;
    if (!map || !q) return [];
    var pre = [], sub = [];
    Object.keys(map).forEach(function (name) {
      var i = name.toLowerCase().indexOf(q);
      if (i === 0) pre.push(name);
      else if (i > 0) sub.push(name);
    });
    return pre.concat(sub).slice(0, lim).map(function (n) { return { name: n, url: map[n].url, srcset: map[n].srcset }; });
  }

  function formatPlaybackPos(seconds) {
    if (seconds == null) return null;
    var n = Number(seconds);
    if (!isFinite(n) || n < 0) return null;
    n = Math.floor(n);
    var s = n % 60, m = Math.floor(n / 60) % 60, h = Math.floor(n / 3600);
    function pad(x) { return (x < 10 ? '0' : '') + x; }
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }

  // Decides whether a local playback-sync system line should be printed, and what it says.
  // lastState: { hookedAt, lastAnnounceKind, lastAnnounceAt } — mutated by the caller, read-only here.
  function playbackEventLine(kind, pos, nowMs, lastState) {
    var ls = lastState || {};
    if (ls.hookedAt != null && nowMs - ls.hookedAt < 1500) return null;      // autoplay/setup churn
    if (kind === 'seeked' && ls.lastAnnounceAt != null &&
        (ls.lastAnnounceKind === 'pause' || ls.lastAnnounceKind === 'play') &&
        nowMs - ls.lastAnnounceAt < 300) {
      return null;                                                          // pause/play + sync-seek combo
    }
    var posStr = formatPlaybackPos(pos);
    if (posStr == null) return null;
    if (kind === 'pause') return '— paused at ' + posStr + ' —';
    if (kind === 'play') return '— resumed at ' + posStr + ' —';
    if (kind === 'seeked') return '— jumped to ' + posStr + ' —';
    return null;
  }

  function parseCommand(text) {
    var s = String(text == null ? '' : text);
    var m = s.match(/^\/(nick|nickname)(?:\s+([\s\S]*))?$/i);
    if (m) return { cmd: 'nick', arg: (m[2] || '').trim() };
    m = s.match(/^\/(colou?r)(?:\s+([\s\S]*))?$/i);
    if (m) return { cmd: 'color', arg: (m[2] || '').trim() };
    m = s.match(/^\/help(?:\s+([\s\S]*))?$/i);
    if (m) return { cmd: 'help', arg: '' };
    return null;
  }
  function displayName(nick, user) {
    var n = (nick == null ? '' : String(nick)).trim();
    return n || (user == null ? '' : String(user));
  }

  // Curated CSS color names -> readable-on-dark hex. Lives only on the client; only hex
  // crosses the wire. Keep in sync with nothing — the server validates hex independently.
  var COLOR_NAMES = {
    red: '#ff4d4d', orange: '#ff9f40', yellow: '#ffd93d', green: '#4caf50',
    teal: '#1abc9c', cyan: '#33d6e0', blue: '#5b9cff', purple: '#b07cff',
    magenta: '#ff5cc8', pink: '#ff8fc7', brown: '#c08457', white: '#ffffff',
    gray: '#b0b4ba', grey: '#b0b4ba', lime: '#9ccc65', gold: '#ffca28'
  };
  function parseColor(input) {
    var s = String(input == null ? '' : input).trim().toLowerCase();
    if (!s) return null;
    if (Object.prototype.hasOwnProperty.call(COLOR_NAMES, s)) return COLOR_NAMES[s];
    var hex = s.charAt(0) === '#' ? s.slice(1) : s;
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return '#' + hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) +
             hex.charAt(2) + hex.charAt(2);
    }
    if (/^[0-9a-f]{6}$/.test(hex)) return '#' + hex;
    return null;
  }
  function validColor(s) {
    return /^#[0-9a-f]{6}$/i.test(String(s == null ? '' : s)) ? String(s) : '';
  }
  function formatEpisode(np) {
    if (!np) return '';
    function pad2(n) { n = Math.floor(Number(n)); return (n < 10 ? '0' : '') + n; }
    var hasS = np.season != null && isFinite(Number(np.season));
    var hasE = np.episode != null && isFinite(Number(np.episode));
    var title = (np.title == null ? '' : String(np.title)).trim();
    if (hasS && hasE) {
      var label = 'S' + pad2(np.season) + 'E' + pad2(np.episode);
      return title ? label + ' · ' + title : label;
    }
    return title;
  }
  function typingLabel(names) {
    var list = (Array.isArray(names) ? names : []).filter(function (n) { return n; });
    if (list.length === 0) return '';
    if (list.length === 1) return list[0] + ' is typing…';
    if (list.length === 2) return list[0] + ' and ' + list[1] + ' are typing…';
    return 'Several people are typing…';
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { pickGroupId: pickGroupId,
                       newMsgLabel: newMsgLabel, reactionView: reactionView,
                       tokenizeEmotes: tokenizeEmotes, filterEmotes: filterEmotes,
                       deriveWsUrl: deriveWsUrl, emoteChangeLines: emoteChangeLines,
                       groupEmoteStacks: groupEmoteStacks,
                       currentWord: currentWord, emoteSuggestions: emoteSuggestions,
                       formatPlaybackPos: formatPlaybackPos, playbackEventLine: playbackEventLine,
                       parseCommand: parseCommand, displayName: displayName,
                       parseColor: parseColor, validColor: validColor,
                       formatEpisode: formatEpisode, typingLabel: typingLabel };
  }
  if (typeof window === 'undefined') return; // node import stops here

  function ownScriptBase() {
    try {
      var s = document.currentScript;
      var src = (s && s.src) || '';
      if (!src) {
        var all = document.querySelectorAll('script[src]');
        for (var i = 0; i < all.length; i++) {
          if (/chat-overlay\.js(\?|$)/.test(all[i].src)) { src = all[i].src; break; }
        }
      }
      return src ? src.replace(/\/[^\/]*(\?.*)?$/, '') : '';
    } catch (e) { return ''; }
  }
  // One-shot: emote maps used to be cached in localStorage for 6 hours, and that cache was
  // exactly the staleness the server-side refresh removes. Purge whatever older versions
  // of the overlay left behind so it doesn't sit in browsers forever.
  function purgeLegacyEmoteCache() {
    try {
      Object.keys(localStorage).forEach(function (k) {
        if (k.indexOf('wp_emotes_') === 0) localStorage.removeItem(k);
      });
    } catch (e) {}
  }
  var BASE = (window.__WATCHPARTY_BASE || ownScriptBase() || location.origin).replace(/\/+$/, '');
  var WS_URL = deriveWsUrl(BASE);
  var ASSET_BASE = BASE;
  var MAX_MSG_ROWS = 400;        // cap on .wp-msg rows kept in the DOM/rowsById

  // ---- browser state ----
  var state = { groupId: null, ws: null, user: null, nick: '', color: '', present: [], open: false, unread: 0, newInPanel: 0,
                emoteRev: 0, emoteMapLoaded: false, emoteFetching: false, emotePending: false,
                reactionSet: [], rowsById: {}, msgRowCount: 0, backoff: 1000, panel: null, btn: null,
                emoteMap: {}, acItems: [], acIndex: -1,
                typingActive: false, lastTypingSent: 0, typingTimer: null, seekedTimer: null, nowPlaying: null };

  function api() { return window.ApiClient; }

  function currentUser() {
    try {
      var a = api();
      if (a && a._currentUser && a._currentUser.Name) return Promise.resolve(a._currentUser.Name);
      if (a && a.getCurrentUser) return a.getCurrentUser().then(function (u) { return u && u.Name; });
    } catch (e) {}
    try {
      var creds = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}');
      var srv = (creds.Servers || [])[0] || {};
      return Promise.resolve(srv.UserId ? (srv.UserName || null) : null);
    } catch (e) { return Promise.resolve(null); }
  }

  function fetchGroups() {
    var a = api();
    if (!a) return Promise.resolve([]);
    try {
      return a.getJSON(a.getUrl('SyncPlay/List')).catch(function () { return []; });
    } catch (e) { return Promise.resolve([]); }
  }
  function fetchNowPlaying() {
    var a = api();
    if (!a || !a.getSessions || !a.deviceId) return Promise.resolve(null);
    var dev;
    try { dev = a.deviceId(); } catch (e) { dev = null; }
    try {
      return a.getSessions({ DeviceId: dev }).then(function (sessions) {
        var list = Array.isArray(sessions) ? sessions : [];
        var s = null, i;
        for (i = 0; i < list.length; i++) {
          if (list[i] && list[i].DeviceId === dev && list[i].NowPlayingItem) { s = list[i]; break; }
        }
        if (!s) for (i = 0; i < list.length; i++) { if (list[i] && list[i].NowPlayingItem) { s = list[i]; break; } }
        if (!s || !s.NowPlayingItem) return null;
        var it = s.NowPlayingItem;
        return { season: it.ParentIndexNumber,
                 episode: it.IndexNumber, title: it.Name || '' };
      }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  // ---- UI ----
  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; // cap ~5 lines, then scroll
  }
  function currentVideoPos() {
    try {
      var v = document.querySelector('video');
      if (v && isFinite(v.currentTime)) return Math.floor(v.currentTime);
    } catch (e) {}
    return null;
  }
  function currentMediaTitle() {
    try {
      var md = navigator.mediaSession && navigator.mediaSession.metadata;
      return (md && md.title) ? String(md.title) : '';
    } catch (e) { return ''; }
  }

  // Local, unattributed system lines that log playback state changes for the room — never
  // sent over the WebSocket. Hooked once per <video> element (it can outlive group membership).
  function hookVideo() {
    if (!state.groupId || !state.panel) return;
    var v = document.querySelector('video');
    if (!v || v.dataset.wpHooked) return;
    v.dataset.wpHooked = '1';
    var pbState = { hookedAt: Date.now(), lastAnnounceKind: null, lastAnnounceAt: null };
    function announce(kind, pos) {
      if (!state.groupId || !state.panel) return;
      var now = Date.now();
      var line = playbackEventLine(kind, pos, now, pbState);
      if (line) {
        addSystemLine(state.panel, line);
        pbState.lastAnnounceKind = kind;
        pbState.lastAnnounceAt = now;
      }
    }
    v.addEventListener('pause', function () {
      if (!state.groupId || !state.panel) return;
      announce('pause', v.currentTime);
    });
    v.addEventListener('play', function () {
      if (!state.groupId || !state.panel) return;
      announce('play', v.currentTime);
    });
    v.addEventListener('seeked', function () {
      if (!state.groupId || !state.panel) return;
      if (state.seekedTimer) clearTimeout(state.seekedTimer);
      var pos = v.currentTime;
      state.seekedTimer = setTimeout(function () {
        state.seekedTimer = null;
        announce('seeked', pos);
      }, 500);
    });
  }
  function applyNick(p, arg) {
    // strip control chars (mirrors the server's _CTRL_CHARS); the server re-sanitizes too
    var n = String(arg || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64);
    state.nick = n;
    try {
      if (n) localStorage.setItem('wp_nick', n);
      else localStorage.removeItem('wp_nick');
    } catch (e) {}
    addSystemLine(p, n ? "— you're now " + n + ' —' : '— nickname reset —');
    sendControl({ type: 'nick', nick: state.nick || '' });
  }
  function applyColor(p, arg) {
    var raw = String(arg || '').trim();
    if (!raw) {                                  // /color with no arg -> reset to default hue
      state.color = '';
      try { localStorage.removeItem('wp_color'); } catch (e) {}
      addSystemLine(p, '— color reset —');
      return;
    }
    var hex = parseColor(raw);
    if (!hex) { addSystemLine(p, '— unknown color —'); return; }
    state.color = hex;
    try { localStorage.setItem('wp_color', hex); } catch (e) {}
    addSystemLine(p, '— color set —');
  }
  function addSystemLine(p, text) {
    var box = p && p.querySelector('[data-wp="msgs"]');
    if (!box) return;
    var atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    var row = document.createElement('div');
    row.className = 'wp-sys';
    row.textContent = text;            // textContent — XSS-safe
    box.appendChild(row);
    state.msgRowCount++;
    trimMsgRows(box);
    if (atBottom) box.scrollTop = box.scrollHeight;
  }
  // Keep the message box bounded: system lines count too (playback events add up over a long
  // session). rowsById entries for evicted chat rows are dropped alongside the DOM node.
  function trimMsgRows(box) {
    while (state.msgRowCount > MAX_MSG_ROWS) {
      var oldest = box.querySelector('.wp-msg, .wp-sys');
      if (!oldest) break;
      if (oldest.dataset && oldest.dataset.wpId) delete state.rowsById[oldest.dataset.wpId];
      if (oldest.parentNode) oldest.parentNode.removeChild(oldest);
      state.msgRowCount--;
    }
  }
  function sendCurrent(p) {
    var inp = p.querySelector('[data-wp="input"]');
    var text = inp.value.trim();
    if (!text) return;
    var cmd = parseCommand(text);
    if (cmd && cmd.cmd === 'nick') {            // /nickname handled locally + nick control frame
      applyNick(p, cmd.arg);
      inp.value = ''; autoGrow(inp); hideAc(p);
      return;
    }
    if (cmd && cmd.cmd === 'color') {           // /color is local-only, never broadcast
      applyColor(p, cmd.arg);
      inp.value = ''; autoGrow(inp); hideAc(p);
      return;
    }
    if (cmd && cmd.cmd === 'help') {            // /help is local-only, never broadcast
      addSystemLine(p, '/nickname <name> (reset with no arg) · /color <name|#hex> (reset with no arg) · /help');
      inp.value = ''; autoGrow(inp); hideAc(p);
      return;
    }
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({
        type: 'msg', text: text, nick: state.nick || '', color: state.color || '',
        pos: currentVideoPos(), item: formatEpisode(state.nowPlaying) || currentMediaTitle()
      }));
      inp.value = '';
      autoGrow(inp); hideAc(p);
      if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
      sendTyping(false);
    } else {
      addSystemLine(p, '— not connected; message not sent —');   // keep the text so the user can retry
    }
  }
  function insertAtCursor(ta, text) {
    var start = ta.selectionStart != null ? ta.selectionStart : ta.value.length;
    var end = ta.selectionEnd != null ? ta.selectionEnd : ta.value.length;
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    var pos = start + text.length;
    ta.selectionStart = ta.selectionEnd = pos;
  }
  function renderEmoteGrid(panel, query) {
    var grid = panel.querySelector('[data-wp="emotegrid"]');
    if (!grid) return;
    grid.innerHTML = '';
    var ta = panel.querySelector('[data-wp="input"]');
    filterEmotes(state.emoteMap, query).forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'wp-emote-pick'; b.title = e.name;
      var img = document.createElement('img');
      img.className = 'wp-emote'; img.src = e.url; img.alt = e.name;
      if (e.srcset) img.srcset = e.srcset;
      b.appendChild(img);
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        insertAtCursor(ta, e.name + ' ');
        ta.focus(); autoGrow(ta);
      });
      grid.appendChild(b);
    });
  }
  function togglePicker(panel) {
    var picker = panel.querySelector('[data-wp="emotepicker"]');
    if (!picker) return;
    var show = picker.style.display === 'none';
    picker.style.display = show ? '' : 'none';
    if (show) {
      hideAc(panel);
      var search = panel.querySelector('[data-wp="emotesearch"]');
      if (search) search.value = '';
      renderEmoteGrid(panel, '');
      if (search) search.focus();
    }
  }
  function updateEmoteBtn(panel) {
    var btn = panel && panel.querySelector('[data-wp="emotebtn"]');
    if (!btn) return;
    btn.style.display = Object.keys(state.emoteMap || {}).length ? '' : 'none';
  }
  function acEl(p) { return p.querySelector('[data-wp="ac"]'); }
  function acOpen(p) { var el = acEl(p); return !!(el && el.style.display !== 'none' && state.acItems.length); }
  function hideAc(p) { var el = acEl(p); if (el) el.style.display = 'none'; state.acItems = []; state.acIndex = -1; }
  function renderAc(p) {
    var el = acEl(p); if (!el) return;
    el.innerHTML = '';
    state.acItems.forEach(function (it, i) {
      var row = document.createElement('div');
      row.className = 'wp-ac-item' + (i === state.acIndex ? ' wp-ac-item--active' : '');
      var img = document.createElement('img'); img.className = 'wp-emote'; img.src = it.url; img.alt = it.name;
      if (it.srcset) img.srcset = it.srcset;
      var nm = document.createElement('span'); nm.textContent = it.name;
      row.appendChild(img); row.appendChild(nm);
      row.addEventListener('mousedown', function (e) { e.preventDefault(); state.acIndex = i; acceptAc(p); });
      el.appendChild(row);
    });
    el.style.display = '';
  }
  function updateAc(p) {
    var ta = p.querySelector('[data-wp="input"]');
    var cw = currentWord(ta.value, ta.selectionStart);
    if (cw.word.length < 2) { hideAc(p); return; }
    var items = emoteSuggestions(state.emoteMap, cw.word, 8);
    if (!items.length) { hideAc(p); return; }
    var pk = p.querySelector('[data-wp="emotepicker"]'); if (pk) pk.style.display = 'none';
    state.acItems = items; state.acIndex = 0; renderAc(p);
  }
  function moveAc(p, d) {
    if (!state.acItems.length) return;
    state.acIndex = (state.acIndex + d + state.acItems.length) % state.acItems.length;
    renderAc(p);
  }
  function acceptAc(p) {
    var ta = p.querySelector('[data-wp="input"]');
    var it = state.acItems[state.acIndex];
    if (!it) { hideAc(p); return; }
    var cw = currentWord(ta.value, ta.selectionStart);
    var insert = it.name + ' ';
    ta.value = ta.value.slice(0, cw.start) + insert + ta.value.slice(cw.end);
    var pos = cw.start + insert.length;
    ta.selectionStart = ta.selectionEnd = pos;
    hideAc(p); ta.focus(); autoGrow(ta);
  }
  function buildPanel() {
    if (state.panel) return state.panel;
    var p = document.createElement('div');
    p.className = 'wp-panel';
    p.innerHTML =
      '<div class="wp-head"><span class="wp-title">Watch Party</span>' +
      '<span class="wp-status" data-wp="status"></span>' +
      '<button class="wp-close" data-wp="close" aria-label="Close chat">×</button></div>' +
      '<div class="wp-msgs" data-wp="msgs" role="log" aria-live="polite"></div>' +
      '<button class="wp-newbar" data-wp="newbar" style="display:none"></button>' +
      '<form class="wp-form" data-wp="form">' +
      '<div class="wp-emote-picker" data-wp="emotepicker" style="display:none">' +
      '<input class="wp-emote-search" data-wp="emotesearch" autocomplete="off" aria-label="Search emotes" placeholder="Search emotes…"/>' +
      '<div class="wp-emote-grid" data-wp="emotegrid"></div></div>' +
      '<div class="wp-ac" data-wp="ac" style="display:none"></div>' +
      '<div class="wp-typing" data-wp="typing"></div>' +
      '<div class="wp-input-row">' +
      '<textarea class="wp-input" data-wp="input" autocomplete="off" rows="1" ' +
      'placeholder="Message…" maxlength="2000" aria-label="Message"></textarea>' +
      '<button type="button" class="wp-emote-btn" data-wp="emotebtn" title="Emotes" aria-label="Emotes" style="display:none">😀</button>' +
      '</div></form>';
    document.body.appendChild(p);
    p.querySelector('[data-wp="close"]').addEventListener('click', toggle);
    var form = p.querySelector('[data-wp="form"]');
    var input = p.querySelector('[data-wp="input"]');
    form.addEventListener('submit', function (e) { e.preventDefault(); sendCurrent(p); });
    input.addEventListener('input', function () {
      autoGrow(input); updateAc(p);
      if (input.value.trim()) {
        sendTyping(true);
        if (state.typingTimer) clearTimeout(state.typingTimer);
        state.typingTimer = setTimeout(function () { sendTyping(false); }, 3000);
      } else {
        if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
        sendTyping(false);
      }
    });
    input.addEventListener('blur', function () {
      hideAc(p);
      if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
      sendTyping(false);
    });
    input.addEventListener('keydown', function (e) {
      if (acOpen(p)) {
        if (e.key === 'ArrowDown') { e.preventDefault(); moveAc(p, 1); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); moveAc(p, -1); return; }
        if (e.key === 'Tab') { e.preventDefault(); acceptAc(p); return; }
        if (e.key === 'Escape') { e.preventDefault(); hideAc(p); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCurrent(p); }
    });
    // Swallow key events inside the panel so Jellyfin's global player shortcuts
    // (m=mute, f=fullscreen, space=play/pause, arrows=seek) don't fire while typing.
    // Bubble-phase stopPropagation: the input still receives the key (target phase),
    // but it never reaches Jellyfin's document-level keydown handler.
    ['keydown', 'keyup', 'keypress'].forEach(function (evt) {
      p.addEventListener(evt, function (e) { e.stopPropagation(); });
    });
    // Contain the mouse wheel inside the chat: it scrolls the chat's own scrollable lists
    // (messages, autocomplete, emote grid) but never reaches Jellyfin's player handlers and
    // never scrolls the page/video behind the panel.
    p.addEventListener('wheel', function (e) {
      e.stopPropagation();
      var sc = e.target && e.target.closest && e.target.closest('[data-wp="msgs"],[data-wp="ac"],[data-wp="emotegrid"]');
      if (!sc) e.preventDefault();
    }, { passive: false });
    var msgsBox = p.querySelector('[data-wp="msgs"]');
    var newbar = p.querySelector('[data-wp="newbar"]');
    newbar.addEventListener('click', function () { jumpToLatest(p); });
    msgsBox.addEventListener('scroll', function () {
      if (msgsBox.scrollHeight - msgsBox.scrollTop - msgsBox.clientHeight < 40) clearNewbar(p);
    });
    var emotebtn = p.querySelector('[data-wp="emotebtn"]');
    emotebtn.addEventListener('click', function (e) { e.stopPropagation(); togglePicker(p); });
    var emotesearch = p.querySelector('[data-wp="emotesearch"]');
    emotesearch.addEventListener('input', function () { renderEmoteGrid(p, emotesearch.value); });
    emotesearch.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var first = filterEmotes(state.emoteMap, emotesearch.value)[0];
        if (first) {
          var ta2 = p.querySelector('[data-wp="input"]');
          insertAtCursor(ta2, first.name + ' ');
          ta2.focus(); autoGrow(ta2);
          togglePicker(p);
        }
        return;
      }
      if (e.key === 'Escape') { togglePicker(p); var ta = p.querySelector('[data-wp="input"]'); if (ta) ta.focus(); }
    });
    document.addEventListener('mousedown', function (e) {
      var picker = p.querySelector('[data-wp="emotepicker"]');
      if (!picker || picker.style.display === 'none') return;
      if (picker.contains(e.target) || emotebtn.contains(e.target)) return;
      picker.style.display = 'none';
    });
    state.panel = p;
    if (state.instanceName) {
      var wpTitle = p.querySelector('.wp-title');
      if (wpTitle) wpTitle.textContent = state.instanceName;
    }
    return p;
  }

  // Deterministic per-user color: same username always maps to the same hue,
  // tuned for readability on the dark panel.
  function colorForUser(name) {
    var h = 0;
    name = String(name || '');
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
    return 'hsl(' + h + ', 70%, 66%)';
  }

  function clearNewbar(p) {
    state.newInPanel = 0;
    var bar = p && p.querySelector('[data-wp="newbar"]');
    if (bar) bar.style.display = 'none';
  }
  function showNewbar(p) {
    var bar = p && p.querySelector('[data-wp="newbar"]');
    if (!bar) return;
    bar.textContent = newMsgLabel(state.newInPanel);
    bar.style.display = '';
  }
  function jumpToLatest(p) {
    var box = p && p.querySelector('[data-wp="msgs"]');
    if (!box) return;
    box.scrollTop = box.scrollHeight;
    clearNewbar(p);
  }

  function sendControl(obj) {
    if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(obj));
  }
  function sendTyping(active) {
    if (active) {
      var t = Date.now();
      if (state.typingActive && t - state.lastTypingSent < 2000) return;  // throttle refreshes
      state.typingActive = true;
      state.lastTypingSent = t;
      sendControl({ type: 'typing', state: true });
    } else {
      if (!state.typingActive) return;
      state.typingActive = false;
      sendControl({ type: 'typing', state: false });
    }
  }
  function renderTyping(users) {
    var el = state.panel && state.panel.querySelector('[data-wp="typing"]');
    if (!el) return;
    var names = (Array.isArray(users) ? users : [])
      .filter(function (u) { return u && u.user !== state.user; })
      .map(function (u) { return u.name; });
    el.textContent = typingLabel(names);
  }
  function sendReact(id, emoji) {
    if (id != null && state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'react', id: String(id), emoji: emoji }));
    }
  }
  function renderReacts(row) {
    var box = row.querySelector('[data-wp="reacts"]');
    if (!box) return;
    box.innerHTML = '';
    var reactions = row._wpReactions || {};
    Object.keys(reactions).forEach(function (emoji) {
      var v = reactionView(reactions[emoji], state.user);
      if (v.count <= 0) return;
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'wp-chip' + (v.mine ? ' wp-chip--mine' : '');
      chip.textContent = emoji + ' ' + v.count;
      chip.addEventListener('click', function (e) {
        e.stopPropagation(); sendReact(row.dataset.wpId, emoji);
      });
      box.appendChild(chip);
    });
  }
  function openPicker(row) {
    var existing = row.querySelector('[data-wp="picker"]');
    if (existing) { existing.parentNode.removeChild(existing); return; } // toggle
    var picker = document.createElement('div');
    picker.className = 'wp-react-picker';
    picker.setAttribute('data-wp', 'picker');
    state.reactionSet.forEach(function (emoji) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = emoji;
      b.addEventListener('click', function (e) {
        e.stopPropagation(); sendReact(row.dataset.wpId, emoji);
        if (picker.parentNode) picker.parentNode.removeChild(picker);
      });
      picker.appendChild(b);
    });
    row.appendChild(picker);
  }

  function mkEmoteImg(e) {
    var img = document.createElement('img');
    img.className = 'wp-emote';
    img.src = e.url; img.alt = ':' + e.name + ':'; img.title = e.name;
    if (e.srcset) img.srcset = e.srcset;
    return img;
  }
  function appendEmoteRun(parent, text, map) {
    groupEmoteStacks(tokenizeEmotes(text, map)).forEach(function (g) {
      if (g.type === 'text') { parent.appendChild(document.createTextNode(g.value)); return; }
      if (!g.overlays.length) { parent.appendChild(mkEmoteImg(g.base)); return; }
      var wrap = document.createElement('span');
      wrap.className = 'wp-emote-stack';
      wrap.appendChild(mkEmoteImg(g.base));
      g.overlays.forEach(function (ov) {
        var oi = mkEmoteImg(ov);
        oi.className = 'wp-emote wp-emote-zw';
        wrap.appendChild(oi);
      });
      parent.appendChild(wrap);
    });
  }
  window.__WATCHPARTY_TEST__ = window.__WATCHPARTY_TEST__ || {};
  window.__WATCHPARTY_TEST__.appendEmoteRun = appendEmoteRun;

  function addMessage(m) {
    if (!state.panel) return;
    var box = state.panel.querySelector('[data-wp="msgs"]');
    var atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    var row = document.createElement('div');
    row.className = 'wp-msg';
    var dn = displayName(m.nick, m.user);
    var who = document.createElement('span');
    who.className = 'wp-user';
    who.textContent = dn;                      // textContent — XSS-safe
    who.style.color = validColor(m.color) || colorForUser(m.user);  // chosen color, else hue keyed on identity
    var txt = document.createElement('span');
    txt.className = 'wp-text';
    appendEmoteRun(txt, m.text, state.emoteMap);
    var wall = m.ts ? new Date(m.ts * 1000).toLocaleTimeString() : '';
    var time = document.createElement('span');
    time.className = 'wp-time';
    time.textContent = wall;                   // local wall-clock time
    var tip = m.item || wall;                  // hover: SxxExx · title -> local time
    if (tip) time.title = tip;
    if (time.textContent) row.appendChild(time);
    row.appendChild(who); row.appendChild(document.createTextNode(': ')); row.appendChild(txt);
    box.appendChild(row);
    state.msgRowCount++;
    if (m.id != null) { row.dataset.wpId = String(m.id); state.rowsById[String(m.id)] = row; }
    trimMsgRows(box);
    row._wpReactions = m.reactions || {};
    var reacts = document.createElement('div');
    reacts.className = 'wp-reacts';
    reacts.setAttribute('data-wp', 'reacts');
    row.appendChild(reacts);
    var add = document.createElement('button');
    add.type = 'button'; add.className = 'wp-react-add'; add.textContent = '+';
    add.title = 'React';
    add.setAttribute('aria-label', 'Add reaction');
    add.addEventListener('click', function (e) { e.stopPropagation(); openPicker(row); });
    row.appendChild(add);
    renderReacts(row);
    if (atBottom) {
      box.scrollTop = box.scrollHeight;
    } else if (state.open) {
      state.newInPanel++;
      showNewbar(state.panel);
    }
    if (!state.open) { state.unread++; renderBadge(); }
  }

  function setStatus(s) {
    var el = state.panel && state.panel.querySelector('[data-wp="status"]');
    if (el) { el.textContent = s; el.title = ''; }
  }

  function setPresence(users) {
    state.present = Array.isArray(users) ? users : [];
    setStatus(state.present.length + ' here');
    var el = state.panel && state.panel.querySelector('[data-wp="status"]');
    if (el) el.title = state.present.length ? state.present.join('\n') : '';
  }

  function renderBadge() {
    if (!state.btn) return;
    var b = state.btn.querySelector('.wp-badge');
    var on = state.unread > 0 && !state.open;
    state.btn.classList.toggle('wp-btn--alert', on);
    if (on) { b.textContent = state.unread > 99 ? '99+' : state.unread; b.style.display = ''; }
    else { b.style.display = 'none'; }
  }

  function toggle() {
    state.open = !state.open;
    document.body.classList.toggle('wp-open', state.open);
    if (state.open) { state.unread = 0; renderBadge();
      var inp = state.panel && state.panel.querySelector('[data-wp="input"]');
      if (inp) inp.focus();
    } else {
      clearNewbar(state.panel);
    }
  }

  // ---- self-owned floating chat button (no dependency on Jellyfin's DOM) ----
  function ensureButton() {
    if (state.btn && document.body.contains(state.btn)) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'wp-btn';
    b.title = 'Watch Party chat';
    b.setAttribute('aria-label', 'Watch Party chat');
    b.innerHTML = '<span class="material-icons" aria-hidden="true">chat</span><span class="wp-badge" style="display:none"></span>';
    b.addEventListener('click', toggle);
    document.body.appendChild(b);
    state.btn = b;
    renderBadge();
  }

  function removeButton() {
    if (state.btn && state.btn.parentNode) state.btn.parentNode.removeChild(state.btn);
    state.btn = null;
  }

  // ---- WS lifecycle ----
  function connect() {
    if (state.ws || !state.groupId) return;
    setStatus('connecting…');
    var ws = new WebSocket(WS_URL);
    state.ws = ws;
    ws.onopen = function () {
      state.backoff = 1000;
      ws.send(JSON.stringify({ type: 'hello', groupId: state.groupId, user: state.user || 'guest', nick: state.nick || '' }));
    };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.type === 'joined') {
        setPresence(m.present || []);
        if (typeof m.nick === 'string') {
          state.nick = m.nick;
          try { if (m.nick) localStorage.setItem('wp_nick', m.nick); else localStorage.removeItem('wp_nick'); } catch (e) {}
        }
        state.reactionSet = Array.isArray(m.reactionSet) ? m.reactionSet : [];
        state.rowsById = {};
        state.msgRowCount = 0;
        var box = state.panel.querySelector('[data-wp="msgs"]');
        box.innerHTML = '';
        (m.history || []).forEach(addMessage);
        state.unread = 0; renderBadge();
        clearNewbar(state.panel);
        if (typeof m.emoteRev === 'number' && m.emoteRev !== state.emoteRev) loadEmotes();
      } else if (m.type === 'msg') { addMessage(m); }
      else if (m.type === 'present') { setPresence(m.users || []); }
      else if (m.type === 'typing') { renderTyping(m.users || []); }
      else if (m.type === 'emotes') { if (m.rev !== state.emoteRev) loadEmotes(); }
      else if (m.type === 'react') {
        var rrow = state.rowsById[String(m.id)];
        if (rrow) {
          rrow._wpReactions = rrow._wpReactions || {};
          if (m.users && m.users.length) rrow._wpReactions[m.emoji] = m.users;
          else delete rrow._wpReactions[m.emoji];
          renderReacts(rrow);
        }
      }
    };
    ws.onclose = function () {
      state.ws = null; setStatus('reconnecting…');
      state.typingActive = false;
      if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
      renderTyping([]);
      if (state.groupId) setTimeout(connect, state.backoff = Math.min(state.backoff * 2, 15000));
    };
    ws.onerror = function () { try { ws.close(); } catch (x) {} };
  }

  function disconnect() {
    state.typingActive = false;
    if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
    state.groupId = null;
    if (state.ws) {
      try {
        state.ws.onopen = state.ws.onmessage = state.ws.onerror = state.ws.onclose = null;
        state.ws.close();
      } catch (x) {}
      state.ws = null;
    }
  }

  // ---- main poll loop ----
  function tick() {
    currentUser().then(function (name) {
      state.user = name;
      return fetchGroups().then(function (groups) {
        var gid = pickGroupId(groups, name);
        if (gid) {
          buildPanel();
          ensureButton();
          updateEmoteBtn(state.panel);
          hookVideo();
          // keep-last: a transient null (API hiccup mid-buffer) shouldn't blank the tooltip
          fetchNowPlaying().then(function (np) { if (np) state.nowPlaying = np; });
          if (gid !== state.groupId) {
            disconnect();
            state.groupId = gid;
            connect();
          }
        } else {
          removeButton();
          if (state.open) toggle();
          disconnect();
        }
      });
    }).catch(function () {});
  }

  // The server resolves 7TV sets now; the client just consumes the merged map. Config and
  // emotes are independent fetches so a slow/failed one can't hold up the other.
  function loadEmotes() {
    if (typeof fetch !== 'function') return;
    fetch(BASE + '/config.json').then(function (r) { return r.json(); }).then(function (cfg) {
      if (cfg && cfg.instanceName) {
        state.instanceName = cfg.instanceName;
        var t = state.panel && state.panel.querySelector('.wp-title');
        if (t) t.textContent = cfg.instanceName;
      }
    }).catch(function () {});
    // Serialize emote fetches: overlapping requests (e.g. a reconnect's `joined` rev check
    // racing an `emotes` WS frame at nearly the same moment) can resolve out of order and
    // apply the OLDER response last, regressing state.emoteMap/emoteRev and misreporting a
    // real addition as "removed". A call that lands while one is already in flight just flags
    // emotePending and returns — no second concurrent fetch — and the settle handler below
    // re-runs loadEmotes() once (after clearing the in-flight flag) so the coalesced update
    // isn't lost.
    if (state.emoteFetching) { state.emotePending = true; return; }
    state.emoteFetching = true;
    fetch(BASE + '/emotes.json').then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (d) {
      var next = (d && d.emotes) || {};
      state.emoteRev = (d && d.rev) || 0;
      // Silent on first load — otherwise every viewer is told "1500 emotes added". This also
      // covers the empty -> full transition after a cold start or a 7TV outage: as long as
      // state.emoteMap was empty, that's indistinguishable from a genuine first load, so it
      // stays silent too (the || {} guards state.emoteMap before its first assignment below).
      if (state.emoteMapLoaded && state.panel && Object.keys(state.emoteMap || {}).length) {
        var lines = emoteChangeLines(state.emoteMap, next, 6);
        if (lines.length) {
          lines.forEach(function (t) { addSystemLine(state.panel, t); });
          // addSystemLine deliberately doesn't touch the badge (only addMessage does), so
          // opt in here — once per change event, not once per line.
          if (!state.open) { state.unread++; renderBadge(); }
        }
      }
      state.emoteMap = next;
      state.emoteMapLoaded = true;
      updateEmoteBtn(state.panel);
    }).catch(function () {}).then(function () {
      // keep whatever map we already have on failure; clear the guard BEFORE the re-entrant
      // call below, or it immediately bounces off its own just-set flag and the update is lost
      state.emoteFetching = false;
      if (state.emotePending) { state.emotePending = false; loadEmotes(); }
    });
  }

  function ensureStyles() {
    if (document.querySelector('link[data-wp-style]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.setAttribute('data-wp-style', '1');
    l.href = ASSET_BASE + '/chat-overlay.css';
    (document.head || document.documentElement).appendChild(l);
  }

  // The injected loader script may run before OR after DOMContentLoaded depending on
  // injection method (plugin in-flight vs. on-disk loader). The `started` guard ensures
  // we set up exactly one poll loop regardless of how many times start() is reached.
  var started = false;
  function start() {
    if (started) return;
    started = true;
    try { state.nick = localStorage.getItem('wp_nick') || ''; } catch (e) { state.nick = ''; }
    try { state.color = localStorage.getItem('wp_color') || ''; } catch (e) { state.color = ''; }
    ensureStyles();
    purgeLegacyEmoteCache();
    loadEmotes();
    setInterval(tick, POLL_MS);
    tick();
  }
  window.addEventListener('DOMContentLoaded', start);
  if (document.readyState !== 'loading') start();
})();
