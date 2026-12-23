/* Party room: the room editor (New room, Edit room) and the homepage (its side panel, its rooms, and
 * Settings: the viewer's own name and color).
 * A part of room.js (its header says what the page does): room.html loads it after room.js, whose
 * window.__wpRoomApp (R) it shares. ES5 only. */
(function () {
  'use strict';
  var R = window.__wpRoomApp;
  var $ = R.$,
    BASE = R.BASE,
    cardLine = R.cardLine,
    err = R.err,
    jf = R.jf,
    send = R.send,
    setPref = R.setPref,
    showInfo = R.showInfo,
    signOut = R.signOut;

  // -- the room editor (New room on the homepage, Edit room in a room): a name, and the shows
  // with where each starts (season and episode; the default is the adder's Jellyfin Next Up) --
  function makeEditor(box, init, opt) {
    box.innerHTML = '';
    // each part under its own heading: the name, what the room watches, then its settings
    var lbl = function (text, forEl) {
      var l = document.createElement(forEl ? 'label' : 'div');
      l.className = 'wp-ed-lbl';
      l.textContent = text;
      if (forEl) {
        forEl.id = 'wp-ed-' + Math.random().toString(36).slice(2, 8);
        l.htmlFor = forEl.id;
      }
      return l;
    };
    var name = document.createElement('input');
    name.type = 'text';
    name.className = 'wp-ed-name';
    name.maxLength = 60;
    name.value = init.name || '';
    name.placeholder = 'e.g. Friday Movie Night';
    name.title = 'A named room stays until someone deletes it';
    var list = document.createElement('div'),
      rows = [];
    var find = document.createElement('div');
    find.className = 'wp-ed-find';
    var q = document.createElement('input');
    q.type = 'search';
    q.placeholder = 'Add a show or a movie…';
    q.autocomplete = 'off';
    q.setAttribute('aria-label', 'Add a show or a movie: search Jellyfin');
    var res = document.createElement('div');
    res.className = 'wp-ed-res';
    res.hidden = true;
    find.appendChild(q);
    find.appendChild(res);
    var note = document.createElement('div');
    note.className = 'wp-ed-note';
    note.hidden = true;
    note.textContent =
      'In parts or whole is what this browser downloads of a movie, in this room: everyone picks their own (Shows, in the room). One that plays as it is comes whole either way.';
    function noted() {
      note.hidden = !rows.some(function (r) {
        return r.movie;
      });
    }
    var access = opt.access ? accessPicker(init) : null,
      settings = opt.settings === false ? null : roomSettings(init.meta); // (a room's own: in its Settings)
    var foot = document.createElement('div');
    foot.className = 'wp-ed-foot';
    if (opt.onDelete) {
      var del = R.mkBtn('Delete room', 'Delete it for everyone: its chat, shows and place go too', opt.onDelete);
      del.className = 'wp-danger';
      foot.appendChild(del);
    }
    if (opt.onCancel) foot.appendChild(R.mkBtn('Cancel', '', opt.onCancel));
    var save = R.mkBtn(opt.action, '', function () {
      save.disabled = true;
      var whole = {}; // (this viewer's own, for this room: never sent)
      rows.forEach(function (r) {
        if (r.movie) whole[r.movie] = r.whole;
      });
      var v = {
        name: name.value.trim(),
        shows: rows.map(function (r) {
          return r.movie ? { movie: r.movie } : { series: r.series, next: r.next || null };
        })
      };
      if (settings) {
        var set = settings.get();
        v.dropPause = set.dropPause;
        v.duck = set.duck;
        v.emoteSets = set.emoteSets;
      }
      if (opt.colors) v.theme = opt.colors.get();
      if (access) {
        var a = access.get();
        v.access = a.access;
        v.allowed = a.allowed;
      }
      Promise.resolve(opt.onSave(v, whole)).then(
        function () {
          save.disabled = false;
        },
        function (e) {
          save.disabled = false;
          window.alert("Couldn't save: " + ((e && e.message) || e));
        }
      );
    });
    save.className = 'wp-primary';
    foot.appendChild(save);
    var extras = (opt.colors ? [opt.colors.el] : [])
      .concat(settings ? [settings.el] : [])
      .concat(access ? [access.el] : []);
    if (opt.fold) {
      // (the homepage: a first room needs a name and a show; the rest has good defaults)
      var more = document.createElement('details'),
        sum = document.createElement('summary');
      more.className = 'wp-ed-more';
      sum.innerHTML = '<b>More options</b><span></span>';
      sum.lastChild.textContent =
        (opt.colors ? 'Colors, pausing' : 'Pausing') +
        ' when someone drops, the sound while you talk, emotes' +
        (access ? ', who can join' : '');
      more.appendChild(sum);
      extras.forEach(function (el) {
        more.appendChild(el);
      });
      extras = [more];
    }
    [lbl('Room name', name), name, lbl('Shows and movies'), list, note, find]
      .concat(extras, [foot])
      .forEach(function (el) {
        box.appendChild(el);
      });
    // a movie: its name, how much of it this browser downloads, up, off (no season or episode to pick)
    function addMovieRow(movie, info) {
      if (
        rows.some(function (r) {
          return r.movie === movie;
        })
      )
        return;
      var r = { movie: movie, whole: opt.whole ? opt.whole(movie) : false },
        el = document.createElement('div'),
        nm = document.createElement('b');
      el.className = 'wp-ed-row wp-ed-movie';
      nm.textContent = info ? info.Name : '…';
      function kind(it) {
        return R.wholeSelect(movie, r.whole, it, function (on) {
          r.whole = on;
        });
      }
      var pick = kind(info);
      var up = R.mkIconBtn('arrow_upward', 'Earlier in the list (it downloads first)', function () {
        var k = rows.indexOf(r);
        if (k > 0) {
          rows.splice(k, 1);
          rows.splice(k - 1, 0, r);
          list.insertBefore(el, rows[k].el);
        }
      });
      var rm = R.mkIconBtn('close', 'Take it off', function () {
        rows.splice(rows.indexOf(r), 1);
        list.removeChild(el);
        noted();
      });
      [nm, up, rm, pick].forEach(function (x) {
        el.appendChild(x);
      });
      r.el = el;
      rows.push(r);
      list.appendChild(el);
      noted();
      if (!info)
        R.item(movie).then(
          function (it) {
            nm.textContent = it.Name;
            var now = kind(it);
            el.replaceChild(now, pick);
            pick = now;
          },
          function () {}
        );
    }
    function addRow(series, next, info) {
      if (
        rows.some(function (r) {
          return r.series === series;
        })
      )
        return;
      var r = { series: series, next: next },
        el = document.createElement('div');
      el.className = 'wp-ed-row';
      var nm = document.createElement('b'),
        season = document.createElement('select'),
        ep = document.createElement('select');
      nm.textContent = info ? info.Name : '…';
      var up = R.mkIconBtn('arrow_upward', 'Earlier in the list (its episodes download first)', function () {
        var k = rows.indexOf(r);
        if (k > 0) {
          rows.splice(k, 1);
          rows.splice(k - 1, 0, r);
          list.insertBefore(el, rows[k].el);
        }
      });
      var rm = R.mkIconBtn('close', 'Take it off', function () {
        rows.splice(rows.indexOf(r), 1);
        list.removeChild(el);
      });
      [nm, season, ep, up, rm].forEach(function (x) {
        el.appendChild(x);
      });
      r.el = el;
      rows.push(r);
      list.appendChild(el);
      if (!info)
        R.item(series).then(
          function (it) {
            nm.textContent = it.Name;
          },
          function () {}
        );
      function episodes(seasonId, want) {
        ep.innerHTML = '';
        return jf('/Shows/' + series + '/Episodes?userId=' + R.A.user + '&seasonId=' + seasonId + '&fields=').then(
          function (j) {
            var eps = j.Items || [],
              pick =
                want ||
                (
                  eps.filter(function (e) {
                    return !(e.UserData && e.UserData.Played);
                  })[0] ||
                  eps[0] ||
                  {}
                ).Id;
            eps.forEach(function (e) {
              ep.appendChild(
                new Option(
                  'E' +
                    (e.IndexNumber || '?') +
                    ' ' +
                    (e.Name || '') +
                    (e.UserData && e.UserData.Played ? ' ✓' : '') +
                    R.epWhere(e, R.TL, R.sNow()),
                  e.Id,
                  false,
                  e.Id === pick
                )
              );
            });
            r.next = pick || null;
          }
        );
      }
      // the seasons and the next episode's season at once; then that season's episodes
      var nextAt = r.next;
      Promise.all([
        jf('/Shows/' + series + '/Seasons?userId=' + R.A.user),
        nextAt
          ? R.item(nextAt).then(
              function (it) {
                return it.SeasonId;
              },
              function () {
                return null;
              }
            )
          : null
      ]).then(
        function (got) {
          var seasons = got[0].Items || [],
            sid = got[1];
          seasons.forEach(function (x) {
            season.appendChild(new Option(x.Name || 'Season ' + x.IndexNumber, x.Id));
          });
          sid = sid || (seasons[0] && seasons[0].Id);
          if (!sid) return;
          season.value = sid;
          return episodes(sid, r.next);
        },
        function () {}
      );
      season.addEventListener('change', function () {
        episodes(season.value, null);
      });
      ep.addEventListener('change', function () {
        r.next = ep.value;
      });
    }
    (init.shows || []).forEach(function (x) {
      if (x.movie) addMovieRow(x.movie, showInfo[x.movie]);
      else addRow(x.series, x.next, showInfo[x.series]);
    });
    var t = null,
      seq = 0; // (bumped per request, pick, or clear: a slower older answer never paints over a newer one)
    q.addEventListener('input', function () {
      clearTimeout(t);
      var term = q.value.trim();
      if (term.length < 2) {
        seq++;
        res.hidden = true;
        return;
      }
      t = setTimeout(function () {
        var my = ++seq;
        jf(
          '/Items?userId=' +
            R.A.user +
            '&searchTerm=' +
            encodeURIComponent(term) +
            '&IncludeItemTypes=Series,Movie&Recursive=true&Limit=10&Fields=ProductionYear'
        ).then(
          function (j) {
            if (my !== seq || q.value.trim() !== term) return;
            res.innerHTML = '';
            (j.Items || []).forEach(function (it) {
              var movie = it.Type === 'Movie';
              res.appendChild(
                R.mkBtn(
                  it.Name + (it.ProductionYear ? '  (' + it.ProductionYear + ')' : '') + (movie ? ' — movie' : ''),
                  movie
                    ? 'Add it: everyone downloads it ahead, in parts or whole'
                    : 'Add it, starting at your Jellyfin Next Up',
                  function () {
                    seq++;
                    res.hidden = true;
                    q.value = '';
                    if (movie) {
                      addMovieRow(it.Id, it);
                      return;
                    }
                    R.myNextUp(it.Id).then(
                      function (n) {
                        addRow(it.Id, n, it);
                      },
                      function () {
                        addRow(it.Id, null, it);
                      }
                    );
                  }
                )
              );
            });
            res.hidden = !(j.Items || []).length;
          },
          function () {}
        );
      }, 250);
    });
  }
  // The room's settings (anyone in the room changes them, like its name): party.py's dropPause, duck,
  // emoteSets (the room's own 7TV sets; empty: the server's, from /admin) and gifFilter (while the server has
  // GIF search). set(meta) shows other values in the same fields, but for one in use: typed in, dragged, or a
  // list that may be open. key(field): which setting a field is.
  function roomSettings(meta) {
    var el = document.createElement('div');
    el.className = 'wp-ed-set';
    el.innerHTML = '<b>While you watch</b>';
    var tick = function (text) {
      var l = document.createElement('label'),
        c = document.createElement('input');
      c.type = 'checkbox';
      l.appendChild(c);
      l.appendChild(document.createTextNode(' ' + text));
      el.appendChild(l);
      return c;
    };
    var pause = tick('Pause when someone drops'),
      lower = tick('Lower the movie while your partner talks');
    var row = document.createElement('div'),
      amount = document.createElement('input'),
      shown = document.createElement('span'),
      by = document.createElement('label');
    row.className = 'wp-ed-amount';
    amount.type = 'range';
    amount.min = 3;
    amount.max = 30;
    amount.step = 1;
    by.textContent = 'Lower it by';
    by.htmlFor = amount.id = 'wp-ed-duck';
    row.appendChild(by);
    row.appendChild(amount);
    row.appendChild(shown);
    el.appendChild(row);
    function show() {
      shown.textContent = amount.value + ' dB';
      amount.disabled = !lower.checked;
    }
    amount.addEventListener('input', show);
    lower.addEventListener('change', show);
    var eh = document.createElement('b'),
      sets = document.createElement('input'),
      en = document.createElement('div');
    eh.className = 'wp-ed-sub';
    eh.textContent = '7TV emotes';
    sets.type = 'text';
    sets.className = 'wp-ed-sets';
    sets.autocomplete = 'off';
    sets.spellcheck = false;
    sets.placeholder = "The server's 7TV emotes";
    sets.setAttribute('aria-label', '7TV emote sets for this room');
    en.className = 'wp-ed-note';
    en.textContent = "Up to 5 set links or ids (7tv.app/emote-sets/…). Empty: the server's.";
    [eh, sets, en].forEach(function (x) {
      el.appendChild(x);
    });
    var gifs = document.createElement('div'),
      filter = document.createElement('select');
    gifs.innerHTML =
      '<b class="wp-ed-sub">GIF search</b>' +
      '<div class="wp-ed-note">For everyone’s GIF searches in this room. KLIPY rates its GIFs itself, and one already posted stays.</div>';
    filter.className = 'wp-ed-filter';
    filter.setAttribute('aria-label', 'What GIF search finds in this room');
    R.GIF_FILTERS.forEach(function (f) {
      filter.appendChild(new Option(f[1], f[0]));
    });
    gifs.insertBefore(filter, gifs.lastChild);
    el.appendChild(gifs);
    function set(meta) {
      var duck = R.duckSetting(meta),
        put = function (field, v) {
          if (field !== document.activeElement) field.value = v;
        };
      pause.checked = R.dropPauseOn(meta);
      lower.checked = duck.on;
      put(amount, duck.db);
      show();
      put(sets, ((meta && meta.emoteSets) || []).join(' '));
      put(filter, R.gifFilter(meta));
      gifs.hidden = !R.gifSearch;
    }
    set(meta);
    return {
      el: el,
      set: set,
      get: function () {
        return {
          dropPause: pause.checked,
          duck: { on: lower.checked, db: +amount.value },
          emoteSets: R.parseEmoteSets(sets.value),
          gifFilter: filter.value
        };
      },
      key: function (field) {
        return field === pause ? 'dropPause' : field === sets ? 'emoteSets' : field === filter ? 'gifFilter' : 'duck';
      }
    };
  }
  // Who can join (the room's creator only, 10-31): anyone signed in, or only the people ticked.
  // The names are Jellyfin's accounts (its full list needs an admin's sign-in; else the users shown on
  // Jellyfin's sign-in screen), plus any typed in.
  function accessPicker(init) {
    var el = document.createElement('div'),
      list = init.access === 'list',
      ticked = {};
    (init.allowed || []).forEach(function (n) {
      ticked[n] = true;
    });
    el.className = 'wp-ed-access';
    el.innerHTML = '<b>Who can join</b>';
    var mk = function (val, text) {
      var l = document.createElement('label'),
        r = document.createElement('input');
      r.type = 'radio';
      r.name = 'wp-acc-' + Math.random().toString(36).slice(2, 7);
      r.value = val;
      r.checked = (val === 'list') === list;
      l.appendChild(r);
      l.appendChild(document.createTextNode(' ' + text));
      return { l: l, r: r };
    };
    var any = mk('anyone', 'Anyone signed in'),
      only = mk('list', 'Only these people:');
    only.r.name = any.r.name;
    var people = document.createElement('div');
    people.className = 'wp-ed-people';
    var add = document.createElement('input');
    add.type = 'text';
    add.className = 'wp-ed-addp';
    add.placeholder = 'Someone else? Their Jellyfin user name, then Enter';
    var note = document.createElement('div');
    note.className = 'wp-ed-note';
    note.textContent = 'You can always join. A room needs a name to keep a guest list.';
    [any.l, only.l, people, add, note].forEach(function (x) {
      el.appendChild(x);
    });
    function person(n, on) {
      if (n === R.A.name || people.querySelector('input[value="' + n.replace(/"/g, '') + '"]')) return;
      var l = document.createElement('label'),
        c = document.createElement('input');
      c.type = 'checkbox';
      c.value = n;
      c.checked = !!on;
      l.appendChild(c);
      l.appendChild(document.createTextNode(' ' + n));
      people.appendChild(l);
    }
    function shown() {
      people.hidden = add.hidden = !only.r.checked;
    }
    any.r.addEventListener('change', shown);
    only.r.addEventListener('change', shown);
    add.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var n = add.value.trim();
      if (n) person(n, true);
      add.value = '';
    });
    jf('/Users')
      .then(null, function () {
        return jf('/Users/Public');
      })
      .then(
        function (users) {
          (users || [])
            .map(function (u) {
              return u.Name;
            })
            .sort()
            .forEach(function (n) {
              person(n, ticked[n]);
            });
          Object.keys(ticked).forEach(function (n) {
            person(n, true);
          }); // (typed in before: not in Jellyfin's list)
        },
        function () {
          Object.keys(ticked).forEach(function (n) {
            person(n, true);
          });
        }
      );
    shown();
    return {
      el: el,
      get: function () {
        if (!only.r.checked) return { access: 'anyone', allowed: [] };
        return {
          access: 'list',
          allowed: Array.prototype.filter
            .call(people.querySelectorAll('input'), function (c) {
              return c.checked;
            })
            .map(function (c) {
              return c.value;
            })
        };
      }
    };
  }
  function roomsApi(method, path, body) {
    var h = { 'X-Jellyfin-Token': R.A.token },
      file = body instanceof Blob; // (a picture goes as it is)
    if (body) h['Content-Type'] = file ? body.type : 'application/json';
    return fetch(BASE + path, {
      method: method,
      headers: h,
      body: file ? body : body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    }).then(function (r) {
      if (r.status === 401) throw err('auth', 'not signed in');
      if (!r.ok) {
        var e = err('http', path + ' ' + r.status);
        e.res = r; // (some answers say why: room-gifs.js)
        throw e;
      }
      return r.status === 204 ? null : r.json();
    });
  }
  function renderRoomName() {
    var n = R.roomMeta && R.roomMeta.name ? R.roomMeta.name : '';
    $('wp-roomname').textContent = n;
    if (n) document.title = n + ' · ' + R.appName;
    R.renderInfo(); // (an empty room's lobby says its name)
    renderRoomSet(); // (Settings, if it is up: what someone else set)
  }
  // The editor's dialog (#wp-edit): Edit room in a room, New room on the homepage. Escape is Cancel (a
  // search field with text in it is emptied first, the browser's own); nothing else on the page hears
  // that key press.
  var editClose = null; // what closes the dialog that is up (New room's also frees the page behind it)
  function showEdit(title, note, close) {
    editClose = close;
    $('wp-edit-title').textContent = title;
    $('wp-edit-note').textContent = note || '';
    $('wp-edit-note').hidden = !note;
    $('wp-edit').hidden = false;
  }
  function closeEdit() {
    $('wp-edit').hidden = true;
    $('wp-editor').innerHTML = '';
  }
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || $('wp-edit').hidden) return;
    if (e.target && e.target.type === 'search' && e.target.value) return;
    e.stopImmediatePropagation();
    (editClose || closeEdit)();
  });
  // Edit room, closed: the keyboard is back on the button that opened it
  function closeRoomEdit() {
    closeEdit();
    $('wp-editbtn').focus();
  }
  function openEdit() {
    R.toggleShows(false);
    showEdit('Edit room', '', closeRoomEdit);
    var mine = !R.roomMeta.by || R.roomMeta.by === R.me; // its creator (or nobody's: an unnamed room)
    var opened = R.roomShows().slice(); // what this dialog started from
    makeEditor(
      $('wp-editor'),
      {
        name: R.roomMeta.name || '',
        shows: R.roomShows(),
        access: R.roomMeta.access,
        allowed: R.roomMeta.allowed,
        meta: R.roomMeta
      },
      {
        action: 'Save',
        onCancel: closeRoomEdit,
        settings: false,
        access: mine,
        onDelete: !mine
          ? null
          : function () {
              if (!window.confirm('Delete this room for everyone? Its chat, shows, GIFs and place go too.')) return;
              roomsApi('DELETE', '/rooms/' + R.roomId).then(
                function () {
                  location.href = BASE + '/';
                },
                function (e) {
                  window.alert("Couldn't delete it: " + e.message);
                }
              );
            },
        whole: function (id) {
          return R.pref('wp_lc_whole:' + id, '') === 'on';
        },
        onSave: function (v, whole) {
          Object.keys(whole).forEach(function (id) {
            var lc = window.__wpLocalCopy;
            if (whole[id] === (R.pref('wp_lc_whole:' + id, '') === 'on')) return;
            if (lc && lc.setWhole) lc.setWhole(id, whole[id]);
            else R.setPref('wp_lc_whole:' + id, whole[id] ? 'on' : 'off');
          });
          // one frame: the name, the shows and who can join land together or not at all
          var meta = { type: 'room-meta', name: v.name, shows: R.mergeShows(opened, v.shows, R.roomShows()) };
          if (mine) {
            meta.access = v.access;
            meta.allowed = v.allowed;
          }
          send(meta);
          closeRoomEdit();
        }
      }
    );
    $('wp-editor').querySelector('.wp-ed-name').focus();
  }

  // -- the side panel and Settings, on the homepage and in a room: the menu button (the homepage's, or the
  // room's top bar's) opens the panel, as Jellyfin's is, with you, Rooms, Settings, the server's settings
  // for a Jellyfin administrator, and Sign out. Settings is a sheet from the same edge, at #settings (so
  // Back closes it and a reload keeps it) --
  var inRoom = false;
  function navBtn() {
    return $(inRoom ? 'wp-room-navbtn' : 'wp-navbtn');
  }
  function startNav(room) {
    inRoom = !!room;
    $('wp-home-signout').addEventListener('click', signOut);
    $('wp-nav-admin').href = BASE + '/admin';
    $('wp-set-admin').href = BASE + '/admin';
    startProfile();
    navBtn().addEventListener('click', function () {
      toggleNav();
    });
    $('wp-navscrim').addEventListener('click', function () {
      toggleNav(false);
      go('');
    });
    // Rooms: the homepage's own view, or from a room, the homepage
    $('wp-nav-rooms').addEventListener('click', function () {
      if (inRoom) location.href = BASE + '/';
      else go('');
    });
    $('wp-nav-settings').addEventListener('click', function () {
      go('settings');
    });
    $('wp-me').addEventListener('click', function () {
      go('settings', 'you');
    });
    $('wp-nav-admin').addEventListener('click', function () {
      toggleNav(false);
    });
    $('wp-settings-back').addEventListener('click', function () {
      if (onPhone.matches && atPart && parts().length > 1) {
        toList(); // (a phone's part: back to the list it was picked from)
        return;
      }
      go('');
      toggleNav(true);
      $('wp-nav-settings').focus(); // (where it came from)
    });
    $('wp-settings-close').addEventListener('click', function () {
      go('');
    });
    // Settings keeps its keys: what is typed there never reaches the room's own shortcuts (Space, m, s…)
    $('wp-settings').addEventListener('keydown', function (e) {
      // (a field's own Escape, which puts back what it had, keeps Settings up: it says so by preventDefault)
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !e.defaultPrevented) {
        e.preventDefault();
        go('');
      }
      e.stopPropagation();
    });
    onPhone.addEventListener('change', function () {
      if (!settingsUp()) return;
      if (!onPhone.matches && !atPart)
        showPart(parts()[0]); // (the list alone, made wide: a part beside it)
      else backLabel();
    });
    // Escape: out of the side panel (out of New room / Edit room first: showEdit's own listener, which
    // keeps the key)
    // (Settings' own keys stop at it: this is Escape with the focus elsewhere, after a click on its text)
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || !$('wp-edit').hidden) return;
      if (!settingsUp() && !navOpen()) return;
      e.stopImmediatePropagation(); // (in a room, Escape would also leave the room's home)
      if (settingsUp()) go('');
      else toggleNav(false);
    });
    window.addEventListener('popstate', function () {
      if (stepping) {
        stepping = false; // (go's own step back over the entry Settings added: the page is as it should be)
        showView();
        return;
      }
      toggleNav(false);
      showView();
    });
    // a reload keeps history's state: the entry before this one is the page as it was, not one to go
    // back to (it would load the page again), so Settings closes by putting the address right instead
    if (history.state && history.state.wpSettings) history.replaceState(null, '', location.href);
    if (inRoom) {
      $('wp-set-room').hidden = false;
      isAdmin().then(showAdmin);
    }
    showView(true);
  }
  function showAdmin(on) {
    $('wp-nav-admin').hidden = !on; // (a Jellyfin administrator: the way to /admin)
    $('wp-set-server').hidden = !on;
    settingsChanged();
  }

  // -- the homepage (watchparty's own address, no room in it): the rooms to join and New room --
  var homeItems = {};
  function startHome() {
    document.body.classList.add('wp-home-mode');
    $('wp-home').hidden = false;
    $('wp-home').setAttribute('data-view', 'rooms');
    startNav(false);
    $('wp-newroom').addEventListener('click', openCreate);
    var gone = new URLSearchParams(location.search).get('deleted');
    if (gone !== null) {
      var note = document.createElement('p');
      note.className = 'wp-dim wp-home-gone';
      note.textContent = 'The room you were in was deleted' + (gone ? ' by ' + gone : '') + '.';
      $('wp-roomlist').parentNode.insertBefore(note, $('wp-roomlist'));
    }
    loadRooms();
    // (not while the tab is hidden: it catches up the moment it shows again)
    setInterval(function () {
      if (!document.hidden) loadRooms();
    }, 15000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && document.body.classList.contains('wp-home-mode')) loadRooms();
    });
  }
  // The side panel: closed, it is off the page's edge (room.css) and inert, so out of the tab order at once.
  function navOpen() {
    return $('wp-nav').classList.contains('wp-nav-in');
  }
  function toggleNav(open) {
    open = typeof open === 'boolean' ? open : !navOpen();
    if (open === navOpen()) return;
    document.body.classList.toggle('wp-nav-open', open || settingsUp());
    $('wp-nav').classList.toggle('wp-nav-in', open);
    $('wp-nav').inert = !open;
    navBtn().setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open)
      $(inRoom ? 'wp-nav-settings' : 'wp-nav-rooms').focus(); // (the homepage's view that is up: its rooms)
    else if ($('wp-nav').contains(document.activeElement)) navBtn().focus();
  }
  function settingsUp() {
    return !$('wp-settings').hidden;
  }
  // #settings or not: the sheet up or down. The page under it stays as it is (the homepage's rooms, the
  // room and its picture), dimmed by the side panel's scrim.
  var shownView = null;
  function showView(first) {
    var v = location.hash === '#settings' ? 'settings' : '';
    if (v === shownView) return;
    if (shownView === 'settings') commitNick(); // (leaving is leaving the field)
    shownView = v;
    var up = v === 'settings';
    $('wp-settings').hidden = !up;
    behind(up);
    document.body.classList.toggle('wp-nav-open', up || navOpen());
    document.body.classList.toggle('wp-settings-open', up);
    if (up) $('wp-nav-settings').setAttribute('aria-current', 'page');
    else $('wp-nav-settings').removeAttribute('aria-current');
    if (inRoom) $('wp-nav-rooms').removeAttribute('aria-current');
    else if (up) $('wp-nav-rooms').removeAttribute('aria-current');
    else $('wp-nav-rooms').setAttribute('aria-current', 'page');
    if (!inRoom) document.title = (up ? 'Settings · ' : '') + R.appName;
    if (up) {
      // (a room's chat, or another browser, may have changed the name and color since; at the page's start
      // startProfile has just asked)
      if (!first) loadProfile();
      if (inRoom) renderRoomSet(true);
      if (inRoom) renderDownloads();
      partList();
      openAt();
      $('wp-settings-close').focus();
    } else if ($('wp-settings').contains(document.activeElement)) navBtn().focus();
    tellOverlay();
    if (!inRoom && !up) layoutRail(); // (the row, measured while it's seen)
  }
  // While Settings is up, the page under it is out of reach of the keyboard too (the scrim keeps the mouse
  // off it): what was not inert already is made so, and given back as it closes.
  var madeInert = [];
  function behind(up) {
    madeInert.forEach(function (n) {
      n.inert = false;
    });
    madeInert = [];
    if (!up) return;
    var keep = { 'wp-settings': 1, 'wp-navscrim': 1, 'wp-nav': 1, 'wp-edit': 1 }; // (Edit room opens from it)
    [].forEach.call(document.body.children, function (n) {
      if (keep[n.id] || n.inert || /^(SCRIPT|STYLE|LINK|TEMPLATE)$/.test(n.tagName)) return;
      n.inert = true;
      madeInert.push(n);
    });
  }
  // the chat overlay's own parts (chat-overlay.js): drawn when they're seen, a mic test stopped when its
  // part is not
  function tellOverlay() {
    try {
      window.dispatchEvent(
        new CustomEvent('wp-settings', { detail: { open: settingsUp(), part: (atPart || '').replace('wp-set-', '') } })
      );
    } catch (e) {}
  }
  // Settings, or not; `part`: the part to show first (you, room, downloads, chat, call, devices).
  // Opening adds a step to the history (Back closes it). Closing puts the address back at once and then
  // steps back over the one Settings added, so Back never opens it again.
  var wantPart = null,
    stepping = false;
  function go(v, part) {
    var open = v === 'settings';
    toggleNav(false);
    if (open && settingsUp()) {
      wantPart = part || null;
      if (part) openAt(); // (up already: only to the part asked for)
      return;
    }
    wantPart = (open && part) || null;
    if (open) history.pushState({ wpSettings: true }, '', location.pathname + location.search + '#settings');
    else if (location.hash === '#settings') {
      var ours = !!(history.state && history.state.wpSettings);
      history.replaceState(null, '', location.pathname + location.search);
      if (ours) {
        stepping = true;
        history.back(); // (to the entry Settings was opened from: the same address)
      }
    }
    showView();
  }
  // The list of parts: a button for each part there is, under whose it is; the one shown is marked.
  // With one part (the homepage's: you) there is no list, and the sheet is as narrow as it needs to be.
  var onPhone = window.matchMedia('(max-width: 640px)'), // (room.css: the list, or a part, not both)
    atPart = null; // the part shown, by its id; none: a phone's list
  function parts() {
    return [].filter.call($('wp-set-body').querySelectorAll('.wp-set-part[data-jump]'), function (p) {
      return !p.hidden && !p.closest('[hidden]');
    });
  }
  function partList() {
    var list = $('wp-set-jump'),
      want = parts(),
      names = want
        .map(function (p) {
          return p.id;
        })
        .join('|'),
      group = '';
    if (list.getAttribute('data-parts') === names) return;
    var f = list.contains(document.activeElement) ? document.activeElement.getAttribute('data-for') : null;
    list.setAttribute('data-parts', names);
    list.innerHTML = '';
    list.hidden = want.length < 2;
    $('wp-settings').classList.toggle('wp-set-one', want.length < 2);
    want.forEach(function (p) {
      var g = p.getAttribute('data-group') || '';
      if (g && g !== group) list.appendChild(el('div', 'wp-set-whose', g));
      group = g;
      var b = document.createElement('button'),
        i = el('span', 'material-icons', p.getAttribute('data-icon') || '');
      i.setAttribute('aria-hidden', 'true');
      b.type = 'button';
      b.className = 'wp-set-go';
      b.setAttribute('data-for', p.id);
      b.appendChild(i);
      b.appendChild(el('span', '', p.getAttribute('data-jump')));
      b.addEventListener('click', function () {
        wantPart = null;
        showPart(p);
        if (onPhone.matches) $('wp-settings-back').focus(); // (the list it was in has gone)
      });
      list.appendChild(b);
      if (p.id === f) b.focus();
    });
  }
  // Settings as it opens: at the part asked for, else the first (a phone: the list). One asked for that
  // isn't there yet (its module still loading) is shown once it is, unless another is picked first.
  function openAt() {
    var all = parts(),
      to = wantPart && $('wp-set-' + wantPart);
    if (to && all.indexOf(to) < 0) to = null;
    if (to) wantPart = null;
    showPart(to || (onPhone.matches && all.length > 1 ? null : all[0]));
  }
  function showPart(part) {
    var was = atPart;
    atPart = part ? part.id : null;
    if (was === 'wp-set-you' && atPart !== was) commitNick(); // (leaving is leaving the field)
    markPart();
    $('wp-set-body').scrollTop = 0;
    if (atPart === 'wp-set-downloads') renderDownloads(); // (it isn't kept drawn out of sight)
    tellOverlay();
  }
  function markPart() {
    $('wp-settings').classList.toggle('wp-set-list', !atPart);
    [].forEach.call($('wp-set-body').querySelectorAll('.wp-set-part'), function (p) {
      p.classList.toggle('wp-set-on', p.id === atPart);
    });
    [].forEach.call($('wp-set-jump').querySelectorAll('button'), function (b) {
      if (b.getAttribute('data-for') === atPart) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
    backLabel();
  }
  // a phone: from a part to the list, the keyboard on the part it came from
  function toList() {
    var from = atPart;
    showPart(null);
    var b = $('wp-set-jump').querySelector('[data-for="' + from + '"]');
    if (b) b.focus();
  }
  function backLabel() {
    var b = $('wp-settings-back'),
      list = onPhone.matches && atPart && parts().length > 1;
    b.title = list ? 'All settings' : 'The menu';
    b.setAttribute('aria-label', list ? 'Back to all settings' : 'Back to the menu');
  }
  // In a room: Settings opened from elsewhere on the page (the chat's ⚙, the Shows panel's), at a part
  function openSettings(part) {
    go('settings', part);
  }
  // the chat overlay's parts go here (window.__wpHost.settingsSlot); a part added or taken away while
  // Settings is up joins the list (settingsChanged), and is shown if it was the one asked for
  function settingsSlot() {
    return $('wp-set-overlay');
  }
  function settingsChanged() {
    if (!settingsUp()) return;
    if (inRoom) renderDownloads(); // (local-copy.js may have come since Settings opened)
    partList();
    var there = function (id) {
      return parts().indexOf($(id)) >= 0;
    };
    if (wantPart ? there('wp-set-' + wantPart) : atPart && !there(atPart)) openAt();
    else markPart();
  }

  // This room's own settings (the room editor's block: pausing when someone drops, the sound while you
  // talk, emotes, what GIF search finds), each change sent at once as a room-meta frame with that setting
  // alone: another field in use may show what somebody else has changed since. New as Settings opens
  // (`fresh`); then its fields follow the room's meta (renderRoomName) and the server's GIF search.
  var roomSet = null;
  function renderRoomSet(fresh) {
    if (!R.roomId || !R.roomMeta || (!fresh && !settingsUp())) return;
    if (roomSet && !fresh) {
      roomSet.follow();
      return;
    }
    var box = $('wp-roomset'),
      made = roomSettings(R.roomMeta),
      late = false; // one in use was left as it is
    roomSet = {
      follow: function () {
        late = made.el.contains(document.activeElement);
        made.set(R.roomMeta);
      }
    };
    box.innerHTML = '';
    box.appendChild(made.el);
    made.el.addEventListener('change', function (e) {
      var k = made.key(e.target),
        frame = { type: 'room-meta' };
      frame[k] = made.get()[k];
      late = false; // (the room's answer brings the rest)
      send(frame);
    });
    made.el.addEventListener('focusout', function () {
      if (late) roomSet.follow();
    });
  }
  // This browser's downloads (party copies: local-copy-dialog.js draws them), when this room has them
  function renderDownloads() {
    var lc = window.__wpLocalCopy,
      on = !!(lc && lc.settingsInto);
    $('wp-set-downloads').hidden = !on;
    if (on) lc.settingsInto($('wp-dlsettings'));
  }

  // New room: the room editor in its dialog. While it is up the page behind takes no clicks or keys, and is
  // drawn in the new room's colors.
  var newColors = null; // its Colors block
  function openCreate() {
    if (!$('wp-edit').hidden) return;
    toggleNav(false);
    var colors = (newColors = R.colorsBlock(
      R.themeWith(null, 'accent', R.leastUsedAccent(roomsNow)),
      function (theme) {
        R.previewTheme(theme === undefined ? colors.get() : theme);
      },
      R.previewTheme
    ));
    R.previewTheme(colors.get());
    showEdit(
      'New room',
      "Add what you'll watch: everyone's browser downloads it ahead, so it plays without stalling. A named room stays until someone deletes it; an unnamed one goes once it's been empty a while.",
      closeCreate
    );
    makeEditor(
      $('wp-editor'),
      { name: '', shows: [] },
      {
        action: 'Create room',
        access: true,
        colors: colors,
        fold: true,
        onCancel: closeCreate,
        onSave: function (v, whole) {
          return roomsApi('POST', '/rooms', v).then(function (r) {
            R.freshRoom(r.id);
            R.setPrefOf(r.id, 'wp_room_theme', R.keptColors(v.theme)); // (it opens in them)
            Object.keys(whole).forEach(function (id) {
              if (whole[id]) R.setPrefOf(r.id, 'wp_lc_whole:' + id, 'on');
            });
            location.href = BASE + '/room/' + r.id;
          });
        }
      }
    );
    $('wp-home').inert = true;
    $('wp-editor').querySelector('.wp-ed-name').focus();
  }
  function closeCreate() {
    newColors.end();
    closeEdit();
    R.previewTheme(undefined);
    $('wp-home').inert = false;
    $('wp-newroom').focus();
  }
  function loadRooms() {
    roomsApi('GET', '/rooms.json')
      .then(function (j) {
        showAdmin(j.admin === true);
        var rooms = j.rooms || [],
          need = {};
        rooms.forEach(function (c) {
          if (c.item && !homeItems[c.item]) need[c.item] = 1;
          c.shows.forEach(function (x) {
            var k = x.series || x.movie;
            if (!homeItems[k]) need[k] = 1;
          });
        });
        var ids = Object.keys(need);
        return (
          ids.length
            ? jf('/Items?userId=' + R.A.user + '&Ids=' + ids.join(',')).then(
                function (r) {
                  (r.Items || []).forEach(function (it) {
                    homeItems[it.Id] = it;
                  });
                  return (r.Items || []).length;
                },
                function () {}
              )
            : Promise.resolve()
        ).then(function (n) {
          if (n) itemsGen++;
          return rooms;
        });
      }, roomsFailed)
      .then(function (rooms) {
        if (rooms) renderRooms(rooms);
      })
      .catch(function (e) {
        if (window.console) console.error('watchparty homepage:', e); // (a drawing bug, not the network)
      });
  }
  function roomsFailed(e) {
    if (e.code === 'auth') {
      setPref('wp_room_auth', null);
      location.reload();
      return null;
    }
    drawnSig = null;
    lobby = null;
    var f = lobbyFrame();
    f.body.appendChild(el('p', 'wp-hero-lede', "Can't load the rooms right now. Trying again…"));
    $('wp-roomlist').innerHTML = '';
    $('wp-roomlist').appendChild(f.el);
    return null;
  }
  // The rooms view is one screen, never scrolled: the featured room over its show's picture (rooms.py's
  // first, people in it first, else the latest used; or the row pointed at), and beside it every room as
  // a line of a listing (roomsLobby). A line is a link into its room: one click. With no rooms, the
  // invitation's picks are a row of cards, a page of them at a time (‹ ›, the arrow keys, a swipe). Drawn again only when something shown changed (the poll is every 15 s: the
  // picture would flicker, the opening fade replay and keyboard focus drop); "used 3 min ago" is brought
  // up to date where it stands (ticking). The fade is the first drawing's only. The page, the featured
  // room, the listing's scroll and the focused line or card outlive a redraw (lobby: what is drawn now).
  var roomsNow = [], // (the latest answer's)
    drawnSig = null,
    drawnOnce = false,
    itemsGen = 0, // (goes up as Jellyfin's items come in: their names and pictures are shown)
    ticking = [],
    lobby = null,
    keep = { kind: '', page: 0, featured: null, progY: 0 },
    turnedAt = 0; // (a page turn or a scroll slides cards under a resting mouse: no hover counts while they move)
  function homeArt(c) {
    var k = c.item && homeItems[c.item] ? c.item : c.shows[0] && (c.shows[0].series || c.shows[0].movie);
    return R.infoArt(homeItems[k]);
  }
  function art(el, ref, w) {
    var u = R.imageUrl(R.JF, ref, w);
    if (u) el.style.backgroundImage = 'url("' + u + '")';
    else el.classList.add('wp-noart');
    return u || '';
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function icon(name) {
    var i = el('span', 'material-icons', name);
    i.setAttribute('aria-hidden', 'true');
    return i;
  }
  function roomHref(c) {
    return BASE + '/room/' + c.id;
  }
  function renderRooms(rooms) {
    var box = $('wp-roomlist'),
      now = Date.now() / 1000;
    roomsNow = rooms;
    var sig = JSON.stringify([
      itemsGen,
      rooms.map(function (c) {
        return [c.id, c.name, c.by, c.access, c.allowed, c.people, c.who, c.item, c.phase, c.shows, c.active, c.theme];
      }),
      rooms.length ? 0 : suggest.items
    ]);
    if (!rooms.length && suggest.items === null) {
      // (the invitation is drawn once its picks are in; what was here may be a room just deleted)
      if (drawnSig !== null) box.innerHTML = '<div class="wp-hero wp-hero-wait"></div>';
      drawnSig = null;
      lobby = null;
      return askSuggestions();
    }
    if (sig === drawnSig) {
      ticking.forEach(function (f) {
        f(now);
      });
      if (heroTick) heroTick(now);
      return;
    }
    // what had the keyboard: a card (by its room), Join, a page button
    var a = document.activeElement,
      had = a && box.contains(a) ? a.getAttribute('data-k') : null;
    drawnSig = sig;
    ticking = [];
    var kind = rooms.length ? 'rooms' : 'invite';
    if (kind !== keep.kind) keep = { kind: kind, page: 0, featured: null, progY: 0 };
    lobby = rooms.length ? roomsLobby(rooms, now) : inviteLobby();
    heroTry(lobby);
    box.innerHTML = '';
    box.appendChild(lobby.el);
    if (!drawnOnce) lobby.el.classList.add('wp-enter');
    drawnOnce = true;
    layoutRail();
    var list = lobby.prog && lobby.prog.querySelector('.wp-prog-list');
    if (list) list.scrollTop = keep.progY || 0;
    var back = had && box.querySelector('[data-k="' + had + '"]');
    if (back && !back.closest('[inert]')) back.focus({ preventScroll: true });
  }
  // PROTOTYPE wp_hero_try: how the homepage's picture is in light mode, for the user to choose. 'pale': shaded
  // with the light page's color, dark words on it. 'dark': it and its words stay as they are in the dark, beside a
  // light listing. Goes with the choice: this, its calls, and the block at the end of room.css.
  function heroTry(L) {
    if (R.pref('wp_hero_try', 'dark') !== 'dark') return;
    L.el.classList.add('wp-try-dark');
    [].forEach.call(L.el.children, function (x) {
      if (!x.classList.contains('wp-prog')) x.classList.add('wp-dark');
    });
  }
  // the picture (two layers, so a new one fades in over the old), its scrim, the words, and the row
  function lobbyFrame() {
    var h = el('div', 'wp-hero'),
      a = el('div', 'wp-hero-art wp-noart');
    h.appendChild(a);
    h.appendChild(el('div', 'wp-hero-scrim'));
    var body = el('div', 'wp-hero-body');
    h.appendChild(body);
    return { el: h, body: body, art: a, artUrl: '', artSet: false, rail: null };
  }
  function setArt(L, ref) {
    var u = R.imageUrl(R.JF, ref, 1920) || '';
    if (L.artSet && u === L.artUrl) return;
    var old = L.art,
      a = el('div', 'wp-hero-art');
    art(a, ref, 1920);
    L.el.insertBefore(a, old.nextSibling);
    L.art = a;
    L.artUrl = u;
    if (L.el.classList.contains('wp-try-dark')) heroTry(L);
    if (!L.artSet) {
      L.artSet = true;
      a.classList.add(drawnOnce ? 'wp-art-still' : 'wp-art-first');
      L.el.removeChild(old);
      return;
    }
    // (the old one goes once the new one is in: room.css wp-hero-art-in)
    setTimeout(function () {
      if (old.parentNode) old.parentNode.removeChild(old);
    }, 600);
  }
  function roomTitle(c, cls) {
    var t = el(cls === 'wp-hero-title' ? 'h2' : 'b', cls);
    if (c.access === 'list') {
      var lock = el('span', 'material-icons', 'lock');
      lock.setAttribute('aria-label', 'Invite-only');
      t.appendChild(lock);
      t.title = 'Invite-only: ' + [c.by].concat(c.allowed).join(', ');
    }
    t.appendChild(el('span', 'wp-name-t', c.name || 'Unnamed room')); // (a card's ends in … when long)
    return t;
  }
  // The rooms view with more than one room: the featured room's title card at the lower left, and every
  // room as a line in a listing down the right ("now showing" on a cinema's board): its name in the serif,
  // what's on, who's in it. Pointing at one (a hover, the keyboard) features it, its picture behind; a
  // click goes in. The list scrolls inside itself when long; the page never does.
  function roomsLobby(rooms, now) {
    var L = lobbyFrame(),
      byId = {};
    L.cards = [];
    rooms.forEach(function (c) {
      byId[c.id] = c;
    });
    L.feature = function (id) {
      var c = byId[id] || rooms[0];
      if (L.featured === c.id) return;
      L.featured = keep.featured = c.id;
      R.showTheme(c.theme);
      featureRoom(L, c, Date.now() / 1000);
      L.cards.forEach(function (k) {
        var on = k.getAttribute('data-id') === c.id;
        k.classList.toggle('wp-card-on', on);
        if (on) k.setAttribute('aria-current', 'true');
        else k.removeAttribute('aria-current');
      });
    };
    if (rooms.length > 1) {
      L.el.classList.add('wp-hero-prog');
      L.cards = rooms.map(function (c) {
        return roomRow(c, now, L);
      });
      L.prog = program(L.cards, rooms.length);
      L.el.appendChild(L.prog);
    }
    L.feature(byId[keep.featured] ? keep.featured : rooms[0].id);
    return L;
  }
  // the listing: a heading with the count, and the rows (a list: ↑ ↓ Home End move along it)
  function program(rows, n) {
    var box = el('section', 'wp-prog'),
      h = el('h2', 'wp-prog-h', 'Rooms'),
      list = el('ul', 'wp-prog-list');
    box.setAttribute('aria-label', 'Rooms');
    h.appendChild(el('span', 'wp-rail-n', String(n)));
    box.appendChild(h);
    rows.forEach(function (r) {
      var li = el('li', 'wp-prog-item');
      li.appendChild(r);
      list.appendChild(li);
    });
    box.appendChild(list);
    list.addEventListener('keydown', function (e) {
      var i = rows.indexOf(document.activeElement),
        to = { ArrowUp: i - 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: rows.length - 1 }[
          e.key
        ];
      if (i < 0 || to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      rows[Math.max(0, Math.min(rows.length - 1, to))].focus();
    });
    // (where it was scrolled to outlives a redraw, as the featured room and the keyboard's row do)
    // (and lines sliding under a resting mouse while it scrolls feature nothing: pointAt's turnedAt)
    list.addEventListener('scroll', function () {
      keep.progY = list.scrollTop;
      turnedAt = Date.now();
    });
    return box;
  }
  var heroTick = null; // (the featured room's "Last used …": it follows the room featured)
  function featureRoom(L, c, now) {
    var ln = R.heroLines(c, homeItems, now),
      b = L.body;
    setArt(L, homeArt(c).backdrop);
    b.innerHTML = '';
    L.el.classList.toggle('wp-hero-live', ln.live);
    b.appendChild(roomTitle(c, 'wp-hero-title'));
    if (ln.on) b.appendChild(el('p', 'wp-hero-on', ln.on));
    var who = el('p', 'wp-hero-who');
    if (ln.live) {
      who.appendChild(el('span', 'wp-hero-dot'));
      who.appendChild(faces(c, 4));
    }
    var whoT = who.appendChild(el('span', 'wp-hero-who-t', ln.who));
    b.appendChild(who);
    heroTick = ln.live
      ? null
      : function (t) {
          if (whoT.parentNode) whoT.textContent = R.heroLines(c, homeItems, t).who;
        };
    var go = el('a', 'wp-primary wp-hero-go');
    go.appendChild(icon('login'));
    var others = c.people.filter(function (p) {
      return p !== me.user;
    }).length;
    go.appendChild(document.createTextNode(others ? 'Join them' : 'Join'));
    go.href = roomHref(c);
    go.title = 'Go into ' + (c.name || 'this room');
    go.setAttribute('data-k', 'join');
    b.appendChild(go);
  }
  // someone's face ({user, name, pic}): their account picture, over their initial in the color the chat
  // gives their account (`color`: one they picked), which is what shows without one or until it loads
  function face(p, cls, color) {
    var x = el('span', cls, String(p.name).charAt(0).toUpperCase()),
      path = R.picPath(p.pic);
    x.style.background = color || R.colorForUser(p.user);
    if (!path) return x;
    var img = el('img', 'wp-face-pic');
    img.alt = '';
    img.draggable = false;
    img.addEventListener('error', function () {
      img.remove();
    });
    img.src = BASE + path;
    x.appendChild(img);
    return x;
  }
  // who's in a room (a card of /rooms.json) as their faces (+n past max)
  function faces(c, max) {
    var f = el('span', 'wp-faces'),
      people = R.whoOf(c.who, c.people);
    f.setAttribute('aria-hidden', 'true');
    people.slice(0, max).forEach(function (p) {
      f.appendChild(face(p, 'wp-card-face'));
    });
    if (people.length > max) f.appendChild(el('span', 'wp-card-n', '+' + (people.length - max)));
    return f;
  }
  // a room as a line of the listing: its name (a lock when invite-only), under it who's in it and what's
  // on, or what it holds and when it was last used; the faces of who's in it at its end, in the live green
  function roomRow(c, now, L) {
    var a = el('a', 'wp-card wp-prog-row'),
      txt = el('span', 'wp-prog-txt');
    a.href = roomHref(c);
    a.title = 'Go into ' + (c.name || 'this room');
    a.setAttribute('data-id', c.id);
    a.setAttribute('data-k', 'room-' + c.id);
    txt.appendChild(roomTitle(c, 'wp-card-name'));
    var l1 = el('span', 'wp-card-line', cardLine(c, homeItems, now));
    ticking.push(function (t) {
      l1.textContent = cardLine(c, homeItems, t);
    });
    if (c.people.length) l1.classList.add('wp-live');
    txt.appendChild(l1);
    a.appendChild(txt);
    if (c.people.length) {
      var live = el('span', 'wp-card-live');
      live.appendChild(el('span', 'wp-hero-dot'));
      live.appendChild(faces(c, 3));
      a.appendChild(live);
    }
    pointAt(a, L, function () {
      L.feature(c.id);
    });
    return a;
  }
  // pointing at a card (a moment's mouse hover, or the keyboard) features it above
  function pointAt(a, L, fn) {
    var t = 0,
      go = function () {
        if (lobby === L) fn(); // (a drawing since: this card is gone)
      };
    // (a mouse only: a touch's tap goes straight in, never first taken for a hover by iOS)
    a.addEventListener('pointerenter', function (e) {
      clearTimeout(t);
      if (e.pointerType === 'mouse' && Date.now() - turnedAt > 450) t = setTimeout(go, 160);
    });
    a.addEventListener('pointerleave', function () {
      clearTimeout(t);
    });
    a.addEventListener('focus', go);
  }

  // The row: a heading, ‹ n / m ›, and the cards, a page at a time: as many side by side as fit
  // (room.css --wp-card-min), in one row, or two on a tall narrow screen (--wp-rows). The pages off view
  // are inert (out of the tab order and of a screen reader's reach) but still drawn, slid aside under
  // the row's clip.
  function rail(L, heading, count, cards) {
    var r = el('section', 'wp-rail'),
      head = el('div', 'wp-rail-head'),
      h = el('h2', 'wp-rail-h', heading),
      view = el('div', 'wp-rail-view'),
      track = el('div', 'wp-rail-track');
    r.setAttribute('aria-label', heading);
    if (count) h.appendChild(el('span', 'wp-rail-n', count));
    head.appendChild(h);
    var pager = el('div', 'wp-pager'),
      prev = pageBtn('chevron_left', 'Previous page', -1),
      pos = el('span', 'wp-pager-pos'),
      next = pageBtn('chevron_right', 'Next page', 1);
    pos.setAttribute('aria-live', 'polite');
    [prev, pos, next].forEach(function (x) {
      pager.appendChild(x);
    });
    head.appendChild(pager);
    view.appendChild(track);
    r.appendChild(head);
    r.appendChild(view);
    var R0 = {
      el: r,
      view: view,
      track: track,
      cards: cards,
      pages: [],
      pager: pager,
      prev: prev,
      next: next,
      pos: pos,
      cols: 0,
      rows: 0,
      per: 1
    };
    function pageBtn(name, label, d) {
      var b = el('button', 'wp-pager-btn');
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.title = label;
      b.setAttribute('data-k', d < 0 ? 'prev' : 'next');
      b.appendChild(icon(name));
      b.addEventListener('click', function () {
        turn(R0, keep.page + d);
      });
      return b;
    }
    // ← → (↑ ↓ on two rows, Home / End) move along the cards, the page turning under them
    track.addEventListener('keydown', function (e) {
      var i = cards.indexOf(document.activeElement),
        up = R0.rows > 1 ? R0.cols : 0,
        to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: cards.length - 1 }[e.key];
      if (up && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) to = i + (e.key === 'ArrowUp' ? -up : up);
      if (i < 0 || to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      to = Math.max(0, Math.min(cards.length - 1, to));
      if (Math.floor(to / R0.per) !== keep.page) turn(R0, Math.floor(to / R0.per));
      cards[to].focus({ preventScroll: true });
    });
    // a swipe sideways turns the page (touch screens: the row never scrolls)
    var x0 = null,
      y0 = 0;
    view.addEventListener(
      'touchstart',
      function (e) {
        x0 = e.touches.length === 1 ? e.touches[0].clientX : null;
        y0 = x0 === null ? 0 : e.touches[0].clientY;
      },
      { passive: true }
    );
    view.addEventListener('touchend', function (e) {
      if (x0 === null || !e.changedTouches.length) return;
      var dx = e.changedTouches[0].clientX - x0,
        dy = e.changedTouches[0].clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) turn(R0, keep.page + (dx < 0 ? 1 : -1));
    });
    // (the clip is never scrolled: a focused card is always on the page, but a browser may still try)
    view.addEventListener('scroll', function () {
      view.scrollLeft = 0;
    });
    return R0;
  }
  function turn(R0, page) {
    var pages = Math.max(1, Math.ceil(R0.cards.length / R0.per));
    page = Math.max(0, Math.min(pages - 1, page));
    if (page !== keep.page) turnedAt = Date.now();
    keep.page = page;
    var cs = getComputedStyle(R0.track),
      gap = parseFloat(cs.columnGap) || 0;
    R0.track.style.transform = page ? 'translateX(calc(' + -page + ' * (100% + ' + gap + 'px)))' : '';
    R0.pages.forEach(function (pg, i) {
      pg.inert = i !== page;
    });
    R0.pager.hidden = pages < 2;
    R0.prev.disabled = page === 0;
    R0.next.disabled = page === pages - 1;
    R0.pos.textContent = page + 1 + ' / ' + pages;
    // (a page button turned off under the keyboard: keep it on the row)
    if (document.activeElement && document.activeElement.disabled) (page ? R0.prev : R0.next).focus();
  }
  // how many cards a page holds, from the row's width (on each drawing and each resize); the pages are
  // made again when that changes, the page with the focused card (else the first one shown) kept
  function layoutRail() {
    var R0 = lobby && lobby.rail;
    if (!R0 || !R0.view.clientWidth) return; // (Settings is up: laid out when Rooms is back)
    var cs = getComputedStyle(R0.track),
      min = parseFloat(cs.getPropertyValue('--wp-card-min')) || 220,
      gap = parseFloat(cs.columnGap) || 0,
      cols = Math.max(1, Math.floor((R0.view.clientWidth + gap) / (min + gap))),
      rows = Math.max(1, parseInt(cs.getPropertyValue('--wp-rows'), 10) || 1);
    if (cols !== R0.cols || rows !== R0.rows) {
      var had = R0.cards.indexOf(document.activeElement),
        first = keep.page * (R0.rows ? R0.per : cols * rows);
      R0.cols = cols;
      R0.rows = rows;
      R0.per = cols * rows;
      R0.track.style.setProperty('--wp-per', cols);
      R0.track.innerHTML = '';
      R0.pages = [];
      R0.cards.forEach(function (c, i) {
        if (i % R0.per === 0) R0.pages.push(R0.track.appendChild(el('div', 'wp-rail-page')));
        R0.pages[R0.pages.length - 1].appendChild(c);
      });
      keep.page = Math.floor((had >= 0 ? had : first) / R0.per);
      R0.track.style.transition = 'none';
      turn(R0, keep.page);
      void R0.track.offsetWidth; // (the jump taken before the slide comes back)
      R0.track.style.transition = '';
      if (had >= 0) R0.cards[had].focus({ preventScroll: true });
    } else turn(R0, keep.page);
  }
  var relayout = 0;
  window.addEventListener('resize', function () {
    cancelAnimationFrame(relayout);
    relayout = requestAnimationFrame(layoutRail);
  });

  // No rooms yet (a first visit, mostly): what a room is, Set up a room, and a first one from this
  // viewer's Jellyfin Next Up (else what's new there), one click each: a room link with ?item=.
  // Pointing at one puts its picture behind.
  var suggest = { asked: false, items: null, heading: '' };
  function askSuggestions() {
    if (suggest.asked) return;
    suggest.asked = true;
    var u = R.A.user;
    jf('/Shows/NextUp?userId=' + u + '&Limit=12')
      .then(function (r) {
        if ((r.Items || []).length) return { items: r.Items, heading: 'Start one from your Next Up' };
        return jf(
          '/Items?userId=' +
            u +
            '&SortBy=DateCreated&SortOrder=Descending&IncludeItemTypes=Series,Movie&Recursive=true&Limit=12'
        ).then(function (j) {
          return { items: j.Items || [], heading: 'Start one with something new in Jellyfin' };
        });
      })
      .then(
        function (s) {
          suggest.items = s.items.slice(0, 12);
          suggest.heading = s.heading;
          loadRooms();
        },
        function () {
          suggest.items = [];
          loadRooms();
        }
      );
  }
  function inviteLobby() {
    var its = suggest.items || [],
      L = lobbyFrame();
    R.showTheme(null);
    L.el.classList.add('wp-hero-invite');
    setArt(L, its.length ? R.infoArt(its[0]).backdrop : null);
    L.body.appendChild(el('h2', 'wp-hero-title', 'Start a room'));
    L.body.appendChild(
      el(
        'p',
        'wp-hero-lede',
        "Everyone in a room sees the same moment of the same show, with chat and a call beside the picture. Send its link to whoever you're watching with."
      )
    );
    var set = el('button', 'wp-primary wp-hero-go');
    set.type = 'button';
    set.setAttribute('data-k', 'set');
    set.appendChild(icon('add'));
    set.appendChild(document.createTextNode('Set up a room'));
    set.addEventListener('click', openCreate);
    L.body.appendChild(set);
    if (!its.length) return L;
    var cards = its.map(function (it) {
      var a = el('a', 'wp-card'),
        pic = el('span', 'wp-card-pic'),
        ref = R.infoArt(it),
        ep = it.Type === 'Episode';
      a.href = BASE + '/room?item=' + encodeURIComponent(it.Id);
      a.title = 'Start a room with ' + (ep ? it.SeriesName + ', ' + it.Name : it.Name);
      a.setAttribute('data-k', 'pick-' + it.Id);
      art(pic, ref.thumb || ref.backdrop, 640);
      a.appendChild(pic);
      a.appendChild(el('b', 'wp-card-name', ep ? it.SeriesName : it.Name));
      a.appendChild(
        el(
          'span',
          'wp-card-line',
          ep
            ? 'S' + (it.ParentIndexNumber || 0) + 'E' + (it.IndexNumber || 0) + ' ' + it.Name
            : String(it.ProductionYear || '')
        )
      );
      pointAt(a, L, function () {
        setArt(L, ref.backdrop);
      });
      return a;
    });
    L.cards = cards;
    L.rail = rail(L, suggest.heading, '', cards);
    L.el.appendChild(L.rail.el);
    return L;
  }

  // -- you: the viewer's name in its color at the top of the side panel, and Settings, their name,
  // color and account picture. The editor is the chat overlay's Settings > You (chat-overlay.js
  // wireProfileControls: the same classes, hooks and behaviour), saved over HTTP because this page has no
  // chat socket (rooms.py /profile). What's drawn is always the server's answer: it cuts names and lifts
  // dark colors, so what is seen here is what everyone sees. --
  var me = { user: '', nick: '', color: '', pic: '', nickAsked: null, seq: 0 };
  function meQ(name) {
    return $('wp-you').querySelector('[data-wp="' + name + '"]');
  }
  function meNote(text) {
    var n = meQ('setmenote');
    n.textContent = text || '';
    n.hidden = !text;
  }
  function gotProfile(p) {
    me.user = String((p && p.user) || me.user);
    me.nick = String((p && p.nick) || '');
    me.color = R.validColor(p && p.color).toLowerCase();
    me.pic = String((p && p.pic) || '');
    me.nickAsked = null;
    if (p && p.gifs && !R.joined) R.renderMyGifs(p.gifs); // (in a room its socket says them, and says them first)
    meNote('');
    renderProfile();
  }
  // (an answer that a later request overtook is dropped: it may be from before that one's change)
  function loadProfile() {
    var seq = ++me.seq;
    roomsApi('GET', '/profile').then(
      function (p) {
        if (seq === me.seq) gotProfile(p);
      },
      function () {} // (the account's name stays shown; opening Settings asks again)
    );
  }
  function saveProfile(change, what) {
    me.seq++;
    roomsApi('POST', '/profile', change).then(gotProfile, function (e) {
      if (e && e.code === 'auth') return roomsFailed(e); // (the sign-in ran out: as the rooms' poll takes it)
      me.nickAsked = null;
      if ('nick' in change) meQ('setnick').value = me.nick;
      meNote("Can't reach the server: your " + what + ' was not changed.');
    });
  }
  function pickColor(hex) {
    if (hex !== me.color) saveProfile({ color: hex }, 'color');
  }
  // saved on Enter or on leaving the field; asked once until the server answers
  function commitNick() {
    var nick = meQ('setnick'),
      n = R.cleanNick(nick.value);
    nick.value = n;
    if (n === me.nick || n === me.nickAsked) return;
    me.nickAsked = n;
    saveProfile({ nick: n }, 'name');
  }
  // The picture: a file the viewer picks, placed in a circle (drag, the arrow keys, the zoom slider or the
  // wheel), then saved as the 256 px JPEG square this page draws of it: the file itself never leaves the
  // browser (nor where a phone's photo was taken, which is written in it). profiles.py keeps it.
  var PIC_PX = 256, // (the biggest face there is, a call's voice card, is 128 px on a 2x screen)
    PIC_ZOOM = 4,
    placing = null, // the file being placed: {src: a canvas, zoom, cx, cy}, the middle in src's pixels
    picAsk = 0; // (the last file picked wins, however slowly an earlier one opens)
  function openPicture(file) {
    var ask = ++picAsk,
      img = new Image(),
      url = URL.createObjectURL(file);
    function done(ok) {
      URL.revokeObjectURL(url);
      if (ask !== picAsk) return;
      if (!ok) {
        meNote("This browser can't open that file as a picture. Try a JPEG or a PNG.");
        return;
      }
      meNote('');
      // worked on at the size its closest zoom needs: a phone's 48 MP would be drawn again at every step
      var w = img.naturalWidth,
        h = img.naturalHeight,
        k = Math.min(1, (PIC_PX * PIC_ZOOM) / Math.min(w, h), 8192 / Math.max(w, h)),
        c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * k));
      c.height = Math.max(1, Math.round(h * k));
      var g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.fillStyle = '#23232c'; // (a JPEG has no see-through: the faces' own ground)
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      placing = { src: c, zoom: 1, cx: c.width / 2, cy: c.height / 2 };
      meQ('setpiczoom').value = '1';
      meQ('setpicbox').hidden = false;
      drawPicture();
      meQ('setpiccanvas').focus();
    }
    img.onload = function () {
      done(img.naturalWidth > 0 && img.naturalHeight > 0);
    };
    img.onerror = function () {
      done(false);
    };
    img.src = url;
  }
  function drawPicture() {
    var p = placing,
      g = meQ('setpiccanvas').getContext('2d'),
      s = R.cropSquare(p.src.width, p.src.height, p.zoom, p.cx, p.cy);
    p.cx = s.cx;
    p.cy = s.cy;
    p.side = s.side;
    g.imageSmoothingQuality = 'high';
    g.drawImage(p.src, s.x, s.y, s.side, s.side, 0, 0, PIC_PX, PIC_PX);
  }
  // dx, dy: how far the picture moves, in the circle's widths
  function movePicture(dx, dy) {
    placing.cx -= dx * placing.side;
    placing.cy -= dy * placing.side;
    drawPicture();
  }
  function zoomPicture(z) {
    placing.zoom = R.clamp(z, 1, PIC_ZOOM);
    meQ('setpiczoom').value = String(placing.zoom);
    drawPicture();
  }
  function closePicture() {
    picAsk++;
    placing = null;
    var box = meQ('setpicbox');
    if (box.hidden) return;
    box.hidden = true;
    meQ('setpicpick').focus();
  }
  function picBusy(on) {
    ['setpicpick', 'setpic0', 'setpicsave'].forEach(function (n) {
      meQ(n).disabled = on;
    });
  }
  // blob: the new picture; null: none again
  function sendPicture(blob) {
    me.seq++;
    picBusy(true);
    roomsApi(blob ? 'POST' : 'DELETE', '/profile/picture', blob).then(
      function (p) {
        picBusy(false);
        closePicture();
        gotProfile(p);
      },
      function (e) {
        picBusy(false);
        if (e && e.code === 'auth') return roomsFailed(e);
        meNote(
          e && e.code === 'http'
            ? "The server couldn't save that: your picture was not changed."
            : "Can't reach the server: your picture was not changed."
        );
      }
    );
  }
  function savePicture() {
    if (!placing) return;
    meQ('setpiccanvas').toBlob(
      function (blob) {
        if (blob) sendPicture(blob);
      },
      'image/jpeg',
      0.9
    );
  }
  function startPicture() {
    var c = meQ('setpiccanvas'),
      file = meQ('setpicfile'),
      drag = null;
    c.width = c.height = PIC_PX;
    meQ('setpicpick').addEventListener('click', function () {
      file.click();
    });
    file.addEventListener('change', function () {
      if (file.files[0]) openPicture(file.files[0]);
      file.value = ''; // (the same file again is a change too)
    });
    meQ('setpic0').addEventListener('click', function () {
      sendPicture(null);
    });
    meQ('setpicsave').addEventListener('click', savePicture);
    meQ('setpiccancel').addEventListener('click', closePicture);
    meQ('setpiczoom').addEventListener('input', function (e) {
      if (placing) zoomPicture(+e.target.value);
    });
    c.addEventListener('pointerdown', function (e) {
      if (!placing || e.button) return;
      c.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY };
    });
    c.addEventListener('pointermove', function (e) {
      if (!drag || !placing) return;
      movePicture((e.clientX - drag.x) / c.clientWidth, (e.clientY - drag.y) / c.clientHeight);
      drag = { x: e.clientX, y: e.clientY };
    });
    ['pointerup', 'pointercancel'].forEach(function (t) {
      c.addEventListener(t, function () {
        drag = null;
      });
    });
    c.addEventListener(
      'wheel',
      function (e) {
        if (!placing) return;
        e.preventDefault(); // (not the sheet's scroll)
        zoomPicture(placing.zoom * Math.exp(-e.deltaY / 400));
      },
      { passive: false }
    );
    c.addEventListener('keydown', function (e) {
      var d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!d || !placing) return;
      e.preventDefault();
      movePicture(d[0] / 25, d[1] / 25);
    });
    meQ('setpicbox').addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault(); // (Settings stays up until the next Escape)
      closePicture();
    });
  }
  // the viewer's own face, in the side panel and in Settings: drawn again only when it changed
  function renderFace(box, cls, shown, hue) {
    var key = [me.pic, shown, hue].join('|');
    if (box.getAttribute('data-face') === key) return;
    box.setAttribute('data-face', key);
    box.innerHTML = '';
    box.appendChild(face({ user: me.user, name: shown || '?', pic: me.pic }, cls, hue));
  }
  function renderProfile() {
    var pop = $('wp-you'),
      shown = R.displayName(me.nick, me.user),
      hue = me.color || R.colorForUser(me.user);
    renderFace($('wp-meface'), 'wp-me-face', shown, hue);
    renderFace(meQ('setpic'), 'wp-me-face wp-me-face--big', shown, hue);
    meQ('setpicpick').textContent = me.pic ? 'Change picture…' : 'Upload a picture…';
    meQ('setpic0').hidden = !me.pic;
    $('wp-mename').textContent = shown || 'You'; // textContent: a name is never markup
    $('wp-mename').style.setProperty('--wp-name', hue);
    var nick = meQ('setnick');
    nick.placeholder = me.user || 'Your Jellyfin name';
    if (document.activeElement !== nick) nick.value = me.nick;
    var inPalette = false,
      bs = pop.querySelectorAll('.wp-swatch[data-hex]');
    for (var i = 0; i < bs.length; i++) {
      var on = bs[i].getAttribute('data-hex') === me.color;
      if (on) inPalette = true;
      bs[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var own = pop.querySelector('.wp-swatch-own'),
      ownIn = own.querySelector('input'),
      mine = !!me.color && !inPalette;
    own.classList.toggle('wp-swatch--on', mine);
    own.style.background = mine ? me.color : '';
    if (document.activeElement !== ownIn) ownIn.value = me.color || '#5b9cff';
    meQ('setme').textContent = shown || 'you';
    meQ('setme').style.setProperty('--wp-name', hue);
    meQ('setcolor0').disabled = !me.color;
  }
  function startProfile() {
    $('wp-you').innerHTML =
      '<div class="wp-set-item wp-pic-row"><span class="wp-set-name">Picture</span><span data-wp="setpic" aria-hidden="true"></span>' +
      '<button type="button" class="wp-set-btn" data-wp="setpicpick"></button>' +
      '<button type="button" class="wp-set-btn" data-wp="setpic0" hidden>Remove</button>' +
      '<input type="file" accept="image/*" data-wp="setpicfile" aria-label="A picture from this device" hidden></div>' +
      '<div class="wp-pic-box" data-wp="setpicbox" role="group" aria-label="Place your picture" hidden>' +
      '<canvas class="wp-pic-canvas" data-wp="setpiccanvas" tabindex="0" role="img" aria-label="Your picture: the arrow keys move it"></canvas>' +
      '<div class="wp-pic-side"><span class="wp-pic-hint">Drag to move it.</span>' +
      '<label class="wp-pic-line"><span>Zoom</span><input type="range" min="1" max="4" step="0.01" value="1" data-wp="setpiczoom"></label>' +
      '<div class="wp-pic-line"><button type="button" class="wp-set-btn wp-primary" data-wp="setpicsave">Use this picture</button>' +
      '<button type="button" class="wp-set-btn" data-wp="setpiccancel">Cancel</button></div></div></div>' +
      '<div class="wp-set-item"><span class="wp-set-name">Name</span>' +
      '<input type="text" class="wp-set-sel" data-wp="setnick" maxlength="64" spellcheck="false" autocomplete="off" aria-label="Your name in the chat"></div>' +
      '<div class="wp-set-item"><span class="wp-set-name">Color</span>' +
      '<div class="wp-set-swatches" role="group" aria-label="Your color" data-wp="setcolors"></div></div>' +
      '<div class="wp-set-item"><span class="wp-set-name wp-set-me">Everyone sees <b class="wp-named" data-wp="setme"></b></span>' +
      '<button type="button" class="wp-set-btn" data-wp="setcolor0" title="Back to the color picked from your account name">Default color</button></div>' +
      '<div class="wp-set-note wp-set-warn" data-wp="setmenote" hidden></div>';
    var colors = meQ('setcolors');
    R.colorSwatches().forEach(function (c) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'wp-swatch';
      b.style.background = c.hex;
      b.setAttribute('data-hex', c.hex);
      b.title = c.name;
      b.setAttribute('aria-label', c.name);
      b.addEventListener('click', function () {
        pickColor(c.hex);
      });
      colors.appendChild(b);
    });
    // any other color: the browser's own picker, under a rainbow swatch (its value once picked)
    var own = document.createElement('label');
    own.className = 'wp-swatch wp-swatch-own';
    own.title = 'Any color';
    own.innerHTML = '<input type="color" data-wp="setcolorown" aria-label="Any color">';
    colors.appendChild(own);
    own.querySelector('input').addEventListener('change', function (e) {
      var hex = R.validColor(e.target.value).toLowerCase();
      if (hex) pickColor(hex);
    });
    meQ('setcolor0').addEventListener('click', function () {
      pickColor('');
    });
    var nick = meQ('setnick');
    nick.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return; // the IME's own Enter / Escape
      if (e.key === 'Enter') {
        e.preventDefault();
        commitNick();
        nick.blur();
      } else if (e.key === 'Escape' && nick.value !== me.nick) {
        nick.value = me.nick; // (the name as it was; Settings stays up until the next Escape)
        e.preventDefault();
      }
    });
    nick.addEventListener('change', commitNick);
    startPicture();
    me.user = (R.A && R.A.name) || ''; // (until the server says who it takes this sign-in for)
    renderProfile();
    loadProfile();
  }
  // Is this viewer a Jellyfin administrator (the pages then link to /admin)? The server's word, in
  // /rooms.json. The homepage hears it with every poll of the rooms (loadRooms). A room asks once, as its
  // side panel starts (startNav): a promise, and a question that failed is asked again the next time.
  var adminAsked = null;
  function isAdmin() {
    if (!adminAsked)
      adminAsked = roomsApi('GET', '/rooms.json').then(
        function (j) {
          return j.admin === true;
        },
        function () {
          adminAsked = null;
          return false;
        }
      );
    return adminAsked;
  }

  R.face = face;
  R.isAdmin = isAdmin;
  R.openEdit = openEdit;
  R.roomsApi = roomsApi;
  R.renderRoomName = renderRoomName;
  R.renderRoomSet = renderRoomSet;
  R.startHome = startHome;
  R.startRoomNav = function () {
    startNav(true);
  };
  R.openSettings = openSettings;
  R.settingsSlot = settingsSlot;
  R.settingsChanged = settingsChanged;
  R.ready('home');
})();
