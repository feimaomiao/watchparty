/* Watch party overlay: GIF search on KLIPY, a view that takes the emote picker's place or the sticker tray's.
 * KLIPY's rules want each search to come from the viewer's own browser, so this one asks it, with the host's
 * app key. The server hands that to people in the room (watchparty/room/gifsearch.py). It stays in a variable
 * here: never on window, in the page, in storage or in an error's text. KLIPY is told the words, the page of
 * results and the room's filter, and nothing of who asks.
 * A part of chat-overlay.js (its header says what the overlay is), which loads it beside itself
 * before it starts; they share window.__wpOverlayApp (O). ES5 only. */
(function () {
  'use strict';
  var inNode = typeof window === 'undefined',
    O = inNode ? require('./chat-overlay.js') : window.__wpOverlayApp,
    klipyUrl = O.klipyUrl;
  var PER_PAGE = 24,
    SIDE_MAX = 2048; // watchparty/chat/gifs.py GIF_SIDE_MAX

  function searchUrl(key, q, page, filter) {
    return (
      'https://api.klipy.com/api/v1/' +
      encodeURIComponent(key) +
      '/gifs/search?q=' +
      encodeURIComponent(q) +
      '&page=' +
      page +
      '&per_page=' +
      PER_PAGE +
      '&content_filter=' +
      encodeURIComponent(filter) +
      '&format_filter=webp,gif'
    );
  }
  // The picture of an item, {url, w, h}, in the first of these sizes the server would take: a WebP, else a GIF
  function pictureOf(item, sizes) {
    var side = function (n) {
        return typeof n === 'number' && n % 1 === 0 && n > 0 && n <= SIDE_MAX;
      },
      file = item.file || {},
      found = null;
    ['webp', 'gif'].forEach(function (kind) {
      sizes.forEach(function (size) {
        var p = file[size] && file[size][kind];
        if (!found && p && klipyUrl(p.url) && side(p.width) && side(p.height))
          found = { url: p.url, w: p.width, h: p.height };
      });
    });
    return found;
  }
  // An item of KLIPY's answer -> {gif: as a message carries it, small: the picture to pick it by}; null for what
  // can't be sent (an ad, a GIF with no size that fits)
  function gifOf(item) {
    if (!item || typeof item !== 'object' || (item.type && item.type !== 'gif')) return null;
    var id = [item.slug, item.id].filter(function (x) {
        return (typeof x === 'string' || typeof x === 'number') && /^[A-Za-z0-9_-]{1,200}$/.test(x);
      })[0],
      sent = pictureOf(item, ['md', 'sm', 'hd', 'xs']),
      small = pictureOf(item, ['sm', 'xs', 'md', 'hd']),
      title = typeof item.title === 'string' ? item.title.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    if (id == null || !sent) return null;
    return {
      gif: { kind: 'klipy', id: String(id), url: sent.url, w: sent.w, h: sent.h, title: title || 'GIF' },
      small: small
    };
  }
  // What KLIPY said (a status, and its JSON or null) -> {items, more}, or {say}: why there are none. Its docs
  // don't say what a refusal looks like, so the status decides.
  function answerOf(status, j) {
    var ok = status >= 200 && status < 300,
      d = (ok && j && j.data) || {};
    if (status === 429) return { say: 'many' };
    if ((status >= 400 && status < 500) || (ok && j && j.result === false)) return { say: 'refused' };
    if (!Array.isArray(d.data)) return { say: 'away' };
    return { items: d.data.map(gifOf).filter(Boolean), more: d.has_next === true };
  }

  if (inNode) {
    module.exports = { searchUrl: searchUrl, gifOf: gifOf, answerOf: answerOf };
    return;
  }

  var state = O.state;
  var SAY = {
    '': 'KLIPY sees what you search for and your IP address.',
    busy: 'Searching…',
    many: 'This server has used up its searches for now. Try again later.',
    refused: "KLIPY refused this server's key. Whoever runs the server can set another.",
    away: "Can't reach KLIPY. Check your connection or your ad blocker, and try again.",
    server: "Can't reach the server. Try again in a moment.",
    signedout: 'You are signed out. Reload the page to sign in again.',
    off: 'GIF search was turned off on this server.',
    filter: "The room's GIF filter changed. Search again."
  };
  var key = '', // the host's
    keyId = null, // which one (state.gifSearch is the server's now)
    answers = O.dict(), // KLIPY's, for this page's life: filter, page and words -> {items, more}
    run = 0, // goes up with each search: an answer to an older one is dropped
    stop = null, // what ends the request that is out
    now = fresh(''), // the search on the screen, the same in both places
    views = [];
  function fresh(say, q) {
    return { q: q || '', filter: '', page: 0, items: [], more: false, say: say };
  }
  function forgetKey() {
    key = '';
    keyId = null;
  }
  function cancel() {
    run++;
    if (stop) stop.abort();
    stop = null;
  }

  // -> {key}, or {say}: the one this page has, or the server's
  function theKey() {
    var id = state.gifSearch;
    if (!id) return Promise.resolve({ say: 'off' });
    if (key) return Promise.resolve({ key: key });
    return fetch(window.__wpBase + '/rooms/' + state.groupId.replace(/^room:/, '') + '/gif-search', {
      method: 'POST',
      headers: { 'X-Jellyfin-Token': O.accessToken() },
      cache: 'no-store'
    }).then(function (r) {
      if (!r.ok) return { say: r.status === 404 ? 'off' : r.status === 401 ? 'signedout' : 'server' };
      return r.json().then(function (j) {
        // (it changed while this was on its way, and this is not the new one)
        if (state.gifSearch !== id && state.gifSearch !== j.id) return theKey();
        key = j.key;
        keyId = j.id;
        return { key: key };
      });
    });
  }
  function askKlipy(k, at, page) {
    stop = new AbortController();
    return fetch(searchUrl(k, at.q, page, at.filter), {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: stop.signal
    }).then(
      function (r) {
        return r.json().then(
          function (j) {
            return answerOf(r.status, j);
          },
          function () {
            return answerOf(r.status, null);
          }
        );
      },
      function () {
        return { say: 'away' };
      }
    );
  }
  // -> {items, more} or {say}. A key KLIPY refuses is dropped, and the server asked once more: it may have a
  // new one that this page hasn't heard of. refused: the one that was.
  function ask(my, at, page, refused) {
    return theKey().then(function (got) {
      if (my !== run || !got.key) return got;
      if (got.key === refused) {
        forgetKey();
        return { say: 'refused' };
      }
      return askKlipy(got.key, at, page).then(function (a) {
        if (my !== run || a.say !== 'refused') return a;
        forgetKey();
        return ask(my, at, page, got.key);
      });
    });
  }
  // The next page of what is on the screen
  function next() {
    if (now.say === 'busy') return;
    var at = now,
      page = at.page + 1,
      my = ++run,
      k = [at.filter, page, at.q].join(' ');
    function show(a) {
      if (my !== run) return;
      stop = null;
      if (a.items) {
        answers[k] = a;
        at.page = page;
        at.items = at.items.concat(a.items);
        at.more = a.more;
      }
      at.say = a.say || '';
      draw();
    }
    if (answers[k]) return show(answers[k]);
    at.say = 'busy';
    draw();
    ask(my, at, page).then(show, function () {
      show({ say: 'server' }); // (never the error itself: it could name the address, and the key is in it)
    });
  }
  function search(q) {
    q = q.trim();
    if (!q || (now.say === 'busy' && now.q === q)) return;
    cancel();
    now = fresh('', q);
    now.filter = state.gifFilter;
    next();
  }
  // The server's search: another key, or none (`joined`, `gif-search`)
  function gifSearchIs(id) {
    state.gifSearch = id || null;
    if (state.gifSearch !== keyId) forgetKey();
    if (!state.gifSearch) {
      cancel();
      now = fresh('off', now.q);
    } else if (now.say === 'off') now = fresh('', now.q);
    draw();
  }
  // The room's filter (`joined`, `room-meta`): what was found with another goes, and so does what is on its way
  function gifFilterIs(filter) {
    filter = filter || 'medium'; // (party.py GIF_FILTER: the default isn't sent)
    if (filter === state.gifFilter) return;
    state.gifFilter = filter;
    if (!now.filter) return;
    cancel();
    now = fresh('filter', now.q);
    draw();
  }

  // ---- the view ----
  function el(tag, cls, icon, name) {
    var e = document.createElement(tag);
    e.className = cls;
    if (tag === 'button') e.type = 'button';
    if (icon) e.setAttribute('data-wp-icon', icon);
    if (name) {
      e.title = name;
      e.setAttribute('aria-label', name);
    }
    return e;
  }
  function cell(it) {
    var b = el('button', 'wp-emote-pick wp-gif-pick'),
      img = el('img', 'wp-emote');
    b.title = it.gif.title;
    b._wpGif = it.gif;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.draggable = false;
    img.alt = it.gif.title;
    img.src = it.small.url;
    b.appendChild(img);
    return b;
  }
  function draw() {
    views.forEach(function (v) {
      v.draw();
    });
    // (a GIF taken away in the middle of its drag: see trayGifs)
    if (state.stkDrag && !document.body.contains(state.stkDrag.btn)) state.stkDrag.cancel();
  }
  // Puts the search into `box`, the picker or the tray: a button in its .wp-emote-bar, there while the server has
  // the search, and the view, which hides the rest of the box while it is up. wire(grid): what a GIF picked in
  // it does there. -> {hide(), focus(): is it up}
  function gifSearchInto(box, wire) {
    var bar = box.querySelector('.wp-emote-bar'),
      open = el('button', 'wp-gs-btn', 'search'),
      view = el('div', 'wp-gs'),
      head = el('div', 'wp-emote-bar'),
      back = el('button', 'wp-gs-btn', 'arrow_back', 'Back'),
      words = el('input', 'wp-emote-search'),
      go = el('button', 'wp-gs-btn', 'search', 'Search'),
      scroll = el('div', 'wp-emote-scroll'),
      grid = el('div', 'wp-emote-grid wp-gif-grid'),
      note = el('div', 'wp-gs-note'),
      more = el('button', 'wp-gs-btn wp-gs-more'),
      drawn = null, // the search whose GIFs the grid has
      up = false;
    open.textContent = 'More GIFs';
    open.title = 'Search KLIPY for a GIF';
    open.hidden = true;
    view.setAttribute('role', 'group');
    view.setAttribute('aria-label', 'GIF search');
    words.type = 'search';
    words.maxLength = 100;
    words.autocomplete = 'off';
    words.placeholder = 'Search KLIPY'; // (KLIPY's rules ask for these words)
    words.setAttribute('aria-label', 'Search KLIPY');
    words.setAttribute('enterkeyhint', 'search');
    scroll.setAttribute('data-wp', 'gsscroll');
    note.setAttribute('role', 'status');
    more.textContent = 'More';
    [back, words, go].forEach(function (x) {
      head.appendChild(x);
    });
    [grid, note, more].forEach(function (x) {
      scroll.appendChild(x);
    });
    view.appendChild(head);
    view.appendChild(scroll);
    bar.appendChild(open);
    box.appendChild(view);
    wire(grid);

    function show(on) {
      up = on;
      box.classList.toggle('wp-gs-on', on);
      if (on) drawIt();
    }
    function leave() {
      show(false);
      bar.querySelector('input').focus();
    }
    function drawIt() {
      open.hidden = !state.gifSearch;
      if (!up) return;
      if (!state.gifSearch && !box.offsetWidth) return show(false); // (out of sight: it is just not there any more)
      var inUse = grid.contains(document.activeElement),
        atMore = document.activeElement === more;
      if (drawn !== now) {
        drawn = now;
        grid.textContent = '';
        scroll.scrollTop = 0;
        if (inUse) words.focus();
      }
      var had = grid.children.length;
      now.items.slice(had).forEach(function (it) {
        grid.appendChild(cell(it));
      });
      note.textContent =
        now.say || !now.filter ? SAY[now.say] : now.items.length ? '' : 'KLIPY found nothing for “' + now.q + '”.';
      more.hidden = !now.more;
      if (atMore && more.hidden) (grid.children[had] || words).focus();
    }
    open.addEventListener('click', function () {
      words.value = bar.querySelector('input').value || now.q; // (what the list here didn't have)
      show(true);
      words.focus();
      words.select();
    });
    back.addEventListener('click', leave);
    go.addEventListener('click', function () {
      search(words.value);
    });
    more.addEventListener('click', next);
    view.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return; // the IME's own Enter / Escape
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation(); // (one step back: the picker or the tray stays)
        leave();
      } else if (e.key === 'Enter' && e.target === words) {
        e.preventDefault();
        search(words.value);
      }
    });
    views.push({ draw: drawIt });
    drawIt();
    return {
      hide: function () {
        show(false);
      },
      focus: function () {
        if (up) words.focus();
        return up;
      }
    };
  }

  O.gifSearchInto = gifSearchInto;
  O.gifSearchIs = gifSearchIs;
  O.gifFilterIs = gifFilterIs;
  O.ready('gifsearch');
})();
