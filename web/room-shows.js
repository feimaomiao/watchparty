/* Party room: the room's shows and movies, and the Shows panel (what every browser downloads ahead:
 * the next episodes of each show, whole, and the start of each movie, in pieces -- local-copy-roll.js).
 * A part of room.js (its header says what the page does): room.html loads it after room.js, whose
 * window.__wpRoomApp (R) it shares. ES5 only. */
(function () {
  'use strict';
  var R = window.__wpRoomApp;
  var $ = R.$,
    copyBadge = R.copyBadge,
    copyFeed = R.copyFeed,
    downloadPlan = R.downloadPlan,
    epLabel = R.epLabel,
    fmtTime = R.fmtTime,
    jf = R.jf,
    msg = R.msg,
    pref = R.pref,
    send = R.send,
    showInfo = R.showInfo;

  // -- the room's shows (spec 2026-10-30 §12): what every browser downloads ahead --
  var showEps = {},
    showsSig = ''; // series id -> {next, n, eps (from next), at}; the list last drawn
  function roomShows() {
    return R.SHOWS;
  }
  function onShows(list) {
    R.SHOWS = list || [];
    var sig = JSON.stringify(R.SHOWS);
    if (sig !== showsSig) {
      showsSig = sig;
      refreshShows();
      R.renderInfo();
    }
  }
  function keyOf(x) {
    return x.series || x.movie;
  }
  function showOf(series) {
    var l = roomShows();
    for (var i = 0; i < l.length; i++) if (keyOf(l[i]) === series) return l[i];
    return null;
  }
  function addMovie(id) {
    if (!showOf(id)) send({ type: 'shows', op: 'add', movie: id });
    toggleShows(true);
  }
  // episodes of each show kept ahead: local-copy.js ahead(); before it has loaded (the panel's select is
  // built first), the same setting read here
  function aheadN() {
    var lc = window.__wpLocalCopy;
    if (lc && lc.ahead) return lc.ahead();
    var v = pref('wp_lc_ahead', ''),
      n = v === '' ? 2 : Math.floor(+v);
    return n >= 0 && n <= 9 ? n : 2;
  }
  function myNextUp(series) {
    return jf('/Shows/NextUp?userId=' + R.A.user + '&seriesId=' + series + '&limit=1').then(function (r) {
      var up = (r.Items || [])[0];
      return up
        ? up.Id
        : jf('/Shows/' + series + '/Episodes?userId=' + R.A.user + '&limit=1&fields=').then(function (e) {
            return ((e.Items || [])[0] || {}).Id || null;
          });
    });
  }
  function addShow(series, next) {
    if (showOf(series)) {
      toggleShows(true);
      return;
    }
    (next ? Promise.resolve(next) : myNextUp(series)).then(
      function (n) {
        send({ type: 'shows', op: 'add', series: series, next: n || null });
        toggleShows(true);
      },
      function () {
        msg("Couldn't look that show up.");
      }
    );
  }
  function setNext(series, next) {
    if (next) send({ type: 'shows', op: 'next', series: series, next: next });
  }
  // the room moved on in a listed show: its start is the episode on now (or `by` after it)
  function advanceShow(series, epId, by) {
    var sh = showOf(series);
    if (!sh) return;
    if (!by) {
      if (sh.next !== epId) setNext(series, epId);
      return;
    }
    jf('/Shows/' + series + '/Episodes?userId=' + R.A.user + '&startItemId=' + epId + '&limit=2&fields=').then(
      function (r) {
        var e = (r.Items || [])[by];
        if (e && sh.next !== e.Id) setNext(series, e.Id);
      },
      function () {}
    );
  }
  function refreshShows() {
    if (!R.A) return Promise.resolve();
    var list = roomShows(),
      n = Math.max(1, aheadN());
    var need = list
      .filter(function (x) {
        return !showInfo[keyOf(x)];
      })
      .map(keyOf);
    var p1 = need.length
      ? jf('/Items?userId=' + R.A.user + '&Ids=' + need.join(',')).then(
          function (r) {
            (r.Items || []).forEach(function (it) {
              showInfo[it.Id] = it;
            });
          },
          function () {}
        )
      : Promise.resolve();
    var p2 = Promise.all(
      list.map(function (x) {
        if (!x.series) return null;
        var c = showEps[x.series];
        if (!x.next || (c && c.next === x.next && c.n >= n && Date.now() - c.at < 600000)) return null;
        // (at least two: a next already watched moves on to the one after it, healNext)
        return jf(
          '/Shows/' +
            x.series +
            '/Episodes?userId=' +
            R.A.user +
            '&startItemId=' +
            x.next +
            '&limit=' +
            Math.max(2, n) +
            '&fields=MediaSources'
        ).then(
          function (r) {
            showEps[x.series] = { next: x.next, n: n, eps: r.Items || [], at: Date.now() };
            healShow(x, r.Items || []);
          },
          function () {}
        );
      })
    );
    return Promise.all([p1, p2]).then(function () {
      renderShows();
      feedCopies();
    });
  }
  // the show's next was watched since the room set it (R.healNext): on to the first one that wasn't.
  // Once per next per page: every page in the room may send it, and the server takes the first.
  var healed = {};
  function healShow(x, eps) {
    var sh = showOf(x.series),
      k = x.series + ':' + x.next;
    if (!sh || sh.next !== x.next || healed[k]) return;
    var h = R.healNext(eps, sh, R.TL && R.TL.item);
    if (!h) return;
    healed[k] = true;
    if (h.id) setNext(x.series, h.id);
    else advanceShow(x.series, h.after, 1);
  }
  // a show's next n episodes as fetched (n: those kept ahead)
  function showList(x, n) {
    var c = x.series && showEps[x.series];
    return c && c.next === x.next ? c.eps.slice(0, n == null ? aheadN() : n) : [];
  }
  // The room's queue is ids: each one's item (a movie must come in pieces, never whole) is looked up once,
  // and goes on the list when it's known. -> what's known of the first n.
  var queued = {}; // id -> the item; null while asked
  function queuedItems(n, lc) {
    var out = [];
    ((R.TL && R.TL.queue) || []).slice(0, n).forEach(function (id) {
      if (queued[id]) out.push(queued[id]);
      else if (queued[id] === undefined && lc.getItem) {
        queued[id] = null;
        lc.getItem(id).then(
          function (it) {
            queued[id] = it;
            feedCopies();
          },
          function () {
            delete queued[id];
          }
        );
      }
    });
    return out;
  }
  // the list's movies (their start, or where the room is in the one on now), what's queued, then the shows' episodes
  function feedCopies() {
    var lc = window.__wpLocalCopy;
    if (!lc || !lc.setRoomList) return;
    // (at least each show's next one: Download now picks from it; downloading ahead by itself still needs aheadN())
    var n = Math.max(1, aheadN());
    var movies = roomShows()
      .filter(function (x) {
        return x.movie;
      })
      .map(function (x) {
        return {
          Id: x.movie,
          Type: 'Movie',
          Name: showInfo[x.movie] ? showInfo[x.movie].Name : '',
          pos: R.TL && R.TL.item === x.movie ? R.curPos() : 0
        };
      });
    lc.setRoomList(
      copyFeed(
        movies,
        queuedItems(n, lc),
        downloadPlan(
          roomShows().map(function (x) {
            return showList(x, n);
          }),
          n
        ),
        n
      )
    );
  }
  // What this page holds of what the room plays, for everyone's Shows panel (the copy-state frame):
  // a movie in pieces, how far past the room its parts reach; a whole copy, the rest of it; a stream,
  // what the player has buffered. And how the player is doing (room-sync.js healthNow): state, eta.
  function sendCopyState() {
    var P = R.P,
      lc = window.__wpLocalCopy;
    if (!P || !R.TL || R.TL.item !== P.item) return;
    var v = P.v,
      h = R.sayHealth(false),
      st = {
        type: 'copy-state',
        item: P.item,
        budget: lc && lc.budget ? lc.budget() : 0,
        held: 0,
        state: h.state,
        eta: h.eta
      };
    if (!v) {
      st.mode = 'stream';
      st.ahead = 0;
    } else if (P.roll) {
      var i = P.roll.info();
      st.mode = 'pieces';
      st.ahead = i.aheadS;
      st.held = i.held;
    } else if (P.copy) {
      st.mode = 'copy';
      st.ahead = Math.max(0, (P.duration || v.duration || 0) - v.currentTime);
    } else {
      st.mode = 'stream';
      try {
        for (var k = 0; k < v.buffered.length; k++)
          if (v.buffered.start(k) <= v.currentTime + 0.25 && v.currentTime < v.buffered.end(k))
            st.ahead = v.buffered.end(k) - v.currentTime;
      } catch (e) {}
      st.ahead = st.ahead || 0;
    }
    if (send(st)) R.sayHealth(true);
  }
  function holderLine(u) {
    var who = u.name || u.user;
    if (u.mode === 'pieces')
      return who + ': ' + fmtTime(u.ahead) + ' downloaded ahead (' + gb(u.held) + ' of ' + gb(u.budget) + ')';
    if (u.mode === 'copy') return who + ': the whole thing downloaded';
    return who + ': streaming (' + fmtTime(u.ahead) + ' buffered)';
  }
  function gb(n) {
    return n >= 1e9 ? (n / 1073741824).toFixed(1) + ' GB' : Math.round((n || 0) / 1048576) + ' MB';
  }
  function toggleShows(force) {
    var el = $('wp-shows'),
      open = force === undefined ? el.hidden : force;
    el.hidden = !open;
    if (open) {
      $('wp-results').hidden = true;
      refreshShows();
    }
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
    b.type = 'button';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      fn();
    });
    return b;
  }
  var fedN = 0; // the episodes ahead last looked up: Streaming only off, or a new count, looks again
  function renderShows() {
    var box = $('wp-showlist'),
      list = roomShows(),
      lc = window.__wpLocalCopy,
      n = Math.max(1, aheadN());
    if (n !== fedN) {
      fedN = n;
      refreshShows();
    }
    $('wp-showsbtn').textContent = list.length ? 'Shows (' + list.length + ')' : 'Shows';
    if ($('wp-shows').hidden) return;
    var used = $('wp-used');
    // (how full this browser's storage for copies is: every room's together)
    if (lc && lc.usedBytes)
      used.textContent =
        gb(lc.usedBytes()) +
        ' of ' +
        (lc.budgetSet ? lc.budgetSet() : +R.pref('wp_lc_budget_gb', 10) || 10) +
        ' GB used';
    // who holds how much of what's on (each browser's own storage decides): from the copy-states frame
    var hold = $('wp-holders'),
      on = (R.HOLDERS || []).filter(function (u) {
        return R.TL && u.item === R.TL.item;
      });
    hold.hidden = !on.length;
    hold.textContent = on.length ? 'Now playing — ' + on.map(holderLine).join(' · ') : '';
    var dn = $('wp-dlnow'),
      ns = lc && lc.nowState ? lc.nowState() : { can: false, why: 'off' };
    dn.disabled = !ns.can;
    var sure = ns.why === 'streamonly' && Date.now() < (R.dlConfirmUntil || 0); // (room.js: the first click)
    var label = sure ? 'Turn off Streaming only and download?' : 'Download now';
    if (dn.textContent !== label) dn.textContent = label;
    dn.title =
      ns.why === 'streamonly'
        ? "Streaming only is on for you in this room: Download now turns it off and downloads what's next"
        : ns.why === 'none'
          ? "What the room's list downloads ahead is all here"
          : ns.why === 'waiting'
            ? 'Waiting for the server (it converts one episode at a time): starts by itself'
            : ns.why === 'downloading'
              ? ns.can
                ? 'Downloading ahead already: keep it going even while you stream'
                : 'Downloading now'
              : ns.why === 'off'
                ? "Party copies aren't ready here"
                : "Download the next episode (or movie) of the room's list now, even while you stream";
    // built aside, and put in only where it changed: the panel redraws every 2 s while it's open (the
    // badges and a movie's "ahead" move), and a Play button replaced between mousedown and mouseup lost
    // the click. Each row keeps its head (name, Play) while the same list is shown: its button acts on
    // that row's entry.
    var out = document.createElement('div');
    if (!list.length) {
      var e = document.createElement('div');
      e.id = 'wp-upempty';
      e.textContent =
        'Nothing listed yet: Edit room adds shows and movies (or + Show, + Movie in the search). Every browser here downloads the next episodes of each show, and each movie: the start of it, or the whole movie where you pick that.';
      out.appendChild(e);
    }
    list.forEach(function (x, i) {
      if (x.movie) {
        out.appendChild(movieRow(x, lc));
        return;
      }
      var info = showInfo[x.series],
        eps = showList(x),
        first = showList(x, 1)[0],
        row = document.createElement('div');
      row.className = 'wp-show';
      var h = document.createElement('div');
      h.className = 'wp-show-h';
      var name = document.createElement('b');
      name.textContent = info ? info.Name : '…';
      h.appendChild(name);
      if (x.next)
        h.appendChild(
          mkIconBtn(
            'play_arrow',
            'Play the next episode for the room',
            function () {
              toggleShows(false);
              R.startItem(x.next, true);
            },
            'wp-play'
          )
        );
      row.appendChild(h);
      var n = document.createElement('div');
      n.className = 'wp-show-n';
      var lbl = document.createElement('span');
      lbl.textContent = x.next
        ? 'Next: ' + (first ? epLabel(first) + R.epWhere(first, R.TL, R.sNow()) : '…')
        : 'All watched';
      n.appendChild(lbl);
      row.appendChild(n);
      if (eps.length && lc && lc.status) {
        var d = document.createElement('div');
        d.className = 'wp-eps';
        eps.forEach(function (ep) {
          var st = lc.status(ep.Id),
            b = document.createElement('span');
          b.className = 'wp-badge-dl' + (st.state === 'done' ? ' wp-done' : '');
          b.textContent = 'E' + (ep.IndexNumber || '?') + ' ' + copyBadge(st);
          b.title =
            epLabel(ep) +
            ' — ' +
            (st.state === 'done'
              ? 'downloaded here'
              : st.state === 'downloading'
                ? 'downloading'
                : st.state === 'partial'
                  ? 'partly downloaded'
                  : 'not downloaded yet');
          d.appendChild(b);
        });
        row.appendChild(d);
      }
      out.appendChild(row);
    });
    var key = JSON.stringify(list);
    if (box.wpKey !== key || box.children.length !== out.children.length) {
      box.wpKey = key;
      box.innerHTML = '';
      while (out.firstChild) box.appendChild(out.firstChild);
      return;
    }
    var olds = [].slice.call(box.children),
      news = [].slice.call(out.children); // (moving a node out of `out` reindexes it)
    news.forEach(function (now, i) {
      var was = olds[i],
        wh = was.firstChild,
        nh = now.firstChild;
      if (was.outerHTML === now.outerHTML) return;
      if (wh && nh && wh.className === 'wp-show-h' && wh.outerHTML === nh.outerHTML) {
        while (was.childNodes.length > 1) was.removeChild(was.lastChild);
        while (now.childNodes.length > 1) was.appendChild(now.childNodes[1]);
      } else box.replaceChild(now, was);
    });
  }

  // -- the parts of New room (room-home.js) and of the Shows panel that are the same --
  // A search of Jellyfin for a show or a movie to add. onPick(item).
  function showSearch(onPick) {
    var box = document.createElement('div'),
      q = document.createElement('input'),
      res = document.createElement('div'),
      timer = null,
      seq = 0; // (bumped per request, pick, or clear: a slower older answer never paints over a newer one)
    box.className = 'wp-ed-find';
    q.type = 'search';
    q.placeholder = 'Add a show or a movie…';
    q.autocomplete = 'off';
    q.setAttribute('aria-label', 'Add a show or a movie: search Jellyfin');
    res.className = 'wp-ed-res';
    res.hidden = true;
    box.appendChild(q);
    box.appendChild(res);
    function result(it) {
      var movie = it.Type === 'Movie';
      return mkBtn(
        it.Name + (it.ProductionYear ? '  (' + it.ProductionYear + ')' : '') + (movie ? ' — movie' : ''),
        movie ? 'Add it: everyone downloads it ahead, in parts or whole' : 'Add it, starting at your Jellyfin Next Up',
        function () {
          seq++;
          res.hidden = true;
          q.value = '';
          q.focus(); // (the button had it, and is gone)
          onPick(it);
        }
      );
    }
    function look(term) {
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
          var items = j.Items || [];
          res.innerHTML = '';
          items.forEach(function (it) {
            res.appendChild(result(it));
          });
          res.hidden = !items.length;
        },
        function () {}
      );
    }
    q.addEventListener('input', function () {
      clearTimeout(timer);
      var term = q.value.trim();
      if (term.length < 2) {
        seq++;
        res.hidden = true;
        return;
      }
      timer = setTimeout(function () {
        look(term);
      }, 250);
    });
    return box;
  }
  // The episode a show is at, in two lists: its season, and that season's episodes. onPick(id): the viewer
  // chose one (a season: its first one not watched yet); its false: that couldn't be done, and the lists go
  // back. follow(next): the episode the show has now; lists in use catch up once they are left. `first`: a
  // show with no episode takes its first one not watched yet, else it says to choose one.
  function episodePicker(series, onPick, first) {
    var season = document.createElement('select'),
      ep = document.createElement('select'),
      next, // the episode the show has,
      shown, // and the one the lists are at
      late = true, // the lists are behind
      seasons = null,
      asked = 0; // (a slower older answer never paints over a newer one)
    season.setAttribute('aria-label', 'Season');
    ep.setAttribute('aria-label', 'Next episode');
    function inUse() {
      var a = document.activeElement;
      return ep.options.length > 0 && (a === season || a === ep);
    }
    function episodes(seasonId) {
      return jf('/Shows/' + series + '/Episodes?userId=' + R.A.user + '&seasonId=' + seasonId + '&fields=').then(
        function (j) {
          return j.Items || [];
        }
      );
    }
    function played(e) {
      return !!(e.UserData && e.UserData.Played);
    }
    function unwatched(eps) {
      var e =
        eps.filter(function (x) {
          return !played(x);
        })[0] || eps[0];
      return e ? e.Id : null;
    }
    function draw(eps, at) {
      ep.innerHTML = '';
      eps.forEach(function (e) {
        var text = 'E' + (e.IndexNumber || '?') + ' ' + (e.Name || '') + (played(e) ? ' ✓' : '');
        ep.appendChild(new Option(text + R.epWhere(e, R.TL, R.sNow()), e.Id));
      });
      ep.value = at || '';
      if (ep.selectedIndex >= 0) return;
      var none = new Option('Choose an episode', '');
      none.disabled = true;
      ep.insertBefore(none, ep.firstChild);
      ep.value = '';
    }
    function pick(id) {
      shown = id;
      late = onPick(id) === false;
    }
    function load() {
      var my = ++asked,
        want = next;
      late = false;
      // (the seasons and the episode's own season at once; then that season's episodes)
      Promise.all([
        seasons || jf('/Shows/' + series + '/Seasons?userId=' + R.A.user),
        want
          ? R.item(want).then(
              function (it) {
                return it.SeasonId;
              },
              function () {
                return null;
              }
            )
          : null
      ])
        .then(function (got) {
          seasons = got[0];
          var list = seasons.Items || [],
            sid = got[1] || (list[0] && list[0].Id);
          if (!sid) return;
          return episodes(sid).then(function (eps) {
            if (my !== asked) return;
            if (inUse()) {
              late = true;
              return;
            }
            season.innerHTML = '';
            list.forEach(function (x) {
              season.appendChild(new Option(x.Name || 'Season ' + x.IndexNumber, x.Id));
            });
            season.value = sid;
            var at = want || (first ? unwatched(eps) : null);
            draw(eps, at);
            if (at && at !== want) pick(at);
            else shown = at;
          });
        })
        .then(null, function () {
          if (my === asked) late = true;
        });
    }
    season.addEventListener('change', function () {
      var my = ++asked;
      ep.innerHTML = '';
      episodes(season.value).then(
        function (eps) {
          if (my !== asked) return;
          var at = unwatched(eps);
          draw(eps, at);
          if (at) pick(at);
        },
        function () {
          if (my === asked) late = true;
        }
      );
    });
    ep.addEventListener('change', function () {
      pick(ep.value);
    });
    [season, ep].forEach(function (s) {
      s.addEventListener('blur', function () {
        if (late) load();
      });
    });
    return {
      season: season,
      ep: ep,
      // again: what the lists say of each episode (watched, where it was left) may have changed too
      follow: function (now, again) {
        if (now !== next) {
          next = now;
          late = next !== shown;
        }
        if (again) late = true;
        if (late && !inUse()) load();
      }
    };
  }

  // How much of a movie this viewer downloads, in this room: in pieces as it's watched, or the whole of it
  function wholeSelect(id, on, info, fn) {
    var s = document.createElement('select'),
      secs = info && info.RunTimeTicks ? info.RunTimeTicks / 1e7 : 0;
    s.className = 'wp-whole';
    s.title = 'What this browser downloads of it, in this room (the others pick their own)';
    s.setAttribute('aria-label', 'How much of it to download');
    [
      ['part', 'In parts'],
      ['whole', 'Whole movie']
    ].forEach(function (o) {
      var op = document.createElement('option');
      op.value = o[0];
      op.textContent = o[1] + (o[0] === 'whole' && secs ? ' (up to ~' + gb((secs * WHOLE_BPS) / 8) + ')' : '');
      if ((o[0] === 'whole') === on) op.setAttribute('selected', ''); // (the attribute: renderShows compares markup)
      s.appendChild(op);
    });
    s.addEventListener('click', function (e) {
      e.stopPropagation();
    });
    s.addEventListener('change', function () {
      fn(s.value === 'whole');
    });
    return s;
  }
  var WHOLE_BPS = 5.4e6; // the Smaller quality with its sound (a room's default)

  // a listed movie: its name, Play, and how much of it is here (in pieces: as much as the storage allows)
  function movieRow(x, lc) {
    var info = showInfo[x.movie],
      row = document.createElement('div'),
      h = document.createElement('div');
    row.className = 'wp-show';
    h.className = 'wp-show-h';
    var name = document.createElement('b');
    name.textContent = (info ? info.Name : '…') + (info && info.ProductionYear ? ' (' + info.ProductionYear + ')' : '');
    h.appendChild(name);
    // (one that plays as it is has no parts: it comes whole, nothing to pick)
    if (!(lc && lc.movieHow && lc.movieHow(x.movie) === 'original'))
      h.appendChild(
        wholeSelect(x.movie, R.pref('wp_lc_whole:' + x.movie, '') === 'on', null, function (on) {
          var lc2 = window.__wpLocalCopy;
          if (lc2 && lc2.setWhole) lc2.setWhole(x.movie, on);
          else R.setPref('wp_lc_whole:' + x.movie, on ? 'on' : 'off');
          renderShows();
        })
      );
    h.appendChild(
      mkIconBtn(
        'play_arrow',
        'Play it for the room',
        function () {
          toggleShows(false);
          R.startItem(x.movie, false);
        },
        'wp-play'
      )
    );
    row.appendChild(h);
    var n = document.createElement('div'),
      st = lc && lc.rollStatus ? lc.rollStatus(x.movie) : null,
      whole = lc && lc.status ? lc.status(x.movie) : null;
    n.className = 'wp-show-n';
    n.textContent = R.movieLine({
      want: !!(lc && lc.whole && lc.whole(x.movie)),
      how: lc && lc.movieHow ? lc.movieHow(x.movie) : '',
      roll: st,
      copy: whole,
      streamOnly: !!(lc && lc.streamOnly && lc.streamOnly())
    });
    row.appendChild(n);
    return row;
  }

  R.addMovie = addMovie;
  R.sendCopyState = sendCopyState;
  R.addShow = addShow;
  R.advanceShow = advanceShow;
  R.showOf = showOf;
  R.feedCopies = feedCopies;
  R.wholeSelect = wholeSelect;
  R.episodePicker = episodePicker;
  R.showSearch = showSearch;
  R.mkBtn = mkBtn;
  R.mkIconBtn = mkIconBtn;
  R.myNextUp = myNextUp;
  R.onShows = onShows;
  R.renderShows = renderShows;
  R.roomShows = roomShows;
  R.toggleShows = toggleShows;
  R.ready('shows');
})();
