/* Jellyfin Watch Party Chat overlay. Injected into the web client. */
(function () {
  'use strict';

  var WS_URL = 'wss://server.example.ts.net/watchparty';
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
  function wsUrl() { return WS_URL; }
  function newMsgLabel(n) { return n + ' new message' + (n === 1 ? '' : 's') + ' ↓'; }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { pickGroupId: pickGroupId, wsUrl: wsUrl, newMsgLabel: newMsgLabel };
  }
  if (typeof window === 'undefined') return; // node import stops here

  // ---- browser state ----
  var state = { groupId: null, ws: null, user: null, open: false, unread: 0, newInPanel: 0,
                backoff: 1000, panel: null, btn: null };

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

  // ---- UI ----
  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; // cap ~5 lines, then scroll
  }
  function sendCurrent(p) {
    var inp = p.querySelector('[data-wp="input"]');
    var text = inp.value.trim();
    if (text && state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'msg', text: text }));
      inp.value = '';
      autoGrow(inp);
    }
  }
  function buildPanel() {
    if (state.panel) return state.panel;
    var p = document.createElement('div');
    p.className = 'wp-panel';
    p.innerHTML =
      '<div class="wp-head"><span class="wp-title">Watch Party</span>' +
      '<span class="wp-status" data-wp="status"></span>' +
      '<button class="wp-close" data-wp="close">×</button></div>' +
      '<div class="wp-msgs" data-wp="msgs"></div>' +
      '<button class="wp-newbar" data-wp="newbar" style="display:none"></button>' +
      '<form class="wp-form" data-wp="form"><textarea class="wp-input" data-wp="input" ' +
      'autocomplete="off" rows="1" placeholder="Message…" maxlength="2000"></textarea></form>';
    document.body.appendChild(p);
    p.querySelector('[data-wp="close"]').addEventListener('click', toggle);
    var form = p.querySelector('[data-wp="form"]');
    var input = p.querySelector('[data-wp="input"]');
    form.addEventListener('submit', function (e) { e.preventDefault(); sendCurrent(p); });
    input.addEventListener('input', function () { autoGrow(input); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCurrent(p); }
    });
    // Swallow key events inside the panel so Jellyfin's global player shortcuts
    // (m=mute, f=fullscreen, space=play/pause, arrows=seek) don't fire while typing.
    // Bubble-phase stopPropagation: the input still receives the key (target phase),
    // but it never reaches Jellyfin's document-level keydown handler.
    ['keydown', 'keyup', 'keypress'].forEach(function (evt) {
      p.addEventListener(evt, function (e) { e.stopPropagation(); });
    });
    var msgsBox = p.querySelector('[data-wp="msgs"]');
    var newbar = p.querySelector('[data-wp="newbar"]');
    newbar.addEventListener('click', function () { jumpToLatest(p); });
    msgsBox.addEventListener('scroll', function () {
      if (msgsBox.scrollHeight - msgsBox.scrollTop - msgsBox.clientHeight < 40) clearNewbar(p);
    });
    state.panel = p;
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

  function addMessage(m) {
    if (!state.panel) return;
    var box = state.panel.querySelector('[data-wp="msgs"]');
    var atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    var row = document.createElement('div');
    row.className = 'wp-msg';
    var who = document.createElement('span');
    who.className = 'wp-user';
    who.textContent = m.user;                 // textContent — XSS-safe
    who.style.color = colorForUser(m.user);   // per-user color
    var txt = document.createElement('span');
    txt.className = 'wp-text';
    txt.textContent = m.text;                 // textContent — XSS-safe
    if (m.ts) row.title = new Date(m.ts * 1000).toLocaleTimeString();
    row.appendChild(who); row.appendChild(document.createTextNode(': ')); row.appendChild(txt);
    box.appendChild(row);
    if (atBottom) {
      box.scrollTop = box.scrollHeight;
    } else if (state.open) {
      state.newInPanel++;
      showNewbar(state.panel);
    }
    if (!state.open) { state.unread++; renderBadge(); }
  }

  function setStatus(s) {
    if (state.panel) state.panel.querySelector('[data-wp="status"]').textContent = s;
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
    b.innerHTML = '<span class="material-icons">chat</span><span class="wp-badge" style="display:none"></span>';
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
      ws.send(JSON.stringify({ type: 'hello', groupId: state.groupId, user: state.user || 'guest' }));
    };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.type === 'joined') {
        setStatus('connected');
        var box = state.panel.querySelector('[data-wp="msgs"]');
        box.innerHTML = '';
        (m.history || []).forEach(addMessage);
        state.unread = 0; renderBadge();
        clearNewbar(state.panel);
      } else if (m.type === 'msg') { addMessage(m); }
      else if (m.type === 'present') { setStatus((Array.isArray(m.users) ? m.users.length : 0) + ' here'); }
    };
    ws.onclose = function () {
      state.ws = null; setStatus('reconnecting…');
      if (state.groupId) setTimeout(connect, state.backoff = Math.min(state.backoff * 2, 15000));
    };
    ws.onerror = function () { try { ws.close(); } catch (x) {} };
  }

  function disconnect() {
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

  // Idempotent: with `defer`, the script runs at readyState "interactive", so the
  // immediate call below AND the DOMContentLoaded listener would both fire — guard
  // against starting two poll loops.
  var started = false;
  function start() {
    if (started) return;
    started = true;
    setInterval(tick, POLL_MS);
    tick();
  }
  window.addEventListener('DOMContentLoaded', start);
  if (document.readyState !== 'loading') start();
})();
