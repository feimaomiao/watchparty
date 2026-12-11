/* Party copies: the manager dialog (this item, the settings, every copy).
 * A part of local-copy.js (its header says what party copies are), which loads it beside itself at
 * the dialog's first open; they share window.__wpLocalCopyApp (LC). ES5 only. */
(function () {
  'use strict';
  var LC = window.__wpLocalCopyApp;
  var LONG_PAUSE_MS = LC.LONG_PAUSE_MS,
    SHARE = LC.SHARE,
    ahead = LC.ahead,
    api = LC.api,
    askPlan = LC.askPlan,
    byIndex = LC.byIndex,
    cleanOn = LC.cleanOn,
    copiesTotal = LC.copiesTotal,
    copyMeta = LC.copyMeta,
    download = LC.download,
    el = LC.el,
    emit = LC.emit,
    ensureStyles = LC.ensureStyles,
    explain = LC.explain,
    fmtBytes = LC.fmtBytes,
    fmtRate = LC.fmtRate,
    folderHandle = LC.folderHandle,
    followStreamedOn = LC.followStreamedOn,
    freeSpace = LC.freeSpace,
    getItem = LC.getItem,
    graceMs = LC.graceMs,
    groupCopies = LC.groupCopies,
    idbDo = LC.idbDo,
    idle = LC.idle,
    idleOn = LC.idleOn,
    jget = LC.jget,
    jobProgress = LC.jobProgress,
    langKey = LC.langKey,
    loadIndex = LC.loadIndex,
    markWatched = LC.markWatched,
    movieMs = LC.movieMs,
    onScreen = LC.onScreen,
    planCurrent = LC.planCurrent,
    planText = LC.planText,
    playCopies = LC.playCopies,
    pref = LC.pref,
    quality = LC.quality,
    realLang = LC.realLang,
    recState = LC.recState,
    refreshSlot = LC.refreshSlot,
    remove = LC.remove,
    removeMany = LC.removeMany,
    revoke = LC.revoke,
    setPref = LC.setPref,
    share = LC.share,
    shareOn = LC.shareOn,
    showId = LC.showId,
    showLangs = LC.showLangs,
    slotBusy = LC.slotBusy,
    slotSrc = LC.slotSrc,
    slotText = LC.slotText,
    smallBps = LC.smallBps,
    st = LC.st,
    stop = LC.stop,
    setStreamOnly = LC.setStreamOnly,
    storeKind = LC.storeKind,
    streamOnly = LC.streamOnly,
    supports = LC.supports,
    syncPref = LC.syncPref,
    trackName = LC.trackName,
    watchedPct = LC.watchedPct;

  // -- the manager, one dialog under two tabs: Copies (this item, every copy held here) and Settings
  // (what this room's are; then this browser's, for every room) --
  LC.dlg = null;
  var dlgItem = null;
  var dlgT = null;
  var dlgTab = 'copies'; // the tab shown: 'copies' or 'settings' (it opens on Copies)
  function openManager(itemId) {
    ensureStyles();
    dlgItem = itemId || dlgItem || st.lastItem;
    if (!LC.dlg) {
      LC.dlg = el('div', 'wp-lc-back');
      LC.dlg.setAttribute('data-wp-lc', 'manager');
      LC.dlg.addEventListener('mousedown', function (e) {
        if (e.target === LC.dlg) close();
      });
      ['keydown', 'keyup', 'keypress'].forEach(function (k) {
        LC.dlg.addEventListener(k, function (e) {
          if (k === 'keydown' && e.key === 'Escape') close();
          else if (
            k === 'keydown' &&
            (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
            e.target.getAttribute &&
            e.target.getAttribute('role') === 'tab'
          ) {
            // the two tabs: an arrow goes to the other one, and focus with it
            showTab(dlgTab === 'copies' ? 'settings' : 'copies');
            var nt = LC.dlg && LC.dlg.querySelector('[data-focus="tab-' + dlgTab + '"]');
            if (nt) nt.focus();
          }
          e.stopPropagation();
        });
      });
      LC.dlg.addEventListener('click', onClick);
      LC.dlg.addEventListener('change', onChange);
      document.body.appendChild(LC.dlg);
      dlgTab = 'copies';
    }
    if (!st.idx && st.idxErr !== 'unsupported') loadIndex(false);
    syncPref(); // (another browser may have changed it)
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
  function showTab(tab) {
    dlgTab = tab === 'settings' ? 'settings' : 'copies';
    renderManager();
    var box = LC.dlg && LC.dlg.querySelector('.wp-lc-dlg');
    if (box) box.scrollTop = 0;
  }
  function onClick(e) {
    var b = e.target.closest('[data-lc]');
    if (!b) return;
    var a = b.getAttribute('data-lc'),
      id = b.getAttribute('data-id');
    if (a === 'close') close();
    else if (a === 'tab') showTab(b.getAttribute('data-tab'));
    else if (a === 'download') download(id);
    else if (a === 'stop') stop();
    else if (a === 'delete') remove(id);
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
      idle.quietUntil = 0;
      setStreamOnly(t.value === 'on'); // (stops a download under way)
    } else if (t.name === 'wp-lc-play') {
      setPref('wp_lc_play', t.value);
      emit();
    } else if (t.name === 'wp-lc-ahead') {
      setPref('wp_lc_ahead', t.value);
      idle.quietUntil = 0;
      emit();
    } else if (t.name === 'wp-lc-idle') {
      setPref('wp_lc_idle', t.checked ? 'on' : 'off');
      idle.quietUntil = 0;
      emit();
    } else if (t.name === 'wp-lc-stream-share') {
      setPref('wp_lc_stream_share', t.checked ? 'on' : 'off');
      share.retryAt = 0;
      emit();
    } else if (t.name === 'wp-lc-follow-streamed') {
      setPref('wp_lc_follow_streamed', t.checked ? 'on' : 'off');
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
      var it = dlgItem; // its plan follows; a download under way doesn't
      if (it && !(st.job && st.job.itemId === it)) {
        delete st.plans[it];
        askPlan(it, null, true);
      }
      emit();
    } else if (t.name === 'wp-lc-audio') {
      var id = t.getAttribute('data-id'),
        want = +t.value,
        plan = st.plans[id],
        tr = byIndex(plan && plan.audios, want);
      getItem(id).then(function (item) {
        if (tr && realLang(tr.lang)) setPref(langKey(item), tr.lang); // the show's sound (or the movie's)
        delete st.plans[id];
        askPlan(id, want, true);
        renderManager();
      });
    } else if (t.name === 'wp-lc-show') {
      setPref(langKey({ Id: t.getAttribute('data-id') }), t.value);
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
    // here, over both tabs. The pop-up that says so sends people to this dialog, whatever tab it shows
    // and whether or not this room is Streaming only.
    if (st.idxErr === 'permission') {
      var perm = box.appendChild(
        el('div', 'wp-lc-note wp-lc-warn wp-lc-perm', 'The copies folder needs permission again. ')
      );
      var al = perm.appendChild(el('button', 'wp-lc-b wp-lc-pri', 'Allow access to the folder'));
      al.setAttribute('data-lc', 'allow');
      al.setAttribute('data-focus', 'allow');
    }

    var tabs = box.appendChild(el('div', 'wp-lc-tabs'));
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Party copies');
    [
      ['copies', 'Copies'],
      ['settings', 'Settings']
    ].forEach(function (t) {
      var b = tabs.appendChild(el('button', null, t[1])),
        on = dlgTab === t[0];
      b.type = 'button';
      b.id = 'wp-lc-tab-' + t[0];
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.setAttribute('aria-controls', 'wp-lc-panel');
      b.tabIndex = on ? 0 : -1; // (one stop for Tab; the arrows move between the two)
      b.setAttribute('data-lc', 'tab');
      b.setAttribute('data-tab', t[0]);
      b.setAttribute('data-focus', 'tab-' + t[0]);
    });
    var panel = box.appendChild(el('div', 'wp-lc-panel'));
    panel.id = 'wp-lc-panel';
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', 'wp-lc-tab-' + dlgTab);

    var so = streamOnly();
    if (dlgTab === 'settings') renderSettingsTab(panel, so);
    else renderCopiesTab(panel, so);
    if (was && looks(was) === looks(box)) return;
    LC.dlg.innerHTML = '';
    LC.dlg.appendChild(box);
    box.scrollTop = top;
    if (focus) {
      var f = LC.dlg.querySelector('[data-focus="' + focus + '"]');
      if (f) f.focus({ preventScroll: true });
    }
  }
  // Copies: the item the dialog was opened on, then everything this browser holds
  function renderCopiesTab(box, so) {
    var di = dlgItem && st.items[dlgItem];
    if (so) {
    } // (this item: nothing to download)
    else if (di && (di.Type === 'Series' || di.Type === 'Season')) renderShow(box, di);
    else if (dlgItem) renderItem(box, dlgItem);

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
  // Settings, under whose they are: this room's (in this browser), then this browser's for every room
  function renderSettingsTab(box, so) {
    box.appendChild(el('div', 'wp-lc-h', LC.inRoom() ? 'In this room' : 'Downloads'));
    box.appendChild(
      el(
        'div',
        'wp-lc-note',
        LC.inRoom()
          ? 'Yours alone: every room keeps its own, and everyone in it picks their own.'
          : 'For your account, in every browser, outside party rooms (each party room keeps its own choice).'
      )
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
    box.appendChild(el('div', 'wp-lc-h', 'In this browser, for every room'));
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
    var small = quality() === 'small';
    radio(
      box,
      'wp-lc-quality',
      'small',
      small,
      'Smaller — 1080p, ' + fmtRate(smallBps()),
      "A quarter or less of a 4K or Blu-ray movie's size: the server re-encodes it as it downloads. Grain looks a little softer and HDR becomes SDR. Files already about this small come down as they are."
    );
    radio(
      box,
      'wp-lc-quality',
      'full',
      !small,
      'Original quality',
      'The picture exactly as it is on the server (a 4K movie is often 20–80 GB).'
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
    if (!LC.inRoom())
      check(
        box,
        'wp-lc-idle',
        idleOn(),
        'Also while Jellyfin is open and idle',
        'For series you watch from copies: from your Next Up episode on, once no video has played for a minute, or the player has been paused for ' +
          Math.round(LONG_PAUSE_MS / 60000) +
          ' minutes. One tab at a time.',
        !ahead()
      );
    if (!LC.inRoom())
      check(
        box,
        'wp-lc-follow-streamed',
        followStreamedOn(),
        'Also for series I stream in a watch party',
        'Streaming an episode in a party counts as watching its series from copies, so the next ones download while idle. Not a series whose copies you deleted all at once.',
        !ahead() || !idleOn()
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
  // A series or season page: the show's sound, one language for every episode's copy. The menu
  // lists the languages its episodes have sound in (asked once per show: all its episodes'
  // streams, ~1 MB for 250 episodes).
  var showAsk = {};
  function renderShow(box, item) {
    var sid = showId(item),
      have = st.shows[sid],
      cur = pref(langKey({ Id: sid }), '');
    box.appendChild(el('div', 'wp-lc-sec', 'This show'));
    var c = box.appendChild(el('div', 'wp-lc-card'));
    c.appendChild(el('div', 'wp-lc-name', (item.Type === 'Series' ? item.Name : item.SeriesName) || '…'));
    if (!have) {
      c.appendChild(el('div', 'wp-lc-note', 'Asking Jellyfin…'));
      if (!showAsk[sid]) {
        showAsk[sid] = true;
        jget('Shows/' + sid + '/Episodes', { UserId: api().getCurrentUserId(), Fields: 'MediaStreams' })
          .then(
            function (j) {
              st.shows[sid] = showLangs(j.Items);
            },
            function () {
              st.shows[sid] = { total: 0, langs: [], err: true };
            }
          )
          .then(function () {
            delete showAsk[sid];
            renderManager();
          });
      }
      return;
    }
    var opts = [['', "The server's choice"]].concat(
      have.langs.map(function (l) {
        return [
          l.lang,
          trackName({ lang: l.lang }) +
            ' — ' +
            (l.n === have.total
              ? l.n === 1
                ? 'the one episode'
                : 'all ' + l.n + ' episodes'
              : l.n + ' of ' + have.total + ' episodes')
        ];
      })
    );
    if (
      cur &&
      !have.langs.some(function (l) {
        return l.lang === cur;
      })
    )
      opts.push([cur, trackName({ lang: cur }) + ' — no episode has it']);
    var snd = c.appendChild(el('label', 'wp-lc-snd'));
    snd.appendChild(el('span', null, 'Sound'));
    pick(snd, 'wp-lc-show', cur, opts).setAttribute('data-id', sid);
    var nm = trackName({ lang: cur }),
      got = have.langs.filter(function (l) {
        return l.lang === cur;
      })[0],
      miss = have.total - (got ? got.n : 0);
    if (have.err)
      c.appendChild(el('div', 'wp-lc-note wp-lc-warn', "Couldn't ask Jellyfin which languages this show has."));
    else if (!have.langs.length)
      c.appendChild(el('div', 'wp-lc-note', 'No episode says which language its sound is in, so the server picks.'));
    c.appendChild(
      el(
        'div',
        'wp-lc-note',
        cur
          ? 'Episodes download with the ' +
              nm +
              ' sound' +
              (miss > 0 ? ' (the ' + (miss === 1 ? 'one' : miss) + " without it: the server's choice)" : '') +
              '.' +
              (st.liveAudio ? ' A copy saved with another sound plays ' + nm + ' live from the server instead.' : '')
          : "Episodes download with the sound Jellyfin picks for you: your audio language in its settings, else each file's default track."
      )
    );
    c.appendChild(
      el(
        'div',
        'wp-lc-note',
        "Picking a sound in an episode's Party copy dialog, or in Jellyfin's player while a copy plays, sets it here too. It applies from the next episode you start."
      )
    );
  }
  function renderItem(box, itemId) {
    var rec = st.idx && st.idx.copies[itemId],
      plan = st.plans[itemId],
      job = st.job && st.job.itemId === itemId ? st.job : null;
    if (plan && !planCurrent(plan)) plan = null;
    var item = st.items[itemId] || (plan && plan.item);
    box.appendChild(el('div', 'wp-lc-sec', 'This ' + (item && item.Type === 'Episode' ? 'episode' : 'movie')));
    var c = box.appendChild(el('div', 'wp-lc-card'));
    c.appendChild(
      el(
        'div',
        'wp-lc-name',
        rec ? rec.name : item ? (item.SeriesName ? item.SeriesName + ' — ' : '') + item.Name : '…'
      )
    );
    var btns = el('div', 'wp-lc-btns');
    var btn = function (label, act, pri) {
      var b = btns.appendChild(el('button', 'wp-lc-b' + (pri ? ' wp-lc-pri' : ''), label));
      b.setAttribute('data-lc', act);
      b.setAttribute('data-id', itemId);
      b.setAttribute('data-focus', act);
      return b;
    };
    if (job) {
      var pg = jobProgress(job);
      var bar = c.appendChild(el('div', 'wp-lc-bar')).appendChild(el('i'));
      bar.style.width = (pg.pct || 0) + '%';
      bar.setAttribute('data-lc-bar', job.itemId);
      c.appendChild(el('div', 'wp-lc-note', pg.text)).setAttribute('data-lc-prog', job.itemId);
      if (job.source === 'cache' || job.source === 'shared')
        c.appendChild(
          el(
            'div',
            'wp-lc-note',
            job.source === 'cache'
              ? 'The watch party server already has this conversion: downloading its copy.'
              : "Someone else's conversion of this is under way on the server: downloading along with it."
          )
        );
      if (job.rec && job.rec.kind !== 'original')
        c.appendChild(
          el('div', 'wp-lc-note', "A converted copy can't resume: stopping (or closing the tab) starts it over.")
        );
      btn('Stop', 'stop');
    } else if (rec && recState(rec) === 'done') {
      c.appendChild(
        el(
          'div',
          'wp-lc-note wp-lc-ok',
          'Saved · ' +
            fmtBytes(rec.bytes) +
            ' · ' +
            (rec.kind === 'original'
              ? 'the original file'
              : rec.cap
                ? 'smaller (1080p, ' + fmtRate(rec.cap) + ')'
                : rec.reencode
                  ? 're-encoded by the server'
                  : 'converted for this browser') +
            (rec.audio && (rec.audio.name || rec.audio.lang) ? ' · sound: ' + (rec.audio.name || rec.audio.lang) : '') +
            (st.playing === itemId ? ' · playing now' : '')
        )
      );
      if (!playCopies())
        c.appendChild(el('div', 'wp-lc-note wp-lc-warn', 'Not used: "Stream from the server anyway" is on.'));
      btn('Delete', 'delete');
    } else if (rec && recState(rec) === 'stale') {
      c.appendChild(
        el('div', 'wp-lc-note wp-lc-warn', "The library file changed since this copy was made, so it isn't used.")
      );
      btn('Download again', 'download', true);
      btn('Delete', 'delete');
    } else {
      if (rec)
        c.appendChild(
          el(
            'div',
            'wp-lc-note',
            rec.kind === 'original'
              ? 'Stopped at ' + fmtBytes(rec.bytes) + (rec.expected ? ' of ' + fmtBytes(rec.expected) : '') + '.'
              : 'Stopped.'
          )
        );
      if (!plan) {
        c.appendChild(el('div', 'wp-lc-note', 'Asking Jellyfin…'));
        askPlan(itemId);
      } else if (plan.how === 'refuse')
        c.appendChild(el('div', 'wp-lc-note wp-lc-warn', plan.why && plan.why.length > 12 ? plan.why : planText(plan)));
      else {
        var tracks = (plan.audios || []).filter(function (t) {
          return !t.external;
        });
        if (tracks.length > 1) {
          var snd = c.appendChild(el('label', 'wp-lc-snd'));
          snd.appendChild(el('span', null, 'Sound'));
          var sel = snd.appendChild(el('select', 'wp-lc-sel'));
          sel.name = 'wp-lc-audio';
          sel.setAttribute('data-id', itemId);
          sel.setAttribute('data-focus', 'audio');
          sel.disabled = !!st.job;
          tracks.forEach(function (t) {
            var o = sel.appendChild(el('option', null, t.title));
            o.value = String(t.index);
            if (plan.audio && plan.audio.index === t.index) o.selected = true;
          });
          if (item && item.Type === 'Episode') snd.appendChild(el('span', null, 'for the whole show'));
        }
        c.appendChild(el('div', 'wp-lc-note' + (plan.reencode && !plan.cap ? ' wp-lc-warn' : ''), planText(plan)));
        if (plan.quality === 'small' && plan.resuming && plan.how === 'original')
          c.appendChild(
            el('div', 'wp-lc-note', 'Resuming the original you started. Delete it first for a Smaller copy instead.')
          );
        else if (plan.quality === 'small' && !plan.cap && !plan.reencode)
          c.appendChild(
            el('div', 'wp-lc-note', "Already about as small as Smaller would make it, so it isn't re-encoded.")
          );
        var size = plan.expected || plan.estimate;
        c.appendChild(
          el(
            'div',
            'wp-lc-note',
            size
              ? (plan.expected ? '' : 'About ') +
                  fmtBytes(size) +
                  (plan.cap && plan.sourceSize ? ' (the original: ' + fmtBytes(plan.sourceSize) + ')' : '') +
                  '.'
              : 'Size unknown.'
          )
        );
        var busy = null;
        if (plan.how === 'convert') {
          refreshSlot(false, plan);
          busy = slotBusy();
        }
        btn(
          rec && rec.kind === 'original' && plan.how === 'original' ? 'Resume' : 'Download',
          'download',
          true
        ).disabled = !!st.job || !!busy;
        if (st.job) c.appendChild(el('div', 'wp-lc-note', 'Another download is running.'));
        else if (busy) c.appendChild(el('div', 'wp-lc-note wp-lc-warn', slotText(busy)));
        else if (plan.how === 'convert' && st.slot && st.slot.v && st.slot.v.ready && st.slot.src === slotSrc(plan.url))
          c.appendChild(el('div', 'wp-lc-note wp-lc-ok', 'Already converted on the watch party server: no wait.'));
      }
      if (rec) btn('Delete', 'delete');
    }
    c.appendChild(btns);
  }

  LC.openManager = openManager;
  LC.renderManager = renderManager;
  (LC.parts = LC.parts || {}).dialog = true;
})();
