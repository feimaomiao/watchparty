/* Party copies: the manager dialog (every copy), and the download settings in the page's Settings.
 * A part of local-copy.js (its header says what party copies are), which loads it beside itself at
 * the dialog's first open; they share window.__wpLocalCopyApp (LC). ES5 only. */
(function () {
  'use strict';
  var LC = window.__wpLocalCopyApp;
  var ahead = LC.ahead,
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
    GRACE_MS = LC.GRACE_MS,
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
    supports = LC.supports;

  // -- the manager, a dialog: every copy held here. The download settings are in the page's Settings
  // (room-home.js), drawn by settingsInto; the dialog's Settings link opens them there --
  LC.dlg = null;
  var dlgT = null,
    opener = null, // what had the keyboard as it opened
    focusClose = false; // (the first render after openManager puts focus on its ×)
  function openManager() {
    ensureStyles();
    if (!LC.dlg) {
      opener = document.activeElement;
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
      // the watched countdown and the free space (not while a picker is open)
      var f = document.activeElement;
      if (LC.dlg && !st.job && !(f && f.tagName === 'SELECT' && LC.dlg.contains(f))) renderManager();
    }, 5000);
    focusClose = !(document.activeElement && LC.dlg.contains(document.activeElement));
    renderManager();
  }
  // keep: focus stays where it goes next (the page's Settings); else it goes back to what the dialog was
  // opened from (Copies… in Settings), or to the room's Shows button when that has gone
  function close(keep) {
    clearInterval(dlgT);
    focusClose = false;
    if (LC.dlg) {
      var had = LC.dlg.contains(document.activeElement);
      LC.dlg.remove();
      LC.dlg = null;
      if (keep || !(had || !document.activeElement || document.activeElement === document.body)) return;
      var back = [opener, document.getElementById('wp-showsbtn')].filter(function (b) {
        return b && b !== document.body && b.getClientRects().length;
      })[0];
      if (back) back.focus();
    }
  }
  // The dialog's Settings: the page's own, at its downloads (the dialog closes: the sheet is under it)
  function openSettings() {
    close(true);
    window.__wpHost.openSettings('downloads');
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
    if (t.name === 'wp-lc-download') {
      st.note = '';
      setStreamOnly(!t.checked); // (off: stops a download under way)
    } else if (t.name === 'wp-lc-play') {
      setPref('wp_lc_play', t.checked ? 'copy' : 'stream');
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
  // where copies are kept: this browser's private storage, or a folder (the one picked before, else asked for)
  function pickStore(kind) {
    if (kind === storeKind()) return;
    if (kind === 'folder') {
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
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Party copies');
    var head = box.appendChild(el('div', 'wp-lc-head'));
    head.appendChild(el('b', null, 'Party copies'));
    var x = head.appendChild(el('button', 'wp-lc-x'));
    x.appendChild(el('span', 'material-icons', 'close')).setAttribute('aria-hidden', 'true'); // (the page's icon font)
    x.setAttribute('data-lc', 'close');
    x.setAttribute('data-focus', 'close');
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

    var gear = intro.appendChild(el('a', 'wp-lc-link', 'Download settings'));
    gear.href = '#settings';
    gear.setAttribute('data-lc', 'settings');
    gear.setAttribute('data-focus', 'settings');
    intro.insertBefore(document.createTextNode(' '), gear);

    var panel = box.appendChild(el('div', 'wp-lc-panel'));
    renderCopiesTab(panel, streamOnly());
    if (focusClose) focus = 'close';
    focusClose = false;
    // (the total's line is written in place: what copies may use changes by itself as the disk fills)
    var tot = was && was.querySelector('[data-lc-total]'),
      total = box.querySelector('[data-lc-total]');
    if (tot && total && tot.textContent !== total.textContent) tot.textContent = total.textContent;
    if (was && looks(was) === looks(box)) {
      if (focus === 'close' && !LC.dlg.contains(document.activeElement)) {
        var fx = LC.dlg.querySelector('[data-lc="close"]');
        if (fx) fx.focus({ preventScroll: true });
      }
      return;
    }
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
              : "None yet. What the room's list holds downloads by itself; Download now (Settings, Shows) starts the next one at once."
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
      box.addEventListener('change', function (e) {
        onChange(e);
        renderSettingsBox(true); // (at once: what one sets changes what the others say)
      });
      box.addEventListener('click', function (e) {
        var b = e.target.closest('[data-lc]'),
          a = b && b.getAttribute('data-lc');
        if (a === 'pick') pickFolder();
        else if (a === 'store') pickStore(b.value);
      });
    }
    LC.setBox = box;
    renderSettingsBox(true);
  }
  // Built aside and swapped in only when it differs (as the dialog); the control that had the keyboard
  // has it again after a rebuild (the one with the same name, and for a choice's button the same value)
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
        '[name="' + mine.name + '"]' + (mine.tagName === 'BUTTON' ? '[value="' + mine.value + '"]' : '')
      );
      if (again) again.focus({ preventScroll: true });
    }
  }
  // Settings, in two groups: this viewer's for this room (every room keeps its own, and everyone in it
  // picks their own), then for every room in this browser
  function renderSettingsTab(box, so) {
    box.appendChild(el('h4', null, 'For you, in this room'));
    tick(
      box,
      'wp-lc-download',
      !so,
      'Download party copies',
      so
        ? 'Streaming only: nothing downloads or plays from a copy. Copies you have stay until you delete them.'
        : "What the room will watch, ahead of time, so it doesn't stall."
    );
    if (so) return;
    renderRoomSettings(box);
    box.appendChild(el('h4', null, 'For you, in every room'));
    renderBrowserSettings(box);
    var how = box.appendChild(el('a', 'wp-lc-link wp-set-foot', 'How downloads work'));
    how.href = LC.BASE + '/help.html#downloads';
    how.target = '_blank';
    how.rel = 'noopener';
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
        var t = f != null ? fmtBytes(f) + ' free in this browser' : '';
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
    var lk = LC.link() || { usual: 0, now: 0, fits: 0 },
      p = LC.levelPick(),
      over = p !== 'auto' && lk.fits && (p === 0 || p > lk.fits);
    var note = over
      ? 'More than your connection usually carries (' + fmtRate(lk.fits) + ' fits): a movie in parts may stop to load.'
      : p === 0
        ? 'Exactly as on the server: a 4K movie is often 20–80 GB.'
        : lk.usual
          ? 'Your connection usually carries ' +
            fmtRate(lk.usual) +
            (lk.now ? ' (' + fmtRate(lk.now) + ' right now).' : '.')
          : "Your connection hasn't been measured yet.";
    var ql = pick(
      box,
      'Quality',
      note,
      'wp-lc-quality',
      p === 'auto' ? 'auto' : String(p),
      [
        ['auto', 'Auto: ' + fmtRate(LC.autoLevel())],
        ['0', 'Original']
      ].concat(
        LC.host()
          .levels()
          .map(function (b) {
            return [String(b), fmtRate(b)];
          })
      )
    );
    if (over) ql.querySelector('small').className = 'wp-lc-warn';
    tick(box, 'wp-lc-play', playCopies(), 'Play from my copy', 'Off: stream from the server even when you have one.');
    pick(box, 'Episodes to keep ahead', '', 'wp-lc-ahead', String(ahead()), [
      ['0', 'None'],
      ['1', '1 episode'],
      ['2', '2 episodes'],
      ['3', '3 episodes'],
      ['5', '5 episodes']
    ]);
    tick(
      box,
      'wp-lc-stream-share',
      shareOn(),
      'Download ahead while I stream',
      'Only when the stream can spare the connection.',
      !ahead()
    );
  }
  // this browser's, whichever room: how much copies may take, where they are kept, when watched ones go
  function renderBrowserSettings(box) {
    var set = String(LC.budgetSet()),
      opts = ['2', '5', '10', '20', '40', '80', '160'],
      kind = storeKind(),
      free = freeText();
    if (opts.indexOf(set) < 0) opts.push(set);
    pick(
      box,
      'Storage limit',
      fmtBytes(LC.usedBytes()) + ' used' + (free ? ', ' + free : '') + '.',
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
    // (a folder whose permission is lost: asked for at the Party copies dialog's top)
    var row = item(
      box,
      'Save copies in',
      !supports('folder')
        ? 'A folder needs desktop Chrome or Edge.'
        : kind === 'folder'
          ? (st.folderName ? '“' + st.folderName + '”. ' : '') + 'The browser may ask for access again after a restart.'
          : ''
    );
    var seg = row.appendChild(el('div', 'wp-lay-seg'));
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', 'Save copies in');
    [
      ['browser', 'This browser'],
      ['folder', 'A folder']
    ].forEach(function (o) {
      var b = seg.appendChild(el('button', null, o[1]));
      b.type = 'button';
      b.name = 'wp-lc-store';
      b.value = o[0];
      b.disabled = !supports(o[0]);
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', kind === o[0] ? 'true' : 'false');
      b.setAttribute('data-lc', 'store');
    });
    if (supports('folder') && kind === 'folder') {
      var pk = row.firstChild.appendChild(el('button', 'wp-lc-b wp-lc-sm', 'Choose another folder…'));
      pk.type = 'button';
      pk.setAttribute('data-lc', 'pick');
    }
    pick(box, "Episodes I've watched", '', 'wp-lc-clean', cleanOn() ? 'on' : 'off', [
      ['on', 'Delete after ' + Math.round(GRACE_MS / 60000) + ' minutes'],
      ['off', 'Keep']
    ]);
    pick(box, "Movies I've watched", '', 'wp-lc-movies', pref('wp_lc_movie_days', '0'), [
      ['1', 'Delete after a day'],
      ['7', 'Delete after a week'],
      ['30', 'Delete after a month'],
      ['0', 'Keep']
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
    var wait = copyMeta(rec).kind === 'episode' ? (cleanOn() ? GRACE_MS : 0) : movieMs();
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
  // a setting in the sheet, as its others are (room.css .wp-set-item): its name and at most a short line
  // about it at the left; its control goes at the right
  function item(box, label, note, tag) {
    var row = box.appendChild(el(tag || 'div', 'wp-set-item')),
      n = row.appendChild(el('span', 'wp-set-name', label));
    if (note) n.appendChild(el('small', null, note));
    return row;
  }
  // ...one that is on or off: all of the row is its tick's label
  function tick(box, name, on, label, note, disabled) {
    var i = item(box, label, note, 'label').appendChild(el('input'));
    i.type = 'checkbox';
    i.name = name;
    i.checked = !!on;
    i.disabled = !!disabled;
  }
  // ...one of a list
  function pick(box, label, note, name, value, opts) {
    var row = item(box, label, note),
      s = row.appendChild(el('select', 'wp-set-sel'));
    s.name = name;
    s.setAttribute('aria-label', label);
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
    return row;
  }

  LC.openManager = openManager;
  LC.renderManager = renderManager;
  LC.settingsInto = settingsInto;
  (LC.parts = LC.parts || {}).dialog = true;
})();
