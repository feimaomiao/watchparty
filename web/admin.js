// /admin's own script: its requests, the calls table, the pages and Save.

// The admin page's own requests. A session that has run out answers 401: with the Jellyfin sign-in
// this browser has on this site (the home page's: wp_room_auth) a new one is opened and the request
// is sent again, unseen. The same sign-in renews the session while the page is open (a token's
// session is short on purpose: admin.py ADMIN_SESSION_S).
(function () {
  var path = location.pathname.replace(/^\/+/, '/').replace(/\/$/, ''),
    going = null,
    refused = '';
  // the sign-in page's marks: it got in, and the page (#calls) the address named when it did
  try {
    var at = sessionStorage.getItem('wp_admin_at');
    sessionStorage.removeItem('wp_admin_at');
    sessionStorage.removeItem('wp_admin_in');
    if (at && /^#[a-z]+$/.test(at) && !location.hash) history.replaceState(null, '', at);
  } catch (e) {}
  function token() {
    try {
      return (JSON.parse(localStorage.getItem('wp_room_auth') || 'null') || {}).token || '';
    } catch (e) {
      return '';
    }
  }
  function renew() {
    var t = token();
    if (!t || t === refused) return Promise.resolve(false); // (no administrator's: not asked again)
    if (!going)
      going = fetch(path + '/session', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-Jellyfin-Token': t },
        body: JSON.stringify({ path: path })
      })
        .then(
          function (r) {
            if (r.status === 403 || r.status === 401) refused = t;
            return r.ok;
          },
          function () {
            return false;
          }
        )
        .then(function (ok) {
          going = null;
          return ok;
        });
    return going;
  }
  window.__wpAdminFetch = function (url, opts) {
    return fetch(url, opts).then(function (r) {
      if (r.status !== 401) return r;
      return renew().then(function (ok) {
        return ok ? fetch(url, opts) : r;
      });
    });
  };
  setInterval(renew, 300000);
})();

// The Dashboard page's calls: filled from /admin/calls.json every 10 s. Every name and string from
// the data goes in with textContent (nicknames are user-controlled).
(function () {
  var box = document.getElementById('callsNow');
  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text != null) e.textContent = String(text);
    if (cls) e.className = cls;
    return e;
  }
  function table(head, rows) {
    var w = el('div', null, 'scroll'),
      t = el('table'),
      tr = el('tr');
    head.forEach(function (h) {
      var th = el('th', h);
      th.scope = 'col';
      tr.appendChild(th);
    });
    t.appendChild(tr);
    rows.forEach(function (r) {
      var row = el('tr');
      r.forEach(function (c) {
        var td = el('td');
        if (c && typeof c === 'object' && c.t !== undefined) {
          td.textContent = c.t;
          td.className = c.c || '';
        } else td.textContent = c == null ? '—' : String(c);
        row.appendChild(td);
      });
      t.appendChild(row);
    });
    w.appendChild(t);
    return w;
  }
  function ago(t, now) {
    var s = Math.max(0, Math.round(now - t));
    return s < 90 ? s + ' s ago' : s < 5400 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
  }
  function dur(s) {
    s = Math.round(s);
    return s < 60
      ? s + ' s'
      : s < 3600
        ? Math.floor(s / 60) + ' min'
        : Math.floor(s / 3600) + ' h ' + Math.round((s % 3600) / 60) + ' min';
  }
  function when(t) {
    return new Date(t * 1000).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }
  function ms(v, warn, bad) {
    return v == null ? null : { t: v + ' ms', c: v >= bad ? 'bad' : v >= warn ? 'warn' : '' };
  }
  // the relay probe (relayprobe.py): this viewer's round trip through the server, typical / worst 1%, and the longest silence
  function relay(r) {
    if (r.relayP50 == null) return null;
    var g = r.relayGapMs || 0;
    return {
      t: r.relayP50 + ' / ' + r.relayP99 + ' ms' + (g >= 300 ? ' · gap ' + g + ' ms' : ''),
      c: g >= 1000 || r.relayP99 >= 400 ? 'bad' : g >= 300 || r.relayP99 >= 150 ? 'warn' : ''
    };
  }
  function skew(v) {
    if (v == null) return null;
    var a = Math.abs(v);
    return {
      t: a < 20 ? 'in sync' : 'voice ' + a + ' ms ' + (v > 0 ? 'ahead' : 'behind'),
      c: a >= 400 ? 'bad' : a >= 150 ? 'warn' : ''
    };
  }
  function people(p) {
    return Object.keys(p)
      .map(function (u) {
        var q = p[u],
          x = u + (q.cam ? ' (camera)' : '');
        if (q.reconnects) x += ' · ' + q.reconnects + (q.reconnects === 1 ? ' reconnect' : ' reconnects');
        if (q.drops) x += ' · ' + q.drops + (q.drops === 1 ? ' drop' : ' drops');
        return x;
      })
      .join(', ');
  }
  function render(j) {
    box.textContent = '';
    if (j.writeFailing)
      box.appendChild(el('p', 'telemetry.jsonl is not writable: history will not survive a restart.', 'bad'));
    box.appendChild(el('h3', 'Now'));
    if (!j.live.length) box.appendChild(el('p', 'No call right now.', 'muted'));
    j.live.forEach(function (s) {
      box.appendChild(
        el(
          'p',
          'Call running ' +
            dur(s.durationS) +
            ' · peak ' +
            s.peak +
            ' · joins ' +
            s.joins +
            ' · reconnects ' +
            s.reconnects +
            ' · drops ' +
            s.drops +
            (s.afterRestart ? ' · started right after a server restart' : ''),
          ''
        )
      );
      box.appendChild(
        table(
          ['Person', 'Camera', 'Mic', 'State'],
          s.roster.map(function (m) {
            return [
              m.nick ? m.nick + ' (' + m.user + ')' : m.user,
              m.cam ? 'on' : 'off',
              m.mic ? 'on' : { t: 'muted', c: 'warn' },
              m.grace ? { t: 'reconnecting', c: 'warn' } : { t: 'connected', c: 'ok' }
            ];
          })
        )
      );
      if (s.pairs.length)
        box.appendChild(
          table(
            [
              'From → to',
              'Call RTT',
              'Chat RTT',
              'Relay probe',
              'In',
              'Out',
              'Loss',
              'Jitter',
              'Lip sync',
              'Receiving',
              'Sending',
              'Path',
              'Layout',
              'Voice iso',
              'Updated'
            ],
            s.pairs.map(function (r) {
              return [
                r.user + ' → ' + r.peer,
                ms(r.rttMs, 150, 400),
                ms(r.chatRttMs, 150, 400),
                relay(r),
                r.inKbps != null ? r.inKbps + ' kbps' : null,
                r.outKbps != null ? r.outKbps + ' kbps' : null,
                r.lossPct != null
                  ? { t: r.lossPct + '%', c: r.lossPct >= 5 ? 'bad' : r.lossPct >= 1 ? 'warn' : '' }
                  : null,
                r.jitterMs != null ? r.jitterMs + ' ms' : null,
                skew(r.avSkewMs),
                r.inH ? r.inH + 'p' + (r.inFps ? ' @' + Math.round(r.inFps) : '') : '—',
                r.outH ? r.outH + 'p' + (r.outFps ? ' @' + Math.round(r.outFps) : '') : '—',
                r.cand
                  ? r.cand === 'relay' || r.candRemote === 'relay'
                    ? { t: 'relayed', c: 'warn' }
                    : { t: 'direct (' + r.cand + '/' + (r.candRemote || '?') + ')', c: '' }
                  : null,
                (r.chat || '?') + ' chat · ' + (r.video || '?') + ' video',
                r.voiceIso || 'off',
                ago(r.t, j.now)
              ];
            })
          )
        );
      else box.appendChild(el('p', 'No connection stats yet (the first report comes 30 s into the call).', 'muted'));
    });
    box.appendChild(el('h3', 'Recent calls'));
    if (!j.recent.length) box.appendChild(el('p', 'None yet.', 'muted'));
    else
      box.appendChild(
        table(
          ['Started', 'Length', 'People', 'Peak', 'Joins', 'Reconnects', 'Drops', 'Note'],
          j.recent.map(function (s) {
            return [
              when(s.start),
              dur(s.durationS),
              people(s.people),
              s.peak,
              s.joins,
              s.reconnects,
              s.drops ? { t: s.drops, c: 'warn' } : 0,
              s.cut
                ? { t: 'cut by a server restart', c: 'warn' }
                : s.afterRestart
                  ? 'started just after a restart (may continue an earlier call)'
                  : ''
            ];
          })
        )
      );
    box.appendChild(el('h3', 'Layouts in use'));
    var lu = Object.keys(j.layoutUsage);
    box.appendChild(
      lu.length
        ? table(
            ['Chat · video', 'People'],
            lu.map(function (k) {
              return [k, j.layoutUsage[k]];
            })
          )
        : el('p', 'No reports yet.', 'muted')
    );
    box.appendChild(el('h3', 'Events'));
    box.appendChild(
      j.events.length
        ? table(
            ['When', 'Person', 'Event', 'How', 'Error'],
            j.events.map(function (e) {
              return [
                ago(e.t, j.now),
                e.user,
                /fail|error/.test(e.ev)
                  ? { t: e.ev, c: 'bad' }
                  : e.ev === 'join-fallback'
                    ? { t: e.ev, c: 'warn' }
                    : e.ev,
                e.method,
                e.detail || e.err
              ];
            })
          )
        : el('p', 'None.', 'muted')
    );
  }
  function load() {
    __wpAdminFetch(location.pathname.replace(/^\/+/, '/').replace(/\/$/, '') + '/calls.json', { cache: 'no-store' })
      .then(function (r) {
        if (r.status === 401) throw new Error('your sign-in here ended: reload the page');
        if (!r.ok) throw new Error(r.status);
        return r.json();
      })
      .then(render)
      .catch(function (e) {
        box.textContent = '';
        box.appendChild(el('p', 'Could not load call data (' + e.message + ').', 'bad'));
      });
  }
  load();
  setInterval(load, 10000);
})();

// The pages (one shown at a time, by the address's #page), the form's Save (every page's fields in one
// POST: an edit left on another page is saved too, and the drawer marks the pages with unsaved edits),
// and what the server refuses shown under the field it names.
(function () {
  var $ = function (id) {
    return document.getElementById(id);
  };
  var PAGES = ['dashboard', 'general', 'jellyfin', 'rooms', 'chat', 'calls', 'notify', 'advanced'],
    TITLES = {
      dashboard: 'Dashboard',
      general: 'General',
      jellyfin: 'Jellyfin',
      rooms: 'Party rooms',
      chat: 'Chat',
      calls: 'Calls',
      notify: 'Notifications',
      advanced: 'Advanced'
    };
  var lines = function (id) {
    return $(id)
      .value.split('\n')
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);
  };
  var num = function (id) {
    var v = $(id).value.trim();
    return v === '' ? null : Number(v);
  };
  var text = function (id) {
    return function () {
      return $(id).value.trim();
    };
  };
  // each setting: the key the server knows it by, the page it is on, the field an error about it goes under
  var FIELDS = {
    instanceName: {
      page: 'general',
      el: 'instanceName',
      label: 'Server name',
      get: function () {
        return $('instanceName').value;
      }
    },
    reactionSet: {
      page: 'chat',
      el: 'reactionSet',
      label: 'Reactions',
      get: function () {
        return $('reactionSet').value.trim().split(/\s+/).filter(Boolean);
      }
    },
    sevenTv: {
      page: 'chat',
      el: 'sevenSetIds',
      label: 'Emote sets',
      get: function () {
        return { enabled: $('sevenEnabled').checked, setIds: lines('sevenSetIds') };
      }
    },
    historySize: {
      page: 'chat',
      el: 'historySize',
      label: 'Messages kept per room',
      get: function () {
        return parseInt($('historySize').value, 10);
      }
    },
    callStun: {
      page: 'calls',
      el: 'callStun',
      label: 'STUN servers',
      get: function () {
        return lines('callStun');
      }
    },
    relayProbe: {
      page: 'calls',
      el: 'relayProbe',
      label: 'The relay probe',
      get: function () {
        return $('relayProbe').checked;
      }
    },
    partyCopies: {
      page: 'rooms',
      el: 'partyCopies',
      label: 'Party copies',
      get: function () {
        return $('partyCopies').checked;
      }
    },
    roomGraceMin: {
      page: 'rooms',
      el: 'roomGraceMin',
      label: 'Keep an empty room for',
      get: function () {
        return parseInt($('roomGraceMin').value, 10);
      }
    },
    copyCacheGb: {
      page: 'rooms',
      el: 'copyCacheGb',
      label: 'Copy cache',
      get: function () {
        return num('copyCacheGb');
      }
    },
    copyCacheDays: {
      page: 'rooms',
      el: 'copyCacheDays',
      label: 'Delete a cached copy unread for',
      get: function () {
        return num('copyCacheDays');
      }
    },
    jellyfinPublicUrl: {
      page: 'jellyfin',
      el: 'jellyfinPublicUrl',
      label: 'Jellyfin address',
      get: text('jellyfinPublicUrl')
    },
    jellyfinServerUrl: {
      page: 'jellyfin',
      el: 'jellyfinServerUrl',
      label: 'Address this server uses',
      get: text('jellyfinServerUrl')
    },
    jellyfinAuth: {
      page: 'jellyfin',
      el: 'jellyfinAuth',
      label: 'Sign in with Jellyfin',
      get: function () {
        return $('jellyfinAuth').checked;
      }
    },
    adminPassword: { page: 'jellyfin', el: 'adminPassword', label: 'Admin password', secret: true },
    emotePollMin: {
      page: 'chat',
      el: 'emotePollMin',
      label: 'Check 7TV every',
      get: function () {
        return parseInt($('emotePollMin').value, 10);
      }
    },
    klipyKey: { page: 'chat', el: 'klipyKey', label: 'KLIPY app key', secret: true },
    turnKeyId: { page: 'calls', el: 'turnKeyId', label: 'Cloudflare TURN key ID', get: text('turnKeyId') },
    turnKeyToken: { page: 'calls', el: 'turnKeyToken', label: 'Cloudflare TURN API token', secret: true },
    turnUrls: {
      page: 'calls',
      el: 'turnUrls',
      label: 'Your own TURN server',
      get: function () {
        return lines('turnUrls');
      }
    },
    turnSecret: { page: 'calls', el: 'turnSecret', label: 'Its shared secret', secret: true },
    turnTtlS: {
      page: 'calls',
      el: 'turnTtlS',
      label: 'A credential lasts',
      get: function () {
        return parseInt($('turnTtlS').value, 10);
      }
    },
    turnForce: {
      page: 'calls',
      el: 'turnForce',
      label: 'Always use the relay',
      get: function () {
        return $('turnForce').checked;
      }
    },
    ntfyUrl: { page: 'notify', el: 'ntfyUrl', label: 'ntfy server', get: text('ntfyUrl') },
    ntfyTopic: { page: 'notify', el: 'ntfyTopic', label: 'Topic', get: text('ntfyTopic') },
    ntfyToken: { page: 'notify', el: 'ntfyToken', label: 'Access token', secret: true },
    clientIpHeader: {
      page: 'advanced',
      el: 'clientIpHeader',
      label: 'Viewer address header',
      get: text('clientIpHeader')
    }
  };
  // A secret is never shown back: its field is empty, "Saved" beside it while one is kept. It is sent
  // only when typed (a new one) or cleared (""); left alone, the server keeps what it has.
  var cleared = Object.create(null);
  function secretVal(k) {
    var v = $(FIELDS[k].el).value;
    return v ? v : cleared[k] ? '' : undefined;
  }
  function drawSecrets() {
    Object.keys(FIELDS).forEach(function (k) {
      if (!FIELDS[k].secret) return;
      var f = $(FIELDS[k].el),
        kept = f.getAttribute('data-kept') === '1' && !cleared[k];
      f.placeholder = kept ? 'Saved. Type a new one to replace it' : cleared[k] ? 'Cleared when you save' : 'Not set';
      var b = document.querySelector('.clr[data-for="' + k + '"]');
      if (b) b.hidden = !kept;
    });
  }
  [].forEach.call(document.querySelectorAll('.clr'), function (b) {
    b.addEventListener('click', function () {
      var k = b.getAttribute('data-for');
      cleared[k] = true;
      $(FIELDS[k].el).value = '';
      drawSecrets();
      mark();
    });
  });
  drawSecrets();
  function payload() {
    var out = Object.create(null);
    Object.keys(FIELDS).forEach(function (k) {
      out[k] = FIELDS[k].secret ? secretVal(k) : FIELDS[k].get();
    });
    return out;
  }
  // ---- pages ----
  // the drawer over a narrow page: shut with focus inside it (a link was picked), focus goes to its button
  function nav(open) {
    var had = !open && document.body.classList.contains('nav-open') && $('drawer').contains(document.activeElement);
    document.body.classList.toggle('nav-open', !!open);
    $('menu').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (had) $('menu').focus();
  }
  var shown = null;
  function show() {
    var want = location.hash.slice(1);
    if (PAGES.indexOf(want) < 0) want = 'dashboard';
    if (want === shown) return;
    shown = want;
    PAGES.forEach(function (p) {
      $('page-' + p).hidden = p !== want;
      var a = $('nav-' + p);
      if (p === want) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.title = TITLES[want] + ' · ' + document.body.getAttribute('data-name') + ' server';
    nav(false);
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', show);
  show();
  $('menu').addEventListener('click', function () {
    nav(!document.body.classList.contains('nav-open'));
  });
  $('scrim').addEventListener('click', function () {
    nav(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && document.body.classList.contains('nav-open')) {
      nav(false);
      $('menu').focus();
    }
  });
  // ---- what is saved, and what isn't yet ----
  var saved = payload();
  function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  function changedPages() {
    var now = payload(),
      out = Object.create(null);
    Object.keys(FIELDS).forEach(function (k) {
      if (!same(now[k], saved[k])) out[FIELDS[k].page] = true;
    });
    return out;
  }
  function mark() {
    var ch = changedPages(),
      any = Object.keys(ch).length > 0;
    PAGES.forEach(function (p) {
      $('nav-' + p).classList.toggle('changed', !!ch[p]);
    });
    $('unsaved').hidden = !any;
    return any;
  }
  $('adminForm').addEventListener('input', mark);
  $('adminForm').addEventListener('change', mark);
  window.addEventListener('beforeunload', function (e) {
    if (mark()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  // the dashboard's summary, from what is saved
  function summary() {
    $('sumName').textContent = saved.instanceName;
    var r = $('sumRooms');
    r.textContent = '';
    if (saved.jellyfinPublicUrl) r.textContent = 'On, with Jellyfin at ' + saved.jellyfinPublicUrl;
    else {
      r.appendChild(document.createTextNode('Off: no Jellyfin address is set. '));
      var a = document.createElement('a');
      a.href = '#jellyfin';
      a.textContent = 'Set it under Jellyfin';
      r.appendChild(a);
    }
    $('sumCopies').textContent = saved.partyCopies ? 'Allowed in party rooms' : 'Not allowed: everything streams';
    $('roomsOff').hidden = !!saved.jellyfinPublicUrl;
    document.body.setAttribute('data-name', saved.instanceName);
    $('brandName').textContent = saved.instanceName;
  }
  summary();
  // the two lines the server writes (the emotes it has, how callers connect), again after a save
  function refreshStatus() {
    return __wpAdminFetch(location.pathname.replace(/^\/+/, '/'), { cache: 'no-store' })
      .then(function (r) {
        return r.ok ? r.text() : '';
      })
      .then(function (html) {
        if (!html) return;
        var doc = new DOMParser().parseFromString(html, 'text/html');
        ['emoteStatus', 'iceStatus', 'sumEmotes', 'sumCalls', 'jfStatus', 'sumJellyfin'].forEach(function (id) {
          var n = doc.getElementById(id);
          if (n) $(id).textContent = n.textContent;
        });
      })
      .catch(function () {});
  }
  // ---- save ----
  var toastT = null;
  function toast(text) {
    var t = $('toast');
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(function () {
      t.classList.remove('on');
    }, 3300);
  }
  function clearErrors() {
    Object.keys(FIELDS).forEach(function (k) {
      var f = $(FIELDS[k].el),
        e = $(FIELDS[k].el + 'Err');
      f.removeAttribute('aria-invalid');
      if (e) e.textContent = '';
    });
    [].forEach.call(document.querySelectorAll('.saveNote'), function (n) {
      n.textContent = '';
      n.className = 'note saveNote';
    });
  }
  // the server names the setting first ("historySize must be ..."): said under that field, in its own words
  function showError(msg) {
    var key = String(msg).split(/[ .]/)[0],
      f = FIELDS[key];
    if (!f) {
      [].forEach.call(document.querySelectorAll('.saveNote'), function (n) {
        n.textContent = "Couldn't save: " + msg;
        n.className = 'note saveNote bad';
      });
      return;
    }
    var text = f.label + String(msg).slice(String(msg).indexOf(' '));
    if (location.hash.slice(1) !== f.page) {
      location.hash = '#' + f.page;
      show();
    }
    var field = $(f.el),
      e = $(f.el + 'Err');
    field.setAttribute('aria-invalid', 'true');
    if (e) e.textContent = text;
    [].forEach.call(document.querySelectorAll('.saveNote'), function (n) {
      n.textContent = 'Not saved: ' + text;
      n.className = 'note saveNote bad';
    });
    field.focus();
  }
  // the sign-in ended and could not be renewed (a typed one, or no administrator any more): what is
  // typed here stays, and signing in again in another tab makes Save work in this one
  function signedOut() {
    [].forEach.call(document.querySelectorAll('.saveNote'), function (n) {
      n.textContent = 'Not saved: your sign-in here ended. ';
      n.className = 'note saveNote bad';
      var a = document.createElement('a');
      a.href = location.pathname.replace(/^\/+/, '/');
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Sign in again';
      n.appendChild(a);
      n.appendChild(document.createTextNode(' (a new tab), then press Save here.'));
    });
  }
  // The Jellyfin address, asked from this browser as viewers' browsers will ask it: its server Id goes
  // with the save, so the server can tell the same Jellyfin when it has to find its own way to it.
  function jellyfinFromHere(url) {
    var c = $('jfCheck');
    c.className = 'note';
    c.textContent = '';
    if (!url) return Promise.resolve('');
    c.textContent = 'Asking Jellyfin at ' + url + ' from this browser…';
    var ctrl = window.AbortController ? new AbortController() : null,
      t = setTimeout(function () {
        if (ctrl) ctrl.abort();
      }, 8000);
    return fetch(url.replace(/\/+$/, '') + '/System/Info/Public', {
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined
    })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(
        function (j) {
          clearTimeout(t);
          if (!j || typeof j.Id !== 'string') throw new Error('not a Jellyfin');
          c.className = 'note ok';
          c.textContent = 'This browser reaches Jellyfin “' + (j.ServerName || j.Id) + '” there.';
          return j.Id.toLowerCase().replace(/-/g, '');
        },
        function (e) {
          clearTimeout(t);
          c.className = 'note bad';
          c.textContent =
            "This browser can't reach Jellyfin there (" +
            (e && e.name === 'AbortError' ? 'no answer' : (e && e.message) || 'blocked') +
            "): viewers' browsers need to.";
          return null;
        }
      ); // (the Id saved stays: an address no browser checked can't take it away)
  }
  function save() {
    var btns = document.querySelectorAll('.save'),
      body = payload();
    clearErrors();
    [].forEach.call(btns, function (b) {
      b.disabled = true;
    });
    var ask =
      body.jellyfinPublicUrl !== saved.jellyfinPublicUrl
        ? jellyfinFromHere(body.jellyfinPublicUrl)
        : Promise.resolve(null);
    ask
      .then(function (id) {
        if (id !== null) body.jellyfinId = id; // (null: the address didn't change, or this browser can't say: its Id stays)
        return __wpAdminFetch(location.pathname.replace(/^\/+/, '/'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
      })
      .then(function (r) {
        if (r.status === 401) return { out: true };
        return r.json().then(
          function (j) {
            return { ok: r.ok, j: j };
          },
          function () {
            return { ok: false, j: { error: 'the server answered ' + r.status } };
          }
        );
      })
      .then(
        function (res) {
          if (res.out) {
            signedOut();
            return;
          }
          if (!res.ok) {
            showError(res.j.error || 'failed');
            return;
          }
          var kept = res.j.secrets || {};
          Object.keys(FIELDS).forEach(function (k) {
            if (!FIELDS[k].secret) return;
            $(FIELDS[k].el).value = '';
            $(FIELDS[k].el).setAttribute('data-kept', kept[k] ? '1' : '');
            delete body[k];
          });
          cleared = Object.create(null);
          drawSecrets();
          delete body.jellyfinId;
          saved = body;
          mark();
          summary();
          toast('Settings saved.');
          refreshStatus();
        },
        function () {
          showError('the server could not be reached');
        }
      )
      .then(function () {
        [].forEach.call(btns, function (b) {
          b.disabled = false;
        });
      });
  }
  $('adminForm').addEventListener('submit', function (e) {
    e.preventDefault();
    save();
  });
  // a field's error goes once it is edited
  Object.keys(FIELDS).forEach(function (k) {
    var f = $(FIELDS[k].el);
    f.addEventListener('input', function () {
      f.removeAttribute('aria-invalid');
      var e = $(FIELDS[k].el + 'Err');
      if (e) e.textContent = '';
    });
  });
  // ---- chat: the reactions as they will look; 7TV, asked again now ----
  function renderPreview() {
    var p = $('preview');
    p.textContent = '';
    FIELDS.reactionSet.get().forEach(function (e) {
      p.appendChild(document.createTextNode(e + ' '));
    });
  }
  $('reactionSet').addEventListener('input', renderPreview);
  renderPreview();
  $('refreshEmotes').addEventListener('click', function () {
    var b = this,
      m = $('refreshMsg');
    b.disabled = true;
    m.textContent = 'Asking 7TV…';
    m.className = 'note';
    __wpAdminFetch(location.pathname.replace(/^\/+/, '/').replace(/\/$/, '') + '/refresh-emotes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        m.textContent = j.ok
          ? j.changed
            ? 'Updated to rev ' + j.emoteRev + ': ' + j.count + ' emotes. Viewers already have them.'
            : j.count + ' emotes, unchanged.'
          : 'Refresh failed.';
        m.className = 'note ' + (j.ok ? 'ok' : 'bad');
        refreshStatus();
      })
      .catch(function () {
        m.textContent = 'Refresh failed.';
        m.className = 'note bad';
      })
      .then(function () {
        b.disabled = false;
      });
  });
})();
