/* Dashboard delivery widget — decorates Jellyfin's admin dashboard (#/dashboard) with a
 * per-viewer delivery table: what each player has buffered, how fast it is ingesting,
 * what the wire carried (tailscale per-peer counters, when the server's sampler is on) and
 * the viewer's round trip to this server (the page's own probe + the server's ping of the
 * chat socket). Jellyfin itself cannot show any of it: a client's progress reports carry
 * position only. Data = GET <BASE>/live.json on the watchparty server, gated by the
 * admin's own Jellyfin token (X-Emby-Token; the server asks Jellyfin /Users/Me), joined
 * here to Jellyfin's /Sessions by DeviceId (fallback: user + RemoteEndPoint). Loaded by
 * chat-overlay.js ensureDashLive() on the dashboard route only; mounts itself after the
 * Devices widget, polls every 5 s, unmounts when the route changes. ES5 only. */
(function () {
  'use strict';

  // ---- pure helpers (node-tested in test-dash-logic.js) ----

  function fmtSecs(s) {
    if (s == null || !isFinite(s)) return '–';
    s = Math.max(0, Math.round(s));
    if (s < 60) return s + ' s';
    var m = Math.floor(s / 60),
      r = s % 60;
    return m + 'm' + (r < 10 ? '0' : '') + r + 's';
  }
  function fmtMbps(bps) {
    // bits per second in
    if (bps == null || !isFinite(bps)) return '–';
    if (bps >= 1e6) return (bps / 1e6).toFixed(1) + ' Mbps';
    return Math.round(bps / 1e3) + ' kbps';
  }
  function fmtMs(ms) {
    return ms == null || !isFinite(ms) ? '–' : Math.round(ms) + ' ms';
  }
  // Frontier growth per wall second. ~0 with a deep buffer is the browser's MSE quota
  // (hls.js stopped asking), not a starved link; negative means a seek flushed media.
  function fmtRate(rate, ahead) {
    if (rate == null || !isFinite(rate)) return '–';
    if (rate <= 0.05 && rate >= 0 && ahead != null && ahead >= 120) return 'full';
    if (rate < 0) return 'flush ' + rate.toFixed(1) + '×';
    return rate.toFixed(1) + '×';
  }
  function isPrivateAddr(a) {
    return /^\[?(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|fe80:|fd)/i.test(String(a || ''));
  }
  function pathLabel(peer) {
    if (!peer) return 'not a tailnet peer';
    if (peer.direct) return isPrivateAddr(peer.curAddr) ? 'direct · LAN' : 'direct';
    if (peer.active) return 'relay ' + (peer.relay || 'DERP');
    return peer.online ? 'idle' : 'offline';
  }
  // Mirrors jellyfin-web's playmethodhelper.getDisplayPlayMethod, so the label here
  // matches the card's own "Transcoding / Direct streaming / ..." dialog.
  function methodLabel(s) {
    if (!s || !s.NowPlayingItem) return '';
    var ti = s.TranscodingInfo || null,
      pm = (s.PlayState || {}).PlayMethod || '';
    if (ti && (ti.IsVideoDirect || !ti.VideoCodec) && ti.IsAudioDirect) return 'Remux';
    if (ti && ti.IsVideoDirect) return 'DirectStream';
    if (pm === 'Transcode') return 'Transcode';
    if (pm === 'DirectStream' || pm === 'DirectPlay') return 'DirectPlay';
    return pm || '–';
  }
  // Bits/s the viewer must ingest to keep up: the transcode's output bitrate when there
  // is one, else the source (media source, item, or the sum of its streams).
  function streamBitrate(s) {
    if (!s) return null;
    var ti = s.TranscodingInfo;
    if (ti && ti.Bitrate) return ti.Bitrate;
    var it = s.NowPlayingItem || {};
    var ms = (it.MediaSources && it.MediaSources[0]) || null;
    if (ms && ms.Bitrate) return ms.Bitrate;
    if (it.Bitrate) return it.Bitrate;
    var streams = it.MediaStreams || [],
      total = 0,
      i;
    for (i = 0; i < streams.length; i++) {
      if (streams[i] && streams[i].BitRate) total += streams[i].BitRate;
    }
    return total || null;
  }
  function pad2(n) {
    n = Number(n);
    return (n < 10 ? '0' : '') + n;
  }
  function itemLabel(it) {
    if (!it) return '';
    var name = String(it.Name || '');
    if (it.SeriesName) {
      var se =
        it.ParentIndexNumber != null && it.IndexNumber != null
          ? 'S' + pad2(it.ParentIndexNumber) + 'E' + pad2(it.IndexNumber) + ' '
          : '';
      return (String(it.SeriesName) + ' ' + se + name).replace(/\s+/g, ' ').trim();
    }
    return name;
  }

  // The server's chat-socket ping for this session: same user AND same endpoint, else the
  // user's only chat socket (the chat has no DeviceId to join on).
  function findChat(live, s) {
    var cs = (live && live.chat) || [],
      mine = [],
      i;
    for (i = 0; i < cs.length; i++) {
      if (cs[i].user !== s.UserName) continue;
      if (s.RemoteEndPoint && cs[i].ip === s.RemoteEndPoint) return cs[i];
      mine.push(cs[i]);
    }
    return mine.length === 1 ? mine[0] : null;
  }
  // Server said its tailscale wire sampler is off: no Wire numbers and no Path to show.
  // (An older server sends no flag -> keep the columns.)
  function wireOff(live) {
    return !!live && live.wireSampler === false;
  }
  var COLS = [
    ['device', 'Device'],
    ['user', 'User'],
    ['playing', 'Playing'],
    ['method', 'Method'],
    ['quality', 'Quality (auto)'],
    ['buffer', 'Buffered ahead'],
    ['ingest', 'Ingest'],
    ['wire', 'Wire, server to viewer'],
    ['rtt', 'Round trip'],
    ['path', 'Path'],
    ['stalls', 'Stalls, 10 min'],
    ['dropped', 'Dropped frames'],
    ['age', 'Sample']
  ];
  function visibleCols(live) {
    if (!wireOff(live)) return COLS;
    var out = [],
      i;
    for (i = 0; i < COLS.length; i++) {
      if (COLS[i][0] === 'wire') continue;
      out.push(COLS[i][0] === 'path' ? ['path', 'Endpoint'] : COLS[i]);
    }
    return out;
  }
  function rttLabel(c, chat) {
    var parts = [];
    if (c && c.probeMs != null) parts.push(fmtMs(c.probeMs));
    else if (c && c.rtt != null) parts.push('~' + fmtMs(c.rtt));
    if (chat && chat.rttMs != null) {
      parts.push('chat ' + fmtMs(chat.rttMs) + (chat.jitterMs != null ? ' ±' + Math.round(chat.jitterMs) : ''));
    }
    return parts.length ? parts.join(' · ') : '–';
  }

  // Join a session to its telemetry row. DeviceId is exact; user+RemoteEndPoint catches
  // clients still running the pre-deviceId telemetry; the unique-user fallback only when
  // that user has exactly ONE playing session and ONE row, so two Chrome tabs on one
  // account can never swap numbers.
  function findClient(live, s, used, playingByUser) {
    var cs = (live && live.clients) || [],
      i,
      c;
    if (s.DeviceId) {
      for (i = 0; i < cs.length; i++) {
        c = cs[i];
        if (!used[c.key] && c.deviceId && c.deviceId === s.DeviceId) return c;
      }
    }
    var ep = s.RemoteEndPoint || '';
    for (i = 0; i < cs.length; i++) {
      c = cs[i];
      if (!used[c.key] && !c.deviceId && c.user === s.UserName && ep && c.ip === ep) return c;
    }
    if (!s.NowPlayingItem || playingByUser[s.UserName] !== 1) return null;
    // only rows that DON'T name their device: one that does belongs to that device (the user's
    // web tab), never to this session (their TV app, which posts no telemetry)
    var mine = [];
    for (i = 0; i < cs.length; i++) {
      if (!used[cs[i].key] && !cs[i].deviceId && cs[i].user === s.UserName) mine.push(cs[i]);
    }
    return mine.length === 1 ? mine[0] : null;
  }
  function rowStatus(s, c) {
    if (!s.NowPlayingItem) return 'idle';
    if (!c) return 'none'; // playing, no telemetry: non-web client or pre-reload tab
    if (c.ageS != null && c.ageS > 90) return 'stale';
    if (c.paused) return 'paused';
    var ahead = c.ahead,
      rate = c.rate,
      stalls = c.stalls || 0;
    if ((ahead != null && ahead < 5 && rate != null && rate < 0.9) || stalls >= 3) return 'bad';
    if ((rate != null && rate < 1 && ahead != null && ahead < 60) || stalls > 0) return 'warn';
    return 'ok';
  }
  function joinRows(sessions, live) {
    sessions = Array.isArray(sessions) ? sessions : [];
    var peers = (live && live.peers) || {},
      used = {},
      playingByUser = {},
      rows = [],
      i,
      s;
    for (i = 0; i < sessions.length; i++) {
      s = sessions[i];
      if (s && s.NowPlayingItem) playingByUser[s.UserName] = (playingByUser[s.UserName] || 0) + 1;
    }
    for (i = 0; i < sessions.length; i++) {
      s = sessions[i];
      if (!s) continue;
      var c = findClient(live, s, used, playingByUser);
      if (c) used[c.key] = true;
      var peer = (s.RemoteEndPoint && peers[s.RemoteEndPoint]) || null;
      var br = streamBitrate(s);
      var ingestBps = c && c.rate != null && br ? Math.max(0, c.rate) * br : null;
      rows.push({
        session: s,
        client: c,
        peer: peer,
        bitrate: br,
        ingestBps: ingestBps,
        method: methodLabel(s),
        status: rowStatus(s, c),
        chat: findChat(live, s),
        wireOff: wireOff(live)
      });
    }
    return rows;
  }
  function rowCells(r) {
    var s = r.session,
      c = r.client,
      it = s.NowPlayingItem,
      ps = s.PlayState || {};
    var playing = it ? itemLabel(it) : 'idle';
    if (it && ps.PositionTicks != null && it.RunTimeTicks) {
      playing += ' · ' + fmtSecs(ps.PositionTicks / 1e7) + ' / ' + fmtSecs(it.RunTimeTicks / 1e7);
    }
    var buffer = '–';
    if (c && c.ahead != null) buffer = fmtSecs(c.ahead) + (c.srcKind === 'progressive' ? ' (browser-managed)' : '');
    else if (it) buffer = c ? '–' : 'no telemetry';
    var ingest = '–';
    if (c) {
      ingest = fmtRate(c.rate, c.ahead);
      if (r.ingestBps != null && r.ingestBps > 0 && c.rate > 0.05) ingest += ' · ' + fmtMbps(r.ingestBps);
    }
    var wire = r.peer ? fmtMbps(r.peer.txBps * 8) + (r.peer.ageS > 60 ? ' (old)' : '') : '–';
    var rtt = rttLabel(c, r.chat);
    var path = r.wireOff
      ? s.RemoteEndPoint || '–'
      : pathLabel(r.peer) + (s.RemoteEndPoint ? ' · ' + s.RemoteEndPoint : '');
    var stalls = '–';
    if (c) {
      stalls = String(c.stalls || 0);
      if (c.lastStall) stalls += ' · last ' + (c.lastStall.hint || '?') + ' ' + fmtSecs(c.lastStall.ageS) + ' ago';
    }
    var dropped = c && c.droppedFrames != null ? c.droppedFrames + (c.totalFrames ? ' / ' + c.totalFrames : '') : '–';
    var age = c && c.ageS != null ? fmtSecs(c.ageS) + ' ago' : '–';
    var quality = '–';
    if (c && c.abr) quality = abrLabel(c.abr);
    return {
      device: (s.DeviceName || '?') + (s.Client ? ' · ' + s.Client : ''),
      user: s.UserName || '',
      playing: playing,
      method: r.method ? r.method + (r.bitrate ? ' · ' + fmtMbps(r.bitrate) : '') : '–',
      buffer: buffer,
      ingest: ingest,
      wire: wire,
      rtt: rtt,
      path: path,
      stalls: stalls,
      dropped: dropped,
      age: age,
      quality: quality
    };
  }
  // abr-lite's latest decision for this viewer: "↓ 1.5 Mbps · thin · 3m ago" / "↑ 120 Mbps · up-paused …"
  // / "→ 3 Mbps recommended …" (recommended = pending until a pause / out-of-bank seek / next item).
  function abrLabel(ab) {
    if (!ab || !ab.action) return '–';
    var to = ab.toKbps != null ? fmtMbps(ab.toKbps * 1000) : '?';
    var arrow = ab.action === 'down' ? '↓ ' : ab.action === 'up' ? '↑ ' : '→ ';
    var s = arrow + to + (ab.action === 'recommend' ? ' recommended' : '');
    if (ab.reason) s += ' · ' + ab.reason;
    if (ab.pipeKbps != null) s += ' · pipe ' + fmtMbps(ab.pipeKbps * 1000);
    if (ab.ageS != null) s += ' · ' + fmtSecs(ab.ageS) + ' ago';
    return s;
  }
  function isDashboardRoute(hash) {
    var h = hash == null ? String(location.hash || '') : String(hash);
    return /^#\/dashboard\/?($|[?#])/.test(h);
  }

  var helpers = {
    fmtSecs: fmtSecs,
    fmtMbps: fmtMbps,
    fmtMs: fmtMs,
    fmtRate: fmtRate,
    pathLabel: pathLabel,
    methodLabel: methodLabel,
    streamBitrate: streamBitrate,
    itemLabel: itemLabel,
    findClient: findClient,
    rowStatus: rowStatus,
    joinRows: joinRows,
    rowCells: rowCells,
    isDashboardRoute: isDashboardRoute,
    abrLabel: abrLabel,
    findChat: findChat,
    wireOff: wireOff,
    visibleCols: visibleCols,
    rttLabel: rttLabel
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = helpers;
  }
  if (typeof window === 'undefined') return; // node import stops here

  if (window.__wpDashStarted) return;
  window.__wpDashStarted = true;

  // ---- browser half ----

  var POLL_MS = 5000,
    ROOT_ID = 'wp-dash-live';

  function ownScriptBase() {
    try {
      var s = document.currentScript,
        src = (s && s.src) || '';
      if (!src) {
        var all = document.querySelectorAll('script[src]');
        for (var i = 0; i < all.length; i++) {
          if (/dash-live\.js(\?|$)/.test(all[i].src)) {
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

  var CSS = [
    '#wp-dash-live{font-size:.85em}',
    '#wp-dash-live .wp-dl-head{display:flex;align-items:baseline;justify-content:space-between;gap:1em;flex-wrap:wrap;margin:0 .5em .5em}',
    '#wp-dash-live .wp-dl-title{margin:0;font-size:1.25em;font-weight:600}',
    '#wp-dash-live .wp-dl-sub{opacity:.65;margin-left:.6em;font-weight:400;font-size:.8em}',
    '#wp-dash-live .wp-dl-status{opacity:.75;font-variant-numeric:tabular-nums}',
    '#wp-dash-live .wp-dl-status.wp-dl-err{opacity:1;color:#f85149}',
    '#wp-dash-live .wp-dl-wrap{overflow-x:auto}',
    '#wp-dash-live table{border-collapse:collapse;width:100%;min-width:980px}',
    '#wp-dash-live th,#wp-dash-live td{text-align:left;padding:.45em .6em;border-bottom:1px solid rgba(128,128,128,.25);white-space:nowrap;vertical-align:top;font-variant-numeric:tabular-nums}',
    '#wp-dash-live th{font-weight:600;opacity:.75;font-size:.85em;text-transform:uppercase;letter-spacing:.04em}',
    '#wp-dash-live td.wp-dl-playing{white-space:normal;min-width:16em}',
    '#wp-dash-live td:first-child{box-shadow:inset 3px 0 0 rgba(128,128,128,.35)}',
    '#wp-dash-live tr.wp-dl-ok td:first-child{box-shadow:inset 3px 0 0 #3fb950}',
    '#wp-dash-live tr.wp-dl-warn td:first-child{box-shadow:inset 3px 0 0 #d29922}',
    '#wp-dash-live tr.wp-dl-bad td:first-child{box-shadow:inset 3px 0 0 #f85149}',
    '#wp-dash-live tr.wp-dl-paused td:first-child{box-shadow:inset 3px 0 0 #58a6ff}',
    '#wp-dash-live tr.wp-dl-idle td,#wp-dash-live tr.wp-dl-none td,#wp-dash-live tr.wp-dl-stale td{opacity:.6}',
    '#wp-dash-live .wp-dl-empty{opacity:.7;padding:.5em .6em}'
  ].join('\n');

  function ensureStyle() {
    if (document.getElementById(ROOT_ID + '-style')) return;
    var st = document.createElement('style');
    st.id = ROOT_ID + '-style';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  // Where to sit: right after the Devices widget (its root is the parent of the
  // "Devices" link — Widget.tsx renders <Box><Button href=/dashboard/devices/>…</Box>),
  // so it reads as one more widget in that column. Fallbacks keep it visible if the
  // dashboard layout changes underneath us.
  function mountPoint() {
    var page = document.getElementById('dashboardPage');
    if (!page) return null;
    var link = page.querySelector('a[href$="/dashboard/devices"]');
    var widget = link && link.parentElement;
    if (widget && widget.parentElement) return { parent: widget.parentElement, before: widget.nextSibling };
    var cp = page.querySelector('.content-primary');
    return { parent: cp || page, before: null };
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text; // never innerHTML: names/items are viewer-supplied
    return e;
  }

  function buildRoot() {
    var root = el('div');
    root.id = ROOT_ID;
    var head = el('div', 'wp-dl-head');
    var title = el('div', 'wp-dl-title', 'Delivery');
    title.appendChild(el('span', 'wp-dl-sub', 'per-viewer buffer, ingest and latency from watchparty telemetry'));
    head.appendChild(title);
    head.appendChild(el('div', 'wp-dl-status', 'loading…'));
    root.appendChild(head);
    var wrap = el('div', 'wp-dl-wrap');
    var table = el('table');
    table.appendChild(el('thead')); // filled by setHead once the column set is known
    table.appendChild(el('tbody'));
    wrap.appendChild(table);
    root.appendChild(wrap);
    return root;
  }

  function mounted() {
    var r = document.getElementById(ROOT_ID);
    return r && document.body.contains(r) ? r : null;
  }
  function mount() {
    var r = mounted();
    if (r) return r;
    var mp = mountPoint();
    if (!mp) return null;
    ensureStyle();
    r = buildRoot();
    mp.parent.insertBefore(r, mp.before || null);
    return r;
  }
  function unmount() {
    var r = document.getElementById(ROOT_ID);
    if (r && r.parentNode) r.parentNode.removeChild(r);
  }

  function setStatus(root, text, isErr) {
    var st = root.querySelector('.wp-dl-status');
    if (!st) return;
    st.textContent = text;
    st.className = 'wp-dl-status' + (isErr ? ' wp-dl-err' : '');
  }

  // (Re)build the header only when the column set changes (e.g. the wire sampler toggles).
  function setHead(root, cols) {
    var thead = root.querySelector('thead'),
      sig = '',
      i;
    for (i = 0; i < cols.length; i++) sig += cols[i][0] + '=' + cols[i][1] + ';';
    if (!thead || thead.getAttribute('data-cols') === sig) return;
    while (thead.firstChild) thead.removeChild(thead.firstChild);
    var tr = el('tr');
    for (i = 0; i < cols.length; i++) tr.appendChild(el('th', null, cols[i][1]));
    thead.appendChild(tr);
    thead.setAttribute('data-cols', sig);
  }

  function render(root, rows, live) {
    var tbody = root.querySelector('tbody');
    if (!tbody) return;
    var cols = visibleCols(live);
    setHead(root, cols);
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
    if (!rows.length) {
      var tr0 = el('tr'),
        td0 = el('td', 'wp-dl-empty', 'no active sessions');
      td0.colSpan = cols.length;
      tr0.appendChild(td0);
      tbody.appendChild(tr0);
    }
    for (var i = 0; i < rows.length; i++) {
      var cells = rowCells(rows[i]);
      var tr = el('tr', 'wp-dl-' + rows[i].status);
      for (var j = 0; j < cols.length; j++) {
        tr.appendChild(el('td', 'wp-dl-' + cols[j][0], cells[cols[j][0]]));
      }
      tbody.appendChild(tr);
    }
    var peers = (live && live.peers) || {},
      n = 0,
      k;
    for (k in peers) {
      if (Object.prototype.hasOwnProperty.call(peers, k)) n++;
    }
    setStatus(
      root,
      'updated ' +
        new Date().toLocaleTimeString() +
        ' · wire sampler ' +
        (wireOff(live) ? 'off' : n ? 'on' : 'idle') +
        ' · ' +
        ((live && live.clients) || []).length +
        ' telemetry row' +
        (((live && live.clients) || []).length === 1 ? '' : 's') +
        (((live && live.chat) || []).length
          ? ' · ' + live.chat.length + ' chat ping' + (live.chat.length === 1 ? '' : 's')
          : ''),
      false
    );
  }

  function api() {
    return window.ApiClient || null;
  }

  function fetchSessions() {
    var a = api();
    if (!a || typeof a.getSessions !== 'function') return Promise.reject(new Error('Jellyfin ApiClient not available'));
    return a.getSessions({ ActiveWithinSeconds: 960 }); // same window as the Devices widget
  }
  function fetchLive() {
    var a = api(),
      tok = '';
    try {
      tok = a && typeof a.accessToken === 'function' ? String(a.accessToken() || '') : '';
    } catch (e) {}
    if (!tok) return Promise.reject(new Error('no Jellyfin access token in this session'));
    if (!BASE || typeof fetch !== 'function') return Promise.reject(new Error('watchparty base URL unknown'));
    return fetch(BASE + '/live.json', { headers: { 'X-Emby-Token': tok }, cache: 'no-store' }).then(
      function (r) {
        if (r.status === 403) throw new Error('live.json 403: Jellyfin administrator required');
        if (r.status === 401) throw new Error('live.json 401: token not accepted');
        if (r.status === 503) throw new Error('live.json 503: watchparty cannot reach Jellyfin to verify the token');
        if (!r.ok) throw new Error('live.json HTTP ' + r.status);
        return r.json();
      },
      function () {
        throw new Error('watchparty server unreachable (' + BASE + ')');
      }
    );
  }

  var inflight = false;
  function tick() {
    if (!isDashboardRoute()) {
      unmount();
      return;
    }
    var root = mount();
    if (!root || inflight) return;
    inflight = true;
    var done = false;
    function finish() {
      if (!done) {
        done = true;
        inflight = false;
      }
    }
    setTimeout(finish, 15000); // a hung fetch must not freeze the widget forever
    Promise.all([fetchSessions(), fetchLive()]).then(
      function (res) {
        var r2 = mounted();
        if (r2) render(r2, joinRows(res[0], res[1]), res[1]);
        finish();
      },
      function (err) {
        var r2 = mounted();
        if (r2) setStatus(r2, String((err && err.message) || err), true);
        finish();
      }
    );
  }

  window.__WP_DASH_TEST__ = { helpers: helpers, tick: tick, mount: mount, unmount: unmount };
  window.addEventListener('hashchange', function () {
    setTimeout(tick, 250);
  });
  setInterval(tick, POLL_MS);
  tick();
})();
