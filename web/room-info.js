/* Party room: the room info view, what the stage shows before there's a picture (instead of a blank black canvas). Nothing playing: the lobby, one of the room's
 * shows featured (its Jellyfin backdrop and logo, the next episode, Play for the room) with the others
 * in a strip to feature instead; no shows: how to start. An item that hasn't started here yet: its
 * title card, with what the room is doing, until its picture plays (joining a room that's well into
 * an item shows none); one that comes on by itself (the next episode) gets a short one, its words and
 * nothing to press, which fades in over the last picture and out over the next. In a call, the cameras
 * take the right half of the lobby and of a card the room is paused on (slotTakes): __wpHost.callSlot()
 * is #wp-infocall then, and 'wp-callslot' on window says it changed (overlay-call.js stages them there).
 * A part of room.js (its header says what the page does): room.html loads it after room.js, whose
 * window.__wpRoomApp (R) it shares. ES5 only. */
(function () {
  'use strict';
  var R = window.__wpRoomApp;
  var $ = R.$,
    callLine = R.callLine,
    episodePlace = R.episodePlace,
    epLabel = R.epLabel,
    hereLine = R.hereLine,
    imageUrl = R.imageUrl,
    infoArt = R.infoArt,
    infoMeta = R.infoMeta,
    jf = R.jf,
    sNow = R.sNow,
    slotTakes = R.slotTakes,
    SLOT_WAIT_MS = R.SLOT_WAIT_MS,
    targetPos = R.targetPos;

  var CARD_LATE_S = 3; // further into the item than this when it came on here: no title card
  var OUT_MS = 600; // the card's fade as the picture comes up (room.css)
  var got = {},
    asked = {}; // id -> the item (Users/Items: overview, image tags); ids already asked for
  var gotN = 0; // items come in so far (a redraw's cue: one asked for again comes back)
  var card = null; // {item, on, quick}: the item a title card is for, whether it still shows, and whether
  // it came on by itself (a short card: its words only, until the room pauses on it)
  var feat = 0; // which of the room's shows the lobby features (this viewer's pick)
  var pick = -1; // on a paused item's title card: a show of the room's looked at instead (-1: what's on)
  var home = false; // this viewer went to the room's home (its lobby) while an item is on (← in the header): the picture plays on in a small window; ← again is the homepage
  var nextsFor; // the item on when the shows' next episodes were last asked for (their places move)
  var mode = null; // 'lobby' | 'card' | null (the picture)
  var sig = '',
    outT = null,
    artOn = null,
    artLayer = 0;
  var heldAt = 0,
    slotT = null,
    slotWas = false; // since when the room is paused on this card (0: it isn't); what 'wp-callslot' last said
  var modeAt = 0; // when this mode came up
  var stripX = 0; // how far the lobby's strip of shows is scrolled (kept across rebuilds)
  var ART_W = Math.min(1920, Math.ceil((window.innerWidth * (window.devicePixelRatio || 1)) / 480) * 480);

  function getItem(id) {
    if (!id || got[id] || asked[id] || !R.A) return;
    asked[id] = true;
    // (room.js's R.item: one request with the player's for the same item; a page without it asks itself)
    (R.item ? R.item(id) : jf('/Users/' + R.A.user + '/Items/' + id)).then(
      function (it) {
        got[id] = it;
        gotN++;
        render();
      },
      function () {
        delete asked[id];
      }
    );
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function button(key, label, icon, fn, primary) {
    var b = el('button', primary ? 'wp-primary' : 'wp-info-quiet');
    b.type = 'button';
    b.setAttribute('data-k', key);
    if (icon) {
      var i = el('span', 'material-icons', icon);
      i.setAttribute('aria-hidden', 'true');
      b.appendChild(i);
    }
    b.appendChild(document.createTextNode(label));
    b.addEventListener('click', fn);
    return b;
  }

  // -- which view --
  function whichMode() {
    var tl = R.TL;
    if (!R.joined) return null;
    if (!tl || !tl.item) {
      card = null;
      home = false;
      return 'lobby';
    }
    if (!card || card.item !== tl.item) {
      card = {
        item: tl.item,
        on: !(tl.phase === 'playing' && targetPos(tl, sNow()) > CARD_LATE_S),
        quick: tl.phase !== 'paused'
      };
      pick = -1;
    }
    if (home) return 'lobby';
    return card.on ? 'card' : null;
  }
  function slotOn() {
    return slotTakes({
      mode: mode,
      was: slotWas,
      phase: R.TL && R.TL.phase,
      heldMs: heldAt ? Date.now() - heldAt : 0
    });
  }
  // the room paused on the card, or not any more (every render)
  function slotHeld() {
    var on = mode === 'card' && !!R.TL && R.TL.phase === 'paused';
    if (on === !!heldAt) return;
    heldAt = on ? Date.now() : 0;
    clearTimeout(slotT);
    if (on) slotT = setTimeout(slotCheck, SLOT_WAIT_MS + 20);
  }
  function slotCheck() {
    if (slotOn() === slotWas) return;
    slotWas = !slotWas;
    try {
      window.dispatchEvent(new Event('wp-callslot'));
    } catch (e) {}
  }
  function setMode(m) {
    if (m === mode) return;
    var box = $('wp-info'),
      was = mode;
    var shown = Date.now() - modeAt,
      linger = m ? 0 : R.titleLinger(was === 'card' && !!card && card.quick, shown);
    mode = m;
    modeAt = Date.now();
    document.body.classList.toggle('wp-info-on', !!m);
    clearTimeout(outT);
    if (m) {
      box.hidden = false;
      box.classList.remove('wp-info-out');
    } else {
      box.style.setProperty('--wp-linger', linger + 'ms');
      box.classList.add('wp-info-out'); // the picture comes up from behind it
      outT = setTimeout(function () {
        if (!mode) {
          box.hidden = true;
          sig = '';
        }
      }, OUT_MS + linger);
    }
    slotCheck();
    if (!!was !== !!m) {
      try {
        window.dispatchEvent(new Event('wp-infoview'));
      } catch (e) {}
    }
  }

  // -- the backdrop: two layers, the new one fading in over the old once it has loaded --
  function setArt(url) {
    if (url === artOn) return;
    artOn = url;
    var layers = $('wp-info').querySelectorAll('.wp-info-art');
    if (!url) {
      layers[0].classList.remove('wp-in');
      layers[1].classList.remove('wp-in');
      return;
    }
    var im = new Image();
    im.onload = function () {
      if (artOn !== url) return;
      artLayer ^= 1;
      var next = layers[artLayer],
        prev = layers[artLayer ^ 1];
      next.style.backgroundImage = 'url("' + url + '")';
      next.classList.add('wp-in');
      prev.classList.remove('wp-in');
    };
    im.src = url;
  }

  // -- the parts of the body --
  function titleBlock(it, name) {
    var h = el('h2', 'wp-info-title'),
      u = imageUrl(R.JF, infoArt(it).logo, 800);
    if (!u) {
      h.textContent = name;
      return h;
    }
    var img = el('img', 'wp-info-logo');
    img.alt = name;
    img.onerror = function () {
      h.textContent = name;
      h.classList.remove('wp-has-logo');
    };
    img.src = u;
    h.classList.add('wp-has-logo');
    h.appendChild(img);
    return h;
  }
  function episodeBlock(ep, upNext) {
    var p = el('p', 'wp-info-ep'),
      where = episodePlace(ep);
    if (ep.Name) p.appendChild(el('span', 'wp-info-epname', ep.Name));
    if (where)
      p.appendChild(
        el(
          'span',
          'wp-info-where',
          (upNext ? 'Up next: ' + where.charAt(0).toLowerCase() + where.slice(1) : where) +
            (upNext ? R.epWhere(ep, R.TL, sNow()) : '')
        )
      );
    return p;
  }
  function metaBlock(it) {
    var m = infoMeta(it);
    if (!m.length) return null;
    var p = el('p', 'wp-info-meta');
    m.forEach(function (x) {
      p.appendChild(el('span', 'wp-info-' + x.k, x.t));
    });
    return p;
  }
  function add(box, node) {
    if (node) box.appendChild(node);
  }
  // The overlay's chat, call and stickers (window.__wpOverlay), as plain buttons: the dock is small and
  // off at the edge, and on this view there's nothing to keep out of the way of.
  function overlayView() {
    var o = window.__wpOverlay;
    try {
      return o ? o.view() : null;
    } catch (e) {
      return null;
    }
  }
  function together() {
    var o = window.__wpOverlay,
      v = overlayView();
    if (!v) return null;
    var box = el('div', 'wp-info-together'),
      who = v.inCall ? '' : callLine(v.members);
    if (who) box.appendChild(el('span', 'wp-info-live', who));
    if (!v.inCall && v.canCall) {
      box.appendChild(
        button('voice', who ? 'Join with voice' : 'Voice call', 'call', function () {
          o.call(false);
        })
      );
      box.appendChild(
        button('video', who ? 'Join with video' : 'Video call', 'videocam', function () {
          o.call(true);
        })
      );
    }
    var chat = button('chat', v.chat ? 'Hide chat' : 'Chat', 'chat', function () {
      o.chat();
    });
    if (v.unread && !v.chat) {
      var n = el('span', 'wp-info-badge', v.unread > 99 ? '99+' : String(v.unread));
      n.setAttribute('aria-label', v.unread + ' unread');
      chat.appendChild(n);
    }
    box.appendChild(chat);
    box.appendChild(
      button('stickers', 'Stickers', 'emoji_emotions', function (e) {
        e.stopPropagation();
        o.stickers();
      })
    );
    return box;
  }
  // Who's in the room: their faces (room-home.js face: a picture, else an initial), then in words. It closes the
  // row of actions in every state, in the live green once someone else is here.
  function here() {
    var ppl = R.present || [],
      p = el('p', 'wp-info-here');
    if (ppl.length) {
      var f = el('span', 'wp-info-faces');
      f.setAttribute('aria-hidden', 'true');
      R.who.slice(0, 4).forEach(function (p) {
        f.appendChild(R.face(p, 'wp-info-face'));
      });
      if (ppl.length > 4) f.appendChild(el('span', 'wp-info-more', '+' + (ppl.length - 4)));
      p.appendChild(f);
    }
    var others = ppl.filter(function (n) {
      return n !== R.myName;
    }).length;
    if (others) p.classList.add('wp-info-here--live');
    p.appendChild(el('span', 'wp-info-here-t', hereLine(ppl, R.myName)));
    return p;
  }

  function lobby(body) {
    var shows = R.roomShows(),
      back = homeBack();
    if (!shows.length) {
      setArt(null);
      add(body, el('h2', 'wp-info-title', R.roomMeta.name || (back ? 'This room' : 'Nothing on yet')));
      add(
        body,
        el(
          'p',
          'wp-info-over',
          (R.roomMeta.name && !back ? 'Nothing on yet. ' : '') +
            "Search for something to watch together, or choose the room's shows so everyone's next episodes download ahead of time."
        )
      );
      var row = el('div', 'wp-info-act');
      if (back) row.appendChild(button('back', back.label, 'undo', back.fn, true));
      row.appendChild(
        button(
          'find',
          'Find something to play',
          'search',
          function () {
            $('wp-search').focus();
          },
          !back
        )
      );
      row.appendChild(
        button('shows', 'Choose shows', null, function () {
          R.openSettings('shows');
        })
      );
      row.appendChild(here());
      body.appendChild(row);
      add(body, together());
      return;
    }
    if (feat >= shows.length) feat = 0;
    feature(body, shows, feat, back);
  }
  // the lobby while an item is on (home): back to its picture
  function homeBack() {
    var tl = R.TL;
    if (!home || !tl || !tl.item) return null;
    getItem(tl.item);
    return { label: 'Back to ' + onName(), fn: leaveHome };
  }
  function onName() {
    var it = R.TL && got[R.TL.item];
    return it ? it.SeriesName || it.Name : "what's on";
  }
  // One of the room's shows featured: its art and logo, the next episode (where it was left), Play for
  // the room, and the strip of the others. In the lobby (back null), or with an item on, back = {label,
  // fn}: looked at from a paused item's title card (to switch shows from the main screen), or the lobby gone to while it plays (home). Then Play switches the room
  // to it, and back returns to what's on; the show that's on has only back.
  function feature(body, shows, i, back) {
    var x = shows[i],
      s = got[x.series || x.movie],
      ep = x.next ? got[x.next] : null;
    var onNow = back ? onNowAt(shows) : -1,
      isOn = back && i === onNow;
    if (isOn && !x.movie && got[R.TL.item]) ep = got[R.TL.item]; // (the show that's on: the episode on, not up next)
    askShows(shows);
    if (s) setArt(imageUrl(R.JF, infoArt(s).backdrop, ART_W));
    if (!s || (x.next && !ep)) return; // (the art first; the words once both are in)
    add(body, titleBlock(s, s.Name));
    if (x.movie) add(body, metaBlock(s));
    else {
      if (ep) add(body, episodeBlock(ep, !isOn));
      add(body, metaBlock(ep || s));
    }
    var over = (ep && ep.Overview) || s.Overview;
    if (over) add(body, el('p', 'wp-info-over', over));
    var act = el('div', 'wp-info-act'),
      id = x.movie || x.next;
    if (!isOn && !id) add(body, el('p', 'wp-info-state wp-info-done', 'The room has watched every episode.'));
    if (isOn) act.appendChild(button('back', back.label, 'undo', back.fn, true));
    else {
      if (id)
        act.appendChild(
          button(
            'play',
            back ? 'Switch the room to this' : 'Play for the room',
            back ? 'swap_horiz' : 'play_arrow',
            function () {
              var b = this;
              b.disabled = true; // (once: the room's answer redraws the view; a failure says so)
              setTimeout(function () {
                b.disabled = false;
              }, 4000);
              home = false; // (what it switches to comes up, its title card first)
              R.startItem(id, !x.movie || !!back); // (switching back to a movie left part way: where it was)
            },
            true
          )
        );
      else
        act.appendChild(
          button(
            'shows',
            'Choose an episode',
            'playlist_play',
            function () {
              R.openSettings('shows');
            },
            !back
          )
        );
      if (back) act.appendChild(button('back', back.label, 'undo', back.fn));
    }
    act.appendChild(here());
    body.appendChild(act);
    add(body, together());
    if (shows.length > 1 || back)
      body.appendChild(back ? strip(shows, i, onNow, !home) : strip(shows, feat, -1, false));
  }
  // the room's shows and their next episodes, asked for; a next's place (UserData) again once the
  // room has had something else on since it was asked
  function askShows(shows) {
    var on = (R.TL && R.TL.item) || '';
    if (nextsFor !== on) {
      if (nextsFor !== undefined)
        shows.forEach(function (y) {
          if (y.next && got[y.next]) {
            delete got[y.next];
            delete asked[y.next];
          }
        });
      nextsFor = on;
    }
    shows.forEach(function (y) {
      getItem(y.series || y.movie);
      getItem(y.next);
    });
  }
  // which of the room's shows the item on now is of (-1: none)
  function onNowAt(shows) {
    var tl = R.TL,
      it = tl && got[tl.item];
    for (var k = 0; k < shows.length; k++) {
      var y = shows[k];
      if (tl && (y.movie === tl.item || y.next === tl.item || (it && y.series && it.SeriesId === y.series))) return k;
    }
    return -1;
  }
  // The other shows, in a row that scrolls sideways. In a call it has half the stage and shows two or
  // three, so: ‹ › at its ends while there's
  // more that way, the wheel scrolls it, and a rebuild (every chat or call change) keeps where it was
  // scrolled to, with the featured show in sight (stripKeep).
  // sel: the tile shown pressed. On a title card (inCard), a tile picks the show to look at, and onNow
  // (the tile of what's on, -1: none) says so and picks the card back.
  function strip(shows, sel, onNow, inCard) {
    var wrap = el('div', 'wp-info-strip'),
      box = el('div', 'wp-info-reel');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', "The room's shows");
    var prev = stripArrow('prev', 'chevron_left', 'Earlier shows', -1, box),
      next = stripArrow('next', 'chevron_right', 'More shows', 1, box);
    wrap.appendChild(box);
    wrap.appendChild(prev);
    wrap.appendChild(next);
    box.addEventListener('scroll', function () {
      stripX = box.scrollLeft;
      stripArrows(wrap);
    });
    box.addEventListener(
      'wheel',
      function (e) {
        var d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : 0;
        if (!d || box.scrollWidth <= box.clientWidth + 1) return;
        var max = box.scrollWidth - box.clientWidth;
        if ((d < 0 && box.scrollLeft <= 0) || (d > 0 && box.scrollLeft >= max - 1)) return; // at the end: the page scrolls on
        e.preventDefault();
        box.scrollLeft = Math.max(0, Math.min(max, box.scrollLeft + d * (e.deltaMode === 1 ? 40 : 1)));
      },
      { passive: false }
    );
    shows.forEach(function (y, i) {
      var s = got[y.series || y.movie],
        nx = y.next ? got[y.next] : null,
        b = el('button', 'wp-info-tile');
      b.type = 'button';
      b.setAttribute('data-k', 'tile-' + i);
      b.setAttribute('aria-pressed', i === sel ? 'true' : 'false');
      var pic = el('span', 'wp-info-pic'),
        u = s ? imageUrl(R.JF, infoArt(s).thumb, 480) : null;
      if (u) pic.style.backgroundImage = 'url("' + u + '")';
      b.appendChild(pic);
      b.appendChild(el('span', 'wp-info-tname', s ? s.Name : '…'));
      var tn =
        (i === onNow ? 'On now · ' : '') +
        (y.movie
          ? 'Movie' + (s && s.ProductionYear ? ' · ' + s.ProductionYear : '')
          : y.next
            ? nx
              ? epLabel(nx) + (i === onNow ? '' : R.epWhere(nx, R.TL, sNow()))
              : '…'
            : 'All watched');
      b.appendChild(el('span', 'wp-info-tnext', tn));
      b.title = (s ? s.Name + ' — ' : '') + tn; // (the tile cuts a long one short)
      b.addEventListener('click', function () {
        if (!inCard) feat = i;
        else pick = i === onNow ? -1 : i;
        render();
      });
      box.appendChild(b);
    });
    return wrap;
  }
  function stripArrow(key, icon, label, dir, box) {
    var b = el('button', 'wp-info-arrow wp-info-' + key);
    b.type = 'button';
    b.setAttribute('data-k', 'strip-' + key);
    b.title = label;
    b.setAttribute('aria-label', label);
    var i = el('span', 'material-icons', icon);
    i.setAttribute('aria-hidden', 'true');
    b.appendChild(i);
    b.addEventListener('click', function () {
      var by = dir * Math.max(120, box.clientWidth * 0.8);
      if (box.scrollBy) box.scrollBy({ left: by, behavior: 'smooth' });
      else box.scrollLeft += by;
    });
    return b;
  }
  // ‹ › only while there's more that way
  function stripArrows(wrap) {
    var box = wrap.querySelector('.wp-info-reel'),
      max = box.scrollWidth - box.clientWidth;
    wrap.querySelector('.wp-info-prev').hidden = !(max > 1 && box.scrollLeft > 1);
    wrap.querySelector('.wp-info-next').hidden = !(max > 1 && box.scrollLeft < max - 1);
  }
  // a rebuilt strip: back where it was scrolled to, the featured show in sight
  function stripKeep(body) {
    var wrap = body.querySelector('.wp-info-strip');
    if (!wrap) return;
    var box = wrap.querySelector('.wp-info-reel'),
      on = box.querySelector('[aria-pressed="true"]');
    box.scrollLeft = stripX;
    if (on) {
      var r = box.getBoundingClientRect(),
        t = on.getBoundingClientRect();
      if (t.left < r.left) box.scrollLeft -= r.left - t.left;
      else if (t.right > r.right) box.scrollLeft += t.right - r.right;
    }
    stripX = box.scrollLeft;
    stripArrows(wrap);
  }

  function quickCard() {
    return mode === 'card' && !!card && card.quick && !!R.TL && R.TL.phase !== 'paused';
  }
  function titleCard(body) {
    var tl = R.TL,
      it = got[tl.item],
      shows = tl.phase === 'paused' ? R.roomShows() : [];
    getItem(tl.item);
    if (pick >= shows.length || pick === onNowAt(shows)) pick = -1;
    if (pick >= 0) {
      feature(body, shows, pick, {
        label: 'Back to ' + onName(),
        fn: function () {
          pick = -1;
          render();
        }
      });
      return;
    }
    if (!it) return;
    setArt(imageUrl(R.JF, infoArt(it).backdrop, ART_W));
    add(body, titleBlock(it, it.SeriesName || it.Name));
    if (it.Type === 'Episode') add(body, episodeBlock(it, false));
    if (quickCard()) {
      add(body, el('p', 'wp-info-state wp-info-soon', cardState(tl)));
      return;
    }
    add(body, metaBlock(it));
    if (it.Overview) add(body, el('p', 'wp-info-over', it.Overview));
    var act = el('div', 'wp-info-act');
    if (tl.phase === 'paused') {
      // finished with something queued (someone cancelled up next and the room stopped: the stage's
      // panel is hidden under this card): the next one first, as ▶ and Space do
      if (tl.why === 'ended' && tl.queue && tl.queue.length) {
        act.appendChild(
          button(
            'next',
            'Play next',
            'skip_next',
            function () {
              R.playNext();
            },
            true
          )
        );
        act.appendChild(
          button(
            'again',
            'Play again',
            'replay',
            function () {
              R.playAgain();
            },
            false
          )
        );
      } else {
        var label = tl.why === 'ended' ? 'Play again' : tl.pos < 1 ? 'Play for the room' : 'Resume for the room';
        act.appendChild(
          button(
            'play',
            label,
            'play_arrow',
            function () {
              R.togglePlay('button');
            },
            true
          )
        );
      }
    }
    act.appendChild(el('span', 'wp-info-state', cardState(tl)));
    act.appendChild(here());
    body.appendChild(act);
    add(body, together());
    // paused: the room's shows, to look at one and switch the room to it
    if (shows.length) {
      askShows(shows);
      var on = onNowAt(shows);
      if (shows.length > 1 || on < 0) body.appendChild(strip(shows, on, on, true));
    }
  }
  // what the room is doing, said on the card (the stage's status line is hidden while it's up)
  function cardState(tl) {
    if (tl.phase === 'paused' && tl.pos < 1 && tl.why !== 'ended') return "Press play when everyone's here.";
    return R.statusText() || 'Starting…';
  }

  // -- drawing it: the body again only when what it says changed (a rebuilt button loses focus) --
  function render() {
    var m = whichMode();
    setMode(m);
    setMini(m === 'lobby' && home);
    slotHeld();
    if (!m) return;
    var tl = R.TL || {},
      body = $('wp-info-body'),
      quick = quickCard();
    // (a short card isn't drawn again for what it doesn't show: its words would come in anew each time)
    var s = quick
      ? [m, 'quick', tl.item, !!got[tl.item]].join('|')
      : [
          m,
          feat,
          pick,
          home,
          JSON.stringify(R.roomShows()),
          tl.item,
          tl.phase,
          tl.why,
          tl.pos,
          tl.by,
          gotN,
          JSON.stringify(R.who), // (names and pictures)
          R.roomMeta.name || '',
          JSON.stringify(overlayView())
        ].join('|');
    if (s === sig) {
      cardWords();
      return;
    }
    sig = s;
    var focusKey = body.contains(document.activeElement) && document.activeElement.getAttribute('data-k');
    body.innerHTML = '';
    if (m === 'lobby') lobby(body);
    else titleCard(body);
    body.className = 'wp-info-' + m + (quick ? ' wp-info-quick' : '');
    stripKeep(body);
    if (focusKey) {
      var f = body.querySelector('[data-k="' + focusKey + '"]');
      if (f) f.focus();
    }
  }
  // who a start waits for and for how long, as that changes: the card's one moving line
  function cardWords() {
    var st = mode === 'card' && pick < 0 && R.TL && $('wp-info-body').querySelector('.wp-info-state'),
      t = st ? cardState(R.TL) : '';
    if (st && st.textContent !== t) st.textContent = t;
  }
  // -- the room's home while an item is on: the lobby, with the picture in a small window (room.css
  // body.wp-mini; #wp-mini over it, a click back to it). ← Room in the header comes here, then ← Home page --
  function setMini(on) {
    var a = $('wp-homelink'),
      toRoom = !on && !!(R.TL && R.TL.item); // ← Room (this room's home), else ← Home page
    var t = toRoom
      ? "This room's home: its shows, with what's on playing in a small window"
      : 'The homepage: all rooms';
    if (a.title !== t) {
      a.title = t;
      $('wp-homelink-t').textContent = toRoom ? 'Room' : 'Home page';
    }
    if (document.body.classList.contains('wp-mini') === on) return;
    document.body.classList.toggle('wp-mini', on);
    $('wp-mini').hidden = !on;
  }
  function goHome() {
    var tl = R.TL;
    if (home || !R.joined || !tl || !tl.item) return false;
    home = true;
    pick = -1;
    var on = onNowAt(R.roomShows());
    if (on >= 0) feat = on; // (what's on, featured: the strip beside it to switch)
    render();
    return true;
  }
  function leaveHome() {
    if (!home) return false;
    home = false;
    render();
    return true;
  }
  // the item's picture is playing here: its title card goes
  function played() {
    if (card && R.P && card.item === R.P.item && card.on) {
      card.on = false;
      render();
    }
  }

  window.addEventListener('wp-overlay', render); // the overlay's chat / call state changed
  // the call taking (or giving back) the half, or a resized window: the strip's ‹ › again
  function arrowsAgain() {
    var w = $('wp-info-body').querySelector('.wp-info-strip');
    if (w) stripKeep($('wp-info-body'));
  }
  window.addEventListener('resize', arrowsAgain);
  window.addEventListener('wp-callslot', function () {
    setTimeout(arrowsAgain, 0);
  });
  R.renderInfo = render;
  R.infoPlayed = played;
  R.infoState = cardWords;
  R.askItem = getItem;
  R.itemInfo = function (id) {
    return got[id] || null;
  }; // (asked for when frames come, read every tick)
  R.infoShown = function () {
    return !!mode;
  };
  R.goHome = goHome;
  R.leaveHome = leaveHome;
  R.infoSlot = function () {
    return slotOn() ? $('wp-infocall') : null;
  };
  R.ready('info');
})();
