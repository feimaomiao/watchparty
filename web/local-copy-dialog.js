/* Party copies: the manager dialog (the settings, every copy).
 * A part of local-copy.js (its header says what party copies are), which loads it beside itself at
 * the dialog's first open; they share window.__wpLocalCopyApp (LC). ES5 only. */
(function () {
  'use strict';
  var LC = window.__wpLocalCopyApp;
  var SHARE = LC.SHARE,
    ahead = LC.ahead,
    cleanOn = LC.cleanOn,
    copiesTotal = LC.copiesTotal,
    copyMeta = LC.copyMeta,
    el = LC.el,
    emit = LC.emit,
    ensureStyles = LC.ensureStyles,
    explain = LC.explain,
    fmtBytes = LC.fmtBytes,
    fmtRate = LC.fmtRate,
    folderHandle = LC.folderHandle,
    freeSpace = LC.freeSpace,
    graceMs = LC.graceMs,
    groupCopies = LC.groupCopies,
    idbDo = LC.idbDo,
    loadIndex = LC.loadIndex,
    markWatched = LC.markWatched,
    movieMs = LC.movieMs,
    onScreen = LC.onScreen,
    playCopies = LC.playCopies,
    pref = LC.pref,
    recState = LC.recState,
    remove = LC.remove,
    removeMany = LC.removeMany,
    revoke = LC.revoke,
    setPref = LC.setPref,
    share = LC.share,
    shareOn = LC.shareOn,
    st = LC.st,
    stop = LC.stop,
    setStreamOnly = LC.setStreamOnly,
    storeKind = LC.storeKind,
    streamOnly = LC.streamOnly,
    supports = LC.supports,
    watchedPct = LC.watchedPct;

  // -- the manager, a dialog: every copy held here. The download settings are in the page's Settings
  // (room-home.js), drawn by settingsInto; the dialog's Settings link opens them there --
  LC.dlg = null;
  var dlgT = null;
  function openManager() {
    ensureStyles();
    if (!LC.dlg) {
      LC.dlg = el('div', 'wp-lc-back');
      LC.dlg.setAttribute('data-wp-lc', 'manager');
      LC.dlg.addEventListener('mousedown', function (e) {
        if (e.target === LC.dlg) close();
      });
      ['keydown', 'keyup', 'keypress'].forEach(function (k) {
        LC.dlg.addEventListener(k, function (e) {
          if (k === 'keydown' && e.key === 'Escape') close();
          e.stopPropagation();
        });
      });
      LC.dlg.addEventListener('click', onClick);
      LC.dlg.addEventListener('change', onChange);
      document.body.appendChild(LC.dlg);
    }
    if (!st.idx && st.idxErr !== 'unsupported') loadIndex(false);
    clearInterval(dlgT);
    dlgT = setInterval(function () {
      // the slot note (not while a picker is open)
      var f = document.activeElement;
      if (LC.dlg && !st.job && !(f && f.tagName === 'SELECT' && LC.dlg.contains(f))) renderManager();
    }, 5000);
    renderManager();
  }
  function close() {
    clearInterval(dlgT);
    if (LC.dlg) {
      LC.dlg.remove();
      LC.dlg = null;
    }
  }
  // The dialog's Settings: the page's own, at its downloads (the dialog closes: the sheet is under it)
  function openSettings() {
    var host = window.__wpHost;
    if (!host || !host.openSettings) return;
    close();
    host.openSettings('downloads');
  }
  function onClick(e) {
    var b = e.target.closest('[data-lc]');
    if (!b) return;
    var a = b.getAttribute('data-lc'),
      id = b.getAttribute('data-id');
    if (a === 'close') close();
    else if (a === 'settings') {
      e.preventDefault(); // (the page's Settings, by its own way there: not by the link's #settings)
      openSettings();
    } else if (a === 'delete') remove(id);
    else if (a === 'delroll') LC.removeRoll(id).then(emit, emit);
    else if (a === 'watched' || a === 'unwatched') markWatched(id, a === 'watched');
    else if (a === 'delgroup') {
      // a season or a series: a second click confirms
      var key = b.getAttribute('data-key');
      if (confirmDel.key === key && Date.now() < confirmDel.until) {
        confirmDel.key = null;
        removeMany(b.getAttribute('data-ids').split(','), b.getAttribute('data-series') || null);
      } else {
        confirmDel.key = key;
        confirmDel.until = Date.now() + CONFIRM_MS;
        clearTimeout(confirmDel.t);
        confirmDel.t = setTimeout(renderManager, CONFIRM_MS + 100);
        renderManager();
      }
    } else if (a === 'allow') loadIndex(true);
    else if (a === 'pick') pickFolder();
  }
  // (kept here, not in the dialog: it rebuilds every few seconds)
  var CONFIRM_MS = 4000,
    confirmDel = { key: null, until: 0, t: null };
  function onChange(e) {
    var t = e.target;
    if (t.name === 'wp-lc-store') {
      if (t.value === 'folder') {
        folderHandle().then(function (h) {
          if (h) {
            setPref('wp_lc_store', 'folder');
            switchStore();
          } else pickFolder();
        }, pickFolder);
      } else {
        setPref('wp_lc_store', 'browser');
        switchStore();
      }
    } else if (t.name === 'wp-lc-stream-only') {
      st.note = '';
      setStreamOnly(t.value === 'on'); // (stops a download under way)
    } else if (t.name === 'wp-lc-play') {
      setPref('wp_lc_play', t.value);
      emit();
    } else if (t.name === 'wp-lc-ahead') {
      setPref('wp_lc_ahead', t.value);
      emit();
    } else if (t.name === 'wp-lc-stream-share') {
      setPref('wp_lc_stream_share', t.checked ? 'on' : 'off');
      share.retryAt = 0;
      emit();
    } else if (t.name === 'wp-lc-movies') {
      setPref('wp_lc_movie_days', t.value);
      emit();
    } else if (t.name === 'wp-lc-clean') {
      setPref('wp_lc_clean', t.value);
      emit();
    } else if (t.name === 'wp-lc-budget') {
      setPref('wp_lc_budget_gb', t.value);
      LC.budgetChanged();
    } else if (t.name === 'wp-lc-quality') {
      setPref('wp_lc_quality', t.value);
      emit();
    }
  }
  function pickFolder() {
    if (!supports('folder')) return;
    window.showDirectoryPicker({ id: 'wp-copies', mode: 'readwrite' }).then(
      function (h) {
        return idbDo('readwrite', function (s) {
          return s.put(h, 'folder');
        }).then(function () {
          setPref('wp_lc_store', 'folder');
          st.folderName = h.name;
          switchStore(true);
        });
      },
      function () {
        renderManager();
      }
    );
  }
  function switchStore(interactive) {
    if (st.job) stop('store');
    Object.keys(st.urls).forEach(revoke);
    st.idx = null;
    st.idxErr = null;
    return loadIndex(!!interactive);
  }

  // Built aside and swapped in only when it differs from what's shown: it's asked for every few
  // seconds and on every change (a slot poll, an index save), and a needless rebuild flickers (hover,
  // scroll, a line filled in late).
  function renderManager() {
    renderSettingsBox();
    if (!LC.dlg) return;
    var focus =
      document.activeElement && LC.dlg.contains(document.activeElement)
        ? document.activeElement.getAttribute('data-focus')
        : null;
    var was = LC.dlg.querySelector('.wp-lc-dlg'),
      top = was ? was.scrollTop : 0; // (kept: a rebuild mustn't scroll it back up)
    var box = el('div', 'wp-lc-dlg');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Party copies');
    var head = box.appendChild(el('div', 'wp-lc-head'));
    head.appendChild(el('b', null, 'Party copies'));
    var x = head.appendChild(el('button', 'wp-lc-x'));
    x.appendChild(el('span', 'material-icons', 'close')).setAttribute('aria-hidden', 'true'); // (the page's icon font)
    x.setAttribute('data-lc', 'close');
    x.setAttribute('aria-label', 'Close');
    var intro = box.appendChild(
      el(
        'div',
        'wp-lc-note',
        'This browser downloads what the room will watch and plays its own copy, in step with everyone. Keep this tab open while it downloads. '
      )
    );
    var how = intro.appendChild(el('a', 'wp-lc-link', 'How downloads work'));
    how.href = LC.BASE + '/help.html#downloads';
    how.target = '_blank';
    how.rel = 'noopener';
    if (st.note) box.appendChild(el('div', 'wp-lc-note' + (/failed/.test(st.note) ? ' wp-lc-warn' : ''), st.note));
    // The copies folder lost its permission (the browser asks again after a restart): the way back is
    // here. The pop-up that says so sends people to this dialog, whether or not this room is Streaming
    // only.
    if (st.idxErr === 'permission') {
      var perm = box.appendChild(
        el('div', 'wp-lc-note wp-lc-warn wp-lc-perm', 'The copies folder needs permission again. ')
      );
      var al = perm.appendChild(el('button', 'wp-lc-b wp-lc-pri', 'Allow access to the folder'));
      al.setAttribute('data-lc', 'allow');
      al.setAttribute('data-focus', 'allow');
    }

    if (window.__wpHost && window.__wpHost.openSettings) {
      var gear = intro.appendChild(el('a', 'wp-lc-link', 'Download settings'));
      gear.href = '#settings';
      gear.setAttribute('data-lc', 'settings');
      gear.setAttribute('data-focus', 'settings');
      intro.insertBefore(document.createTextNode(' '), gear);
    }

    var panel = box.appendChild(el('div', 'wp-lc-panel'));
    renderCopiesTab(panel, streamOnly());
    if (was && looks(was) === looks(box)) return;
    LC.dlg.innerHTML = '';
    LC.dlg.appendChild(box);
    box.scrollTop = top;
    if (focus) {
      var f = LC.dlg.querySelector('[data-focus="' + focus + '"]');
      if (f) f.focus({ preventScroll: true });
    }
  }
  // Copies: everything this browser holds
  function renderCopiesTab(box, so) {
    box.appendChild(el('div', 'wp-lc-sec', 'Your copies'));
    var list = box.appendChild(el('div', 'wp-lc-card'));
    var copies = st.idx
      ? Object.keys(st.idx.copies).map(function (k) {
          return st.idx.copies[k];
        })
      : [];
    if (!copies.length)
      list.appendChild(
        el(
          'div',
          'wp-lc-note',
          st.idx
            ? so
              ? 'None.'
              : "None yet. What the room's list holds downloads by itself; Download now (Shows, in the room) starts the next one at once."
            : st.idxErr
              ? "Can't read the copies: " + explain({ code: st.idxErr })
              : 'Loading…'
        )
      );
    var g = groupCopies(copies),
      two = function (n) {
        return ('0' + n).slice(-2);
      };
    g.movies.forEach(function (rec) {
      copyRow(list, rec, rec.name, false);
    });
    g.series.forEach(function (s) {
      var all = [],
        sid = null;
      s.seasons.forEach(function (se) {
        se.rows.forEach(function (r) {
          all.push(r.rec.itemId);
          sid = sid || r.rec.seriesId || null;
        });
      });
      groupRow(
        list,
        s.name,
        s.count + ' episode' + (s.count === 1 ? '' : 's') + ' · ' + fmtBytes(s.bytes),
        all,
        'series:' + s.key,
        sid,
        false
      );
      s.seasons.forEach(function (se) {
        if (s.seasons.length > 1)
          groupRow(
            list,
            'Season ' + se.season,
            se.rows.length + ' · ' + fmtBytes(se.bytes),
            se.rows.map(function (r) {
              return r.rec.itemId;
            }),
            'season:' + s.key + ':' + se.season,
            null,
            true
          );
        se.rows.forEach(function (r) {
          copyRow(list, r.rec, 'S' + two(se.season) + 'E' + two(r.episode) + (r.title ? ' · ' + r.title : ''), true);
        });
      });
    });
    if (copies.length) list.appendChild(el('div', 'wp-lc-note', copiesTotal())).setAttribute('data-lc-total', '');
    // the movies in pieces here (local-copy-roll.js; not opened for 14 days, they go by themselves)
    var rolls =
      st.idx && st.idx.rolls
        ? Object.keys(st.idx.rolls).map(function (k) {
            return st.idx.rolls[k];
          })
        : [];
    if (rolls.length) {
      box.appendChild(el('div', 'wp-lc-sec', 'Movies in parts'));
      var rl = box.appendChild(el('div', 'wp-lc-card'));
      rolls.forEach(function (r) {
        var row = rl.appendChild(el('div', 'wp-lc-row')),
          held = r.init || 0;
        Object.keys(r.parts || {}).forEach(function (i) {
          held += r.parts[i] || 0;
        });
        row.appendChild(el('span', null, r.name || 'A movie')).title = r.name || '';
        row.appendChild(el('small', null, 'in pieces: ' + fmtBytes(held)));
        var d = row.appendChild(el('button', 'wp-lc-b wp-lc-sm', 'Delete'));
        d.setAttribute('data-lc', 'delroll');
        d.setAttribute('data-id', r.itemId);
      });
    }
  }
  // -- the download settings in the page's Settings sheet (room-home.js renderDownloads): drawn into
  // `box` at once and again on every change, as the dialog is (the same controls, the same handlers) --
  LC.setBox = null;
  function settingsInto(box) {
    ensureStyles();
    if (!box._wpLc) {
      box._wpLc = true;
      box.addEventListener('change', onChange);
      box.addEventListener('click', function (e) {
        var b = e.target.closest('[data-lc]');
        if (b && b.getAttribute('data-lc') === 'pick') pickFolder();
      });
    }
    LC.setBox = box;
    renderSettingsBox(true);
  }
  // Built aside and swapped in only when it differs (as the dialog); the control that had the keyboard
  // has it again after a rebuild (a radio, a tick: the one with the same name and value)
  function renderSettingsBox(force) {
    var box = LC.setBox;
    if (!box || !document.body.contains(box)) return;
    if (!force && box.offsetParent === null) return; // (Settings is closed: drawn when it opens)
    var f = document.activeElement,
      mine = f && box.contains(f) ? f : null;
    if (mine && mine.tagName === 'SELECT' && !force) return; // (a picker that is open: not under it)
    var made = el('div', 'wp-lc-set');
    renderSettingsTab(made, streamOnly());
    var was = box.firstChild;
    if (was && looks(was) === looks(made)) return;
    box.innerHTML = '';
    box.appendChild(made);
    if (mine && mine.name) {
      var again = box.querySelector(
        '[name="' + mine.name + '"]' + (mine.type === 'radio' ? '[value="' + mine.value + '"]' : '')
      );
      if (again) again.focus({ preventScroll: true });
    }
  }
  // Settings, under whose they are: this room's (in this browser), then this browser's for every room
  function renderSettingsTab(box, so) {
    box.appendChild(el('div', 'wp-lc-h', 'For this room'));
    box.appendChild(
      el('div', 'wp-lc-note', 'Yours alone: every room keeps its own, and everyone in it picks their own.')
    );
    radio(
      box,
      'wp-lc-stream-only',
      'off',
      !so,
      'Download party copies',
      "What the room's list holds, ahead of the room; Download now starts the next one at once."
    );
    radio(
      box,
      'wp-lc-stream-only',
      'on',
      so,
      'Streaming only',
      'Nothing downloads and nothing plays from a copy: everything streams from the server. Copies you already have stay until you delete them.'
    );
    if (so) return;
    renderRoomSettings(box);
    box.appendChild(el('div', 'wp-lc-h', 'For every room'));
    renderBrowserSettings(box);
  }
  // what a built dialog shows: its markup, and its controls' state (a property, not in the markup)
  function looks(box) {
    var s = box.innerHTML;
    [].forEach.call(box.querySelectorAll('input, select'), function (i) {
      s += '|' + i.checked + i.disabled + i.value;
    });
    return s;
  }
  // the browser store's free space: asked at most every FREE_MS, shown from the last answer (an
  // answer that changes what it says builds the dialog again)
  var FREE_MS = 5000,
    free = { text: '', at: 0, kind: null };
  function freeText() {
    if (free.kind !== storeKind()) free = { text: '', at: 0, kind: storeKind() }; // (a folder: none)
    if (Date.now() - free.at >= FREE_MS) {
      free.at = Date.now();
      freeSpace().then(function (f) {
        var t = f != null ? fmtBytes(f) + ' free for copies in this browser.' : '';
        if (t !== free.text) {
          free.text = t;
          renderManager();
        }
      });
    }
    return free.text;
  }
  // this room's, in this browser: the quality, whether a copy plays, the episodes kept ahead
  function renderRoomSettings(box) {
    box.appendChild(el('div', 'wp-lc-sec', 'Quality'));
    var lk = LC.link() || { usual: 0, now: 0, fits: 0 },
      h = LC.host(),
      levels = h && h.levels ? h.levels() : [],
      p = LC.levelPick();
    var ql = box.appendChild(el('label', 'wp-lc-snd'));
    ql.appendChild(el('span', null, 'Copies at'));
    pick(
      ql,
      'wp-lc-quality',
      p === 'auto' ? 'auto' : String(p),
      [
        ['auto', 'Auto: ' + fmtRate(LC.autoLevel()) + ' (recommended)'],
        ['0', 'Original quality']
      ].concat(
        levels.map(function (b) {
          return [String(b), fmtRate(b)];
        })
      )
    );
    box.appendChild(
      el(
        'div',
        'wp-lc-note',
        lk.usual
          ? 'Your connection to the server usually carries ' +
              fmtRate(lk.usual) +
              (lk.now ? ' (' + fmtRate(lk.now) + ' right now)' : '') +
              ', measured from what this browser downloaded. Auto picks the most it carries, up to 5 Mbps, when a copy begins; a copy keeps that level.'
          : "Your connection to the server hasn't been measured yet: Auto uses 5 Mbps until it is (from what this browser downloads)."
      )
    );
    var over = p !== 'auto' && lk.fits && (p === 0 || p > lk.fits);
    if (over)
      box.appendChild(
        el(
          'div',
          'wp-lc-note wp-lc-warn',
          'More than your connection usually carries (' +
            fmtRate(lk.fits) +
            ' fits): a movie in parts may stop to load. Whole copies and episodes ahead just take longer.'
        )
      );
    box.appendChild(
      el(
        'div',
        'wp-lc-note',
        p === 0
          ? 'The picture exactly as it is on the server (a 4K movie is often 20–80 GB).'
          : 'The server re-encodes a file over the level as it downloads (1080p from 4 Mbps, 720p below, 4K kept from 20 Mbps; HDR becomes SDR). Files already about this small come down as they are.'
      )
    );

    box.appendChild(el('div', 'wp-lc-sec', 'When I have a copy'));
    radio(
      box,
      'wp-lc-play',
      'copy',
      playCopies(),
      'Play my copy',
      'Nothing streams from the server; the group stays in sync.'
    );
    radio(box, 'wp-lc-play', 'stream', !playCopies(), 'Stream from the server anyway', '');

    box.appendChild(el('div', 'wp-lc-sec', 'Next episodes'));
    var nx = box.appendChild(el('label', 'wp-lc-snd'));
    nx.appendChild(el('span', null, 'Keep'));
    pick(nx, 'wp-lc-ahead', String(ahead()), [
      ['0', 'no episodes'],
      ['1', '1 episode'],
      ['2', '2 episodes'],
      ['3', '3 episodes'],
      ['5', '5 episodes']
    ]);
    nx.appendChild(el('span', null, 'ahead downloaded'));
    box.appendChild(
      el(
        'div',
        'wp-lc-note',
        "They download in this tab, one at a time, while you watch from a copy. Downloading pauses while you stream (unless ticked below; it picks up where it stopped) and slows down while you're in a call."
      )
    );
    check(
      box,
      'wp-lc-stream-share',
      shareOn(),
      'Also while I stream, when the stream can spare it',
      'At full speed once the stream holds the rest of the episode, and slowly while it has over ' +
        Math.round(SHARE.startS / 60) +
        ' minutes buffered. It stops the moment the stream runs low, stalls or jumps.',
      !ahead()
    );
  }
  // this browser's, whichever room: how much copies may take, where they are kept, when watched ones go
  function renderBrowserSettings(box) {
    box.appendChild(el('div', 'wp-lc-sec', 'Storage'));
    var bg = box.appendChild(el('label', 'wp-lc-snd')),
      set = String(LC.budgetSet()),
      opts = ['2', '5', '10', '20', '40', '80', '160'];
    if (opts.indexOf(set) < 0) opts.push(set);
    bg.appendChild(el('span', null, 'Party copies may use up to'));
    pick(
      bg,
      'wp-lc-budget',
      set,
      opts
        .sort(function (a, b) {
          return a - b;
        })
        .map(function (g) {
          return [g, g + ' GB'];
        })
    );
    bg.appendChild(el('span', null, 'here (' + fmtBytes(LC.usedBytes()) + ' used)'));
    box.appendChild(
      el(
        'div',
        'wp-lc-note',
        'A movie in parts keeps as much of itself ahead of the room as this leaves, and deletes what the room has watched; a whole movie (Shows, in the room) has to fit. Episodes ahead stop short of it too.'
      )
    );

    box.appendChild(el('div', 'wp-lc-sec', 'Save copies in'));
    var kind = storeKind();
    radio(
      box,
      'wp-lc-store',
      'browser',
      kind === 'browser',
      "This browser's private storage",
      supports('browser') ? '' : 'Not available in this browser.',
      !supports('browser')
    );
    var fl = radio(
      box,
      'wp-lc-store',
      'folder',
      kind === 'folder',
      'A folder on this computer' + (st.folderName && kind === 'folder' ? ': ' + st.folderName : ''),
      supports('folder')
        ? 'You see the files in Finder/Explorer. The browser may ask again for access after a restart.'
        : 'Needs desktop Chrome or Edge.',
      !supports('folder')
    );
    if (supports('folder') && kind === 'folder') {
      var pk = fl.appendChild(el('button', 'wp-lc-b', 'Choose folder…'));
      pk.setAttribute('data-lc', 'pick');
      pk.style.marginLeft = '8px';
    }
    box.appendChild(el('div', 'wp-lc-note', freeText())); // (its permission, when lost: asked for at the dialog's top)

    box.appendChild(el('div', 'wp-lc-sec', 'After I watch'));
    radio(
      box,
      'wp-lc-clean',
      'on',
      cleanOn(),
      "Delete an episode's copy once I've watched it",
      'Played past ' +
        Math.round(watchedPct() * 100) +
        '% from your copy, or marked watched under Copies: deleted ' +
        Math.round(graceMs() / 60000) +
        ' min after it was last on screen.'
    );
    radio(box, 'wp-lc-clean', 'off', !cleanOn(), 'Keep episodes', '');
    var mv = box.appendChild(el('label', 'wp-lc-snd'));
    mv.appendChild(el('span', null, "Movies I've watched:"));
    pick(mv, 'wp-lc-movies', pref('wp_lc_movie_days', '0'), [
      ['0', 'keep them'],
      ['1', 'delete a day later'],
      ['7', 'delete a week later'],
      ['30', 'delete a month later']
    ]);
  }
  function copyRow(list, rec, label, sub) {
    var row = list.appendChild(el('div', 'wp-lc-row' + (sub ? ' wp-lc-sub' : '')));
    row.setAttribute('data-copy', rec.itemId);
    row.appendChild(el('span', null, label)).title = rec.name || label;
    var s = recState(rec),
      live = st.job && st.job.itemId === rec.itemId;
    row.appendChild(
      el(
        'small',
        null,
        live
          ? 'downloading'
          : s === 'done'
            ? fmtBytes(rec.bytes) + watchedNote(rec)
            : s === 'stale'
              ? 'outdated'
              : 'stopped at ' + fmtBytes(rec.bytes)
      )
    );
    if (s === 'done' && !live) {
      var w = row.appendChild(el('button', 'wp-lc-b wp-lc-sm', rec.watched ? 'Unmark' : 'Mark watched'));
      w.setAttribute('data-lc', rec.watched ? 'unwatched' : 'watched');
      w.setAttribute('data-id', rec.itemId);
      w.title = rec.watched
        ? 'Not watched after all: keep this copy'
        : 'Watched: this copy then goes like one played to the end (only here, not in Jellyfin)';
    }
    var d = row.appendChild(el('button', 'wp-lc-b wp-lc-sm', 'Delete'));
    d.setAttribute('data-lc', 'delete');
    d.setAttribute('data-id', rec.itemId);
  }
  // a season or a series, with one Delete for all of it (a second click within CONFIRM_MS does it)
  function groupRow(list, label, note, ids, key, seriesId, sub) {
    var row = list.appendChild(el('div', 'wp-lc-row wp-lc-grp' + (sub ? ' wp-lc-sub' : '')));
    row.setAttribute('data-group', key);
    row.appendChild(el('span', null, label));
    row.appendChild(el('small', null, note));
    var sure = confirmDel.key === key && Date.now() < confirmDel.until;
    var d = row.appendChild(
      el(
        'button',
        'wp-lc-b wp-lc-sm' + (sure ? ' wp-lc-danger' : ''),
        sure
          ? 'Delete ' + ids.length + ' cop' + (ids.length === 1 ? 'y' : 'ies') + '?'
          : sub
            ? 'Delete season'
            : 'Delete all'
      )
    );
    d.setAttribute('data-lc', 'delgroup');
    d.setAttribute('data-key', key);
    d.setAttribute('data-ids', ids.join(','));
    if (seriesId) d.setAttribute('data-series', seriesId);
  }
  // what happens to a watched copy, and when
  function watchedNote(rec) {
    if (!rec.watched) return '';
    var wait = copyMeta(rec).kind === 'episode' ? (cleanOn() ? graceMs() : 0) : movieMs();
    if (!wait || onScreen(rec.itemId, Date.now())) return ' · watched';
    var left = Math.max(0, wait - (Date.now() - (rec.seen || rec.watched))) / 1000;
    return (
      ' · watched, deleted in ' +
      (left >= 2 * 86400
        ? Math.round(left / 86400) + ' days'
        : left >= 5400
          ? Math.round(left / 3600) + ' h'
          : Math.max(1, Math.round(left / 60)) + ' min')
    );
  }
  function check(box, name, on, label, note, disabled) {
    var l = box.appendChild(el('label', 'wp-lc-opt'));
    var i = l.appendChild(el('input'));
    i.type = 'checkbox';
    i.name = name;
    i.checked = !!on;
    i.disabled = !!disabled;
    i.setAttribute('data-focus', name);
    var t = l.appendChild(el('div'));
    t.appendChild(el('div', null, label));
    if (note) t.appendChild(el('div', 'wp-lc-note', note));
    return t;
  }
  function pick(parent, name, value, opts) {
    var s = parent.appendChild(el('select', 'wp-lc-sel'));
    s.name = name;
    s.setAttribute('data-focus', name);
    if (
      !opts.some(function (o) {
        return o[0] === value;
      })
    )
      opts = opts.concat([[value, value]]);
    opts.forEach(function (o) {
      var x = s.appendChild(el('option', null, o[1]));
      x.value = o[0];
      if (o[0] === value) x.selected = true;
    });
    return s;
  }
  function radio(box, name, value, on, label, note, disabled) {
    var l = box.appendChild(el('label', 'wp-lc-opt'));
    var i = l.appendChild(el('input'));
    i.type = 'radio';
    i.name = name;
    i.value = value;
    i.checked = !!on;
    i.disabled = !!disabled;
    i.setAttribute('data-focus', name + '-' + value);
    var t = l.appendChild(el('div'));
    t.appendChild(el('div', null, label));
    if (note) t.appendChild(el('div', 'wp-lc-note', note));
    return t;
  }

  LC.openManager = openManager;
  LC.renderManager = renderManager;
  LC.settingsInto = settingsInto;
  (LC.parts = LC.parts || {}).dialog = true;
})();
