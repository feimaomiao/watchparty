/* Party room: the room's shows and movies, and their part of Settings (Shows): the list, adding to it, and
 * what every browser downloads ahead (the next episodes of each show, whole, and the start of each movie,
 * in pieces -- local-copy-roll.js).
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
    pref = R.pref,
    send = R.send,
    showInfo = R.showInfo;

  // -- the room's shows (spec 2026-10-30 §12): what every browser downloads ahead --
  var showEps = {},
    showsSig = ''; // series id -> {next, n, eps (from next), at}; the list last drawn
  function roomShows() {
    return R.SHOWS;
  }
  // This viewer's changes hold here at once, over the list the room last sent, until it sends one that has them:
  // the next click builds on them, not on what the room had before its answer came (quick ones would undo each
  // other). One the room never took (someone else's went the other way) is let go after HOLD_MS.
  var given = [], // the room's list as it last sent it
    pending = [], // {op(list): the list with the change, or the same one when it has it; at}
    HOLD_MS = 5000;
  function onShows(list) {
    given = list || [];
    settle();
  }
  function settle() {
    var list = given;
    pending = pending.filter(function (p) {
      var was = list;
      if (Date.now() - p.at < HOLD_MS) list = p.op(list);
      return list !== was;
    });
    R.SHOWS = list;
    var sig = JSON.stringify(list);
    if (sig !== showsSig) {
      showsSig = sig;
      renderShows(); // (at once: what a new one's rows need is still to be asked for)
      refreshShows();
      R.renderInfo();
    }
  }
  // op: a change to the list; frame: how to say it (none: the whole list as it leaves it, for a removal and a new
  // order, which have no frame of their own). -> whether it was sent, or needn't be
  function change(op, frame) {
    var list = op(roomShows());
    if (list === roomShows()) return true;
    var whole = {
      type: 'room-meta',
      shows: list.map(function (x) {
        return x.movie ? { movie: x.movie } : { series: x.series, next: x.next || null };
      })
    };
    if (!R.sendChange(frame || whole)) return false;
    pending.push({ op: op, at: Date.now() });
    setTimeout(settle, HOLD_MS);
    settle();
    return true;
  }
  function keyOf(x) {
    return x.series || x.movie;
  }
  function find(list, key) {
    for (var i = 0; i < list.length; i++) if (keyOf(list[i]) === key) return list[i];
    return null;
  }
  function showOf(key) {
    return find(roomShows(), key);
  }
  // episodes of each show kept ahead: local-copy.js ahead(); before it has loaded, the same setting read
  // here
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
  // A show or a movie on the list; next: the episode a show starts at (none: the viewer's own Next Up).
  // -> whether it is on it; what went wrong was said
  var SHOWS_MAX = 30; // (party.py's, which takes no more and says nothing)
  function add(id, movie, next) {
    if (showOf(id)) return Promise.resolve(true);
    return Promise.resolve(movie ? null : next || myNextUp(id)).then(
      function (n) {
        if (!showOf(id) && roomShows().length >= SHOWS_MAX) {
          R.notice('The list is full (' + SHOWS_MAX + '): take something off it first.');
          return false;
        }
        var x = movie ? { movie: id } : { series: id, next: n || null, nextAt: R.sNow() };
        return change(
          function (list) {
            return find(list, id) ? list : list.concat(x);
          },
          movie ? { type: 'shows', op: 'add', movie: id } : { type: 'shows', op: 'add', series: id, next: x.next }
        );
      },
      function () {
        R.notice("Couldn't look that show up.");
        return false;
      }
    );
  }
  function takeOff(key) {
    var ok = change(function (list) {
      return !find(list, key)
        ? list
        : list.filter(function (x) {
            return keyOf(x) !== key;
          });
    });
    if (ok) said(nameOf(key) + ' is off the list');
  }
  function moveUp(key) {
    var list = roomShows(),
      i = list.indexOf(showOf(key));
    if (i < 1) return;
    var over = keyOf(list[i - 1]);
    var ok = change(function (list) {
      var x = find(list, key),
        to = list.indexOf(find(list, over));
      if (!x || to < 0 || list.indexOf(x) < to) return list;
      var out = list.filter(function (y) {
        return y !== x;
      });
      out.splice(to, 0, x);
      return out;
    });
    if (ok) said(nameOf(key) + ' is number ' + i + ' of ' + list.length);
  }
  // the episode a show is at, picked in its row -> whether it was sent
  function pickNext(series, id) {
    var at = R.sNow();
    return change(
      function (list) {
        var x = find(list, series);
        return !x || x.next === id
          ? list
          : list.map(function (y) {
              return y === x ? Object.assign({}, x, { next: id, nextAt: at }) : y;
            });
      },
      { type: 'shows', op: 'next', series: series, next: id }
    );
  }
  // (for a screen reader: what a click did to the list, which the eye sees)
  function said(text) {
    $('wp-showsaid').textContent = text;
  }
  function nameOf(key) {
    var info = showInfo[key];
    return !info
      ? '…'
      : info.Name + (info.Type === 'Movie' && info.ProductionYear ? ' (' + info.ProductionYear + ')' : '');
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
  // What this page holds of what the room plays, for everyone's Settings, Shows (the copy-state frame):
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
  // -- Settings, Shows. Each listed show or movie has one row for as long as it is listed, brought up to date
  // where it stands: a redraw (every 2 s while it's on show: the badges move) leaves an open list, the
  // keyboard's place and a button being pressed alone --
  var rows = Object.create(null), // series or movie id -> {el, update(x, first)}
    onShow = false, // Settings is up at Shows
    again = false; // it has just come up: the episode lists' words (watched, where it was left) may be old
  function mkRow(x) {
    var key = keyOf(x),
      el = document.createElement('div'),
      name = document.createElement('b'),
      parts = x.movie ? movieParts(key) : showParts(key);
    var play = mkIconBtn(
        'play_arrow',
        x.movie ? 'Play it for the room' : 'Play this episode for the room',
        function () {
          var now = showOf(key);
          if (!now) return;
          R.closeSettings();
          R.startItem(now.movie || now.next, !now.movie);
        },
        'wp-play'
      ),
      up = mkIconBtn('arrow_upward', 'Earlier in the list (it downloads first)', function () {
        moveUp(key);
      }),
      off = mkIconBtn('close', 'Take it off the list', function () {
        takeOff(key);
      });
    el.className = 'wp-ed-row wp-show' + (x.movie ? ' wp-ed-movie' : '');
    el.setAttribute('role', 'group');
    el.tabIndex = -1; // (the keyboard's place when one of its buttons goes: keepFocus)
    [name, play, up, off].concat(parts.els).forEach(function (n) {
      el.appendChild(n);
    });
    return {
      el: el,
      update: function (now, first) {
        var called = nameOf(key);
        if (name.textContent !== called) {
          name.textContent = name.title = called;
          el.setAttribute('aria-label', called);
          [play, up, off].forEach(function (b) {
            b.setAttribute('aria-label', b.title + ': ' + called);
          });
        }
        // (not `disabled`, which would take the keyboard off it as it gets to the top)
        up.setAttribute('aria-disabled', first ? 'true' : 'false');
        play.hidden = !now.movie && !now.next;
        parts.update(now, window.__wpLocalCopy);
      }
    };
  }
  // a movie's row: how much of it comes here, and what is here
  function movieParts(id) {
    var line = document.createElement('div'),
      whole = wholeSelect(function (on) {
        var lc = window.__wpLocalCopy;
        if (lc && lc.setWhole) lc.setWhole(id, on);
        else R.setPref('wp_lc_whole:' + id, on ? 'on' : 'off');
        renderShows();
      });
    line.className = 'wp-show-n';
    return {
      els: [whole.el, line],
      update: function (now, lc) {
        // (one that plays as it is has no parts: it comes whole, nothing to pick)
        whole.el.hidden = !!(lc && lc.movieHow && lc.movieHow(id) === 'original');
        whole.set(R.pref('wp_lc_whole:' + id, '') === 'on', showInfo[id]);
        put(line, movieState(id, lc));
      }
    };
  }
  // a show's: the episode it is at, and a badge for each one kept ahead
  function showParts(series) {
    var line = document.createElement('div'),
      drawn = '',
      at = episodePicker(series, function (id) {
        return !!id && pickNext(series, id); // (a season with no episodes: back to the room's)
      });
    line.className = 'wp-eps';
    return {
      els: [at.season, at.ep, line],
      update: function (now, lc) {
        at.follow(now.next, again);
        var badges = (lc && lc.status ? showList(now) : []).map(function (ep) {
          var st = lc.status(ep.Id);
          return [
            'E' + (ep.IndexNumber || '?') + ' ' + copyBadge(st),
            epLabel(ep) + ': ' + (BADGE_SAYS[st.state] || 'not downloaded yet'),
            st.state === 'done'
          ];
        });
        if (JSON.stringify(badges) === drawn) return;
        drawn = JSON.stringify(badges);
        line.innerHTML = '';
        badges.forEach(function (b) {
          var e = document.createElement('span');
          e.className = 'wp-badge-dl' + (b[2] ? ' wp-done' : '');
          e.textContent = b[0];
          e.title = b[1];
          line.appendChild(e);
        });
      }
    };
  }
  var BADGE_SAYS = { done: 'downloaded here', downloading: 'downloading', partial: 'partly downloaded' };
  function put(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }
  // how much of a listed movie is here (in pieces: as much as the storage allows)
  function movieState(id, lc) {
    return R.movieLine({
      want: !!(lc && lc.whole && lc.whole(id)),
      how: lc && lc.movieHow ? lc.movieHow(id) : '',
      roll: lc && lc.rollStatus ? lc.rollStatus(id) : null,
      copy: lc && lc.status ? lc.status(id) : null,
      streamOnly: !!(lc && lc.streamOnly && lc.streamOnly())
    });
  }
  // the rows, in the list's order. Only a real new order moves any, and then around the one in use: a node
  // that is moved loses the keyboard and closes its open list
  function placeRows(list) {
    var box = $('wp-showlist'),
      held = -1;
    var els = list.map(function (x, i) {
      var r = rows[keyOf(x)] || (rows[keyOf(x)] = mkRow(x));
      if (r.el.parentNode !== box) box.appendChild(r.el);
      if (r.el.contains(document.activeElement)) held = i;
      return r.el;
    });
    var moved = els.some(function (el, i) {
      return box.children[i] !== el;
    });
    if (!moved) return;
    els.forEach(function (el, i) {
      if (i !== held) box.insertBefore(el, i < held ? els[held] : null);
    });
  }
  // the keyboard's row went: on to the one in its place (the last; with none, the search)
  function keepFocus(at, list) {
    var next = list[Math.min(at, list.length - 1)];
    (next ? rows[keyOf(next)].el : $('wp-showadd').querySelector('input')).focus();
  }
  function drawList() {
    var list = roomShows(),
      box = $('wp-showlist'),
      lost = -1;
    Object.keys(rows).forEach(function (key) {
      if (showOf(key)) return;
      var el = rows[key].el;
      if (el.contains(document.activeElement)) lost = [].indexOf.call(box.children, el);
      box.removeChild(el);
      delete rows[key];
    });
    $('wp-upempty').hidden = list.length > 0;
    placeRows(list);
    list.forEach(function (x, i) {
      rows[keyOf(x)].update(x, i === 0);
    });
    again = false;
    if (lost >= 0) keepFocus(lost, list);
  }
  // who holds how much of what's on (each browser's own storage decides), from the copy-states frame; and how
  // full this browser's storage for copies is (every room's together)
  function drawStorage(lc) {
    var on = (R.HOLDERS || []).filter(function (u) {
      return R.TL && u.item === R.TL.item;
    });
    $('wp-holders').hidden = !on.length;
    put($('wp-holders'), on.length ? 'Now playing — ' + on.map(holderLine).join(' · ') : '');
    if (lc && lc.usedBytes)
      put(
        $('wp-used'),
        gb(lc.usedBytes()) +
          ' of ' +
          (lc.budgetSet ? lc.budgetSet() : +R.pref('wp_lc_budget_gb', 10) || 10) +
          ' GB used'
      );
  }
  // Download now turns Streaming only off (local-copy.js downloadNow): with it on, a first click says so on
  // the button, and a second within DLNOW_CONFIRM_MS goes ahead
  var DLNOW_CONFIRM_MS = 4000,
    sureUntil = 0;
  function nowState() {
    var lc = window.__wpLocalCopy;
    return lc && lc.nowState ? lc.nowState() : { can: false, why: 'off' };
  }
  function downloadNow() {
    var lc = window.__wpLocalCopy;
    if (nowState().why === 'streamonly' && Date.now() >= sureUntil) {
      sureUntil = Date.now() + DLNOW_CONFIRM_MS;
      setTimeout(renderShows, DLNOW_CONFIRM_MS + 100);
    } else {
      sureUntil = 0;
      if (lc && lc.downloadNow) lc.downloadNow().then(renderShows, renderShows);
    }
    renderShows();
  }
  function drawNow() {
    var dn = $('wp-dlnow'),
      ns = nowState();
    dn.disabled = !ns.can;
    put(
      dn,
      ns.why === 'streamonly' && Date.now() < sureUntil ? 'Turn off Streaming only and download?' : 'Download now'
    );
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
  }
  var fedN = 0; // the episodes ahead last looked up: Streaming only off, or a new count, looks again
  function renderShows() {
    var n = Math.max(1, aheadN()),
      count = roomShows().length;
    if (n !== fedN) {
      fedN = n;
      refreshShows();
    }
    put($('wp-showsbtn'), count ? 'Shows (' + count + ')' : 'Shows');
    if (!onShow) return;
    drawList();
    drawStorage(window.__wpLocalCopy);
    drawNow();
  }
  // in a room (room.js wireUi): the part's own controls, and the ways to it
  function wireShows() {
    var open = function () {
      R.openSettings('shows');
    };
    $('wp-showsbtn').addEventListener('click', open);
    $('wp-dl').addEventListener('click', open);
    $('wp-showadd').appendChild(
      showSearch(function (it) {
        add(it.Id, it.Type === 'Movie').then(function (ok) {
          if (ok) said(it.Name + ' is on the list');
        });
      }, 'Nothing in Jellyfin by that name')
    );
    $('wp-dlnow').addEventListener('click', downloadNow);
    $('wp-copies').addEventListener('click', function () {
      if (window.__wpLocalCopy) window.__wpLocalCopy.open();
    });
    window.addEventListener('wp-settings', function (e) {
      var up = e.detail.open && e.detail.part === 'shows';
      if (up === onShow) return;
      onShow = again = up;
      if (!up) return;
      renderShows();
      refreshShows();
    });
    setInterval(function () {
      if (onShow) renderShows();
    }, 2000);
  }

  // -- the parts of New room (room-home.js) and of Settings, Shows that are the same --
  // A search of Jellyfin for a show or a movie to add: onPick(item). none: what to say when it finds nothing
  // (left out: nothing is said).
  function showSearch(onPick, none) {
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
          if (!items.length && none) res.innerHTML = '<p class="wp-dim" role="status">' + none + '</p>';
          res.hidden = !res.firstChild;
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
  // chose one (a season: its first one not watched yet, null: it has none); its false: that couldn't be done,
  // and the lists go back. follow(next): the episode the show has now; lists in use catch up once they are
  // left. `first`: a show with no episode takes its first one not watched yet, else it says to choose one.
  function episodePicker(series, onPick, first) {
    var season = document.createElement('select'),
      ep = document.createElement('select'),
      next, // the episode the show has,
      shown, // and the one the lists are at
      late = true, // the lists are behind,
      wait = 0, // and are not asked for before then: Jellyfin has just failed to say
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
    function failed() {
      late = true;
      wait = Date.now() + 30000;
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
          if (my === asked) failed();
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
          pick(at);
        },
        function () {
          if (my === asked) failed();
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
          wait = 0;
        }
        if (again) {
          late = true;
          wait = 0;
        }
        if (late && Date.now() >= wait && !inUse()) load();
      }
    };
  }

  // How much of a movie this viewer downloads, in this room: in pieces as it's watched, or the whole of it.
  // fn(whole) on a pick; set(whole, the movie's item) shows it, but not under a list in use
  var WHOLE_BPS = 5.4e6; // the Smaller quality with its sound (a room's default)
  function wholeSelect(fn) {
    var s = document.createElement('select');
    s.className = 'wp-whole';
    s.title = 'What this browser downloads of it, in this room (the others pick their own)';
    s.setAttribute('aria-label', 'How much of it to download');
    s.appendChild(new Option('In parts', 'part'));
    s.appendChild(new Option('Whole movie', 'whole'));
    s.addEventListener('change', function () {
      fn(s.value === 'whole');
    });
    return {
      el: s,
      set: function (whole, info) {
        if (s === document.activeElement) return;
        var secs = info && info.RunTimeTicks ? info.RunTimeTicks / 1e7 : 0;
        put(s.options[1], 'Whole movie' + (secs ? ' (up to ~' + gb((secs * WHOLE_BPS) / 8) + ')' : ''));
        s.value = whole ? 'whole' : 'part';
      }
    };
  }

  // from elsewhere on the page (its search): added, and seen in the list
  R.addToList = function (id, movie, next) {
    add(id, movie, next).then(function (ok) {
      if (ok) R.openSettings('shows');
    });
  };
  R.sendCopyState = sendCopyState;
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
  R.wireShows = wireShows;
  R.ready('shows');
})();
