/* Watch party overlay: stickers over the movie (drag an emote onto the picture), message pop-ups and the sticker tray.
 * A part of chat-overlay.js (its header says what the overlay is), which loads it beside itself
 * before it starts; they share window.__wpOverlayApp (O). ES5 only. */
(function () {
  'use strict';
  const O = window.__wpOverlayApp;
  const FLOAT_MARGIN = O.FLOAT_MARGIN,
    SEARCH_DEBOUNCE_MS = O.SEARCH_DEBOUNCE_MS,
    STICKER_BASE = O.STICKER_BASE,
    STICKER_BUDGET = O.STICKER_BUDGET,
    STICKER_S_STEP = O.STICKER_S_STEP,
    allGrid = O.allGrid,
    appendTokens = O.appendTokens,
    colorForUser = O.colorForUser,
    contain = O.contain,
    contentRect = O.contentRect,
    debounced = O.debounced,
    displayName = O.displayName,
    facePic = O.facePic,
    emoticonList = O.emoticonList,
    filterAll = O.filterAll,
    gifSets = O.gifSets,
    gifAsk = O.gifAsk,
    gifGone = O.gifGone,
    gifKey = O.gifKey,
    attachedTokens = O.attachedTokens,
    plainEmote = O.plainEmote,
    mentionsMe = O.mentionsMe,
    mkEmoteHead = O.mkEmoteHead,
    mkEmoteImg = O.mkEmoteImg,
    movieVideo = O.movieVideo,
    myNames = O.myNames,
    noteRecent = O.noteRecent,
    pickedName = O.pickedName,
    prefGet = O.prefGet,
    renderDockLook = O.renderDockLook,
    host = O.host,
    snapScale = O.snapScale,
    state = O.state,
    stickerBox = O.stickerBox,
    stickerCost = O.stickerCost,
    stickerFrac = O.stickerFrac,
    toastDurationMs = O.toastDurationMs,
    toastShouldShow = O.toastShouldShow,
    tokenizeEmotes = O.tokenizeEmotes,
    validColor = O.validColor;

  // ---- over the movie: stickers (drag an emote onto the picture) + message pop-ups ----
  // One layer fitted to the PICTURE (contentRect of the movie <video>), under all our boxes.
  // The server owns the sticker board (watchparty_server.py plan_sticker): budget, eviction,
  // cooldown; this side only draws it and previews a drop.
  function fxPref(k) {
    return prefGet(k, '1') !== '0';
  }
  function ensureFx() {
    if (state.fx) return state.fx;
    const f = document.createElement('div');
    f.className = 'wp-fx wp-dark';
    f.setAttribute('aria-hidden', 'true');
    f.innerHTML = '<div class="wp-stickers"></div><div class="wp-toasts"></div>';
    document.body.appendChild(f);
    state.fx = f;
    return f;
  }
  function pictureRect() {
    const v = movieVideo();
    if (!v) return hostPicture();
    const r = v.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    return contentRect(r, v.videoWidth, v.videoHeight);
  }
  // No movie: the page's own picture, if it has one (the party room's info view: __wpHost.picture()),
  // so stickers land on the lobby too.
  function hostPicture() {
    const el = host().picture(),
      r = el && el.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  }
  function fxBusy() {
    return (
      Object.keys(state.stickers || {}).some(function (id) {
        return !!state.stickers[id].el;
      }) || !!(state.fx && state.fx.querySelector('.wp-toast'))
    );
  }
  // Re-fit the layer and everything on it; runs on resize/fullscreen, on every add, and every
  // 500 ms while anything is showing (the player moves/resizes the video on its own).
  function placeFx() {
    const f = state.fx;
    if (!f) return;
    const r = pictureRect();
    if (!r) {
      f.style.display = 'none';
      return;
    }
    f.style.display = '';
    f.style.left = r.left + 'px';
    f.style.top = r.top + 'px';
    f.style.width = r.width + 'px';
    f.style.height = r.height + 'px';
    const local = { left: 0, top: 0, width: r.width, height: r.height };
    Object.keys(state.stickers || {}).forEach(function (id) {
      const st = state.stickers[id];
      if (!st.el) return;
      const b = stickerBox(local, st.x, st.y, st.s);
      st.el.style.left = b.left + 'px';
      st.el.style.top = b.top + 'px';
      st.el.style.width = st.el.style.height = b.size + 'px';
      st.el.style.fontSize = b.size * 0.8 + 'px';
    });
    placeToasts(r);
  }
  function fxLoop() {
    if (state.stk.fxTimer) return;
    state.stk.fxTimer = setInterval(function () {
      if (!fxBusy()) {
        clearInterval(state.stk.fxTimer);
        state.stk.fxTimer = null;
        return;
      }
      placeFx();
    }, 500);
  }
  // What a sticker is -> the element that draws it. {e}: an emote's name (7TV, or one of the room's GIFs) or a
  // glyph. {e, gif}: a GIF of its own (chat-overlay.js gifTokens), one of its sender's or one from KLIPY.
  function stickerFace(st) {
    const m = st.gif
      ? attachedTokens(st.gif)[0]
      : Object.prototype.hasOwnProperty.call(state.emoteMap, st.e) && state.emoteMap[st.e];
    const name = st.gif ? st.gif.name : st.e;
    if (m && m.url) {
      const img = mkEmoteImg({ name: name, url: m.url, srcset: m.srcset });
      img.className = 'wp-stk-img';
      img.alt = '';
      if (st.gif)
        img.onerror = function () {
          gifGone(gifKey(st.gif));
        };
      return img;
    }
    const sp = document.createElement('span');
    sp.className = 'wp-stk-glyph' + (st.gif ? ' wp-stk-name' : '');
    sp.textContent = name; // textContent — XSS-safe
    return sp;
  }
  // The board replays with `joined`, usually before /emotes.json lands, so an emote sticker was
  // drawn as its name; and a GIF can be added or removed under one. Each face is swapped when it is no
  // longer what its sticker draws (redrawEmotes calls this).
  function refreshStickerFaces() {
    Object.keys(state.stickers).forEach(function (id) {
      const st = state.stickers[id],
        old = st.el && st.el.firstChild;
      if (!old) return;
      const face = stickerFace(st);
      if (face.className !== old.className || face.src !== old.src) st.el.replaceChild(face, old);
    });
  }
  function addSticker(m) {
    if (!m || !m.id) return;
    (m.evicted || []).forEach(function (id) {
      removeSticker(id, true);
    });
    const mine = !!(state.user && m.user === state.user);
    if (state.stickers[m.id]) removeSticker(m.id, true);
    const ttl0 = Math.max(0, Number(m.ttl_ms) || 0);
    if (!mine && !fxPref('wp_fx_stickers')) {
      // not drawn, but still on the board: the drop preview's budget must count it
      const hid = { cost: stickerCost(snapScale(m.s)), user: m.user, el: null, timers: [] };
      hid.timers.push(
        setTimeout(function () {
          removeSticker(m.id, false);
        }, ttl0)
      );
      state.stickers[m.id] = hid;
      return;
    }
    const f = ensureFx(),
      el = document.createElement('div');
    el.className = 'wp-stk' + (mine ? ' wp-stk--mine' : '');
    el.appendChild(stickerFace(m));
    const who = document.createElement('span');
    who.className = 'wp-stk-who';
    who.textContent = displayName(m.nick, m.user);
    who.style.color = validColor(m.color) || colorForUser(m.user);
    el.appendChild(who);
    if (mine) {
      el.title = 'Click to remove';
      el.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify({ type: 'unsticker', id: m.id }));
      });
    }
    const ttl = Math.max(0, Number(m.ttl_ms) || 0),
      FADE = 4000;
    const st = {
      x: Number(m.x) || 0,
      y: Number(m.y) || 0,
      s: snapScale(m.s),
      el: el,
      user: m.user,
      e: m.e,
      gif: m.gif,
      cost: stickerCost(snapScale(m.s)),
      timers: []
    };
    state.stickers[m.id] = st;
    f.querySelector('.wp-stickers').appendChild(el);
    st.timers.push(
      setTimeout(
        function () {
          el.style.transitionDuration = Math.min(FADE, ttl) + 'ms';
          el.classList.add('wp-stk--fade');
        },
        Math.max(0, ttl - FADE)
      )
    );
    st.timers.push(
      setTimeout(function () {
        removeSticker(m.id, false);
      }, ttl)
    );
    if (mine && !m.replayed) noteOwnDrop();
    placeFx();
    fxLoop();
  }
  function removeSticker(id, quick) {
    const st = state.stickers && state.stickers[id];
    if (!st) return;
    delete state.stickers[id];
    st.timers.forEach(clearTimeout);
    if (!st.el) return;
    if (!quick) {
      if (st.el.parentNode) st.el.parentNode.removeChild(st.el);
      return;
    }
    st.el.style.transitionDuration = '300ms';
    st.el.classList.add('wp-stk--fade');
    setTimeout(function () {
      if (st.el.parentNode) st.el.parentNode.removeChild(st.el);
    }, 320);
  }
  function clearStickers() {
    Object.keys(state.stickers || {}).forEach(function (id) {
      removeSticker(id, false);
    });
    state.stickers = {};
  }
  function stickersUsed() {
    let u = 0;
    Object.keys(state.stickers || {}).forEach(function (id) {
      u += state.stickers[id].cost;
    });
    return u;
  }

  // Message pop-ups: bottom-LEFT of the picture (the room's subtitles are bottom-centre), only while the
  // chat isn't on screen: there the message is already (12-15). What happens in the party (chat-overlay.js
  // notice) is never in the chat, so it pops up either way.
  function maybeToast(m, replay) {
    if (O.chatVisible() || !fxPref('wp_fx_toasts') || !toastShouldShow(m, state.user, replay) || !pictureRect()) return;
    const f = ensureFx(),
      box = f.querySelector('.wp-toasts');
    const t = document.createElement('div');
    const names = myNames();
    const mention = !!(
      (m.replyTo && state.user && m.replyTo.user === state.user) ||
      (!m.gif && mentionsMe(m.text, names))
    );
    t.className = 'wp-toast' + (mention ? ' wp-toast--mention' : '');
    if (m.replyTo) {
      const q = document.createElement('div');
      q.className = 'wp-toast-re';
      q.setAttribute('data-wp-icon', 'reply');
      q.textContent = displayName(m.replyTo.nick, m.replyTo.user);
      t.appendChild(q);
    }
    const body = document.createElement('div');
    body.className = 'wp-toast-body';
    const who = document.createElement('span');
    who.className = 'wp-toast-who';
    who.textContent = displayName(m.nick, m.user);
    who.style.color = validColor(m.color) || colorForUser(m.user);
    body.appendChild(who);
    facePic(who, m.user);
    body.appendChild(document.createTextNode(': '));
    // (an attached GIF: its name, only a word)
    appendTokens(body, m.gif ? [{ type: 'text', value: m.text }] : tokenizeEmotes(m.text, state.emoteMap), names);
    t.appendChild(body);
    box.appendChild(t);
    const all = box.querySelectorAll('.wp-toast:not(.wp-toast--out)');
    for (let i = 0; i < all.length - 3; i++) dropToast(all[i]);
    setTimeout(function () {
      dropToast(t);
    }, toastDurationMs(m.text));
    placeFx();
    fxLoop();
  }
  function dropToast(t) {
    if (!t || t.classList.contains('wp-toast--out')) return;
    t.classList.add('wp-toast--out');
    setTimeout(function () {
      if (t.parentNode) t.parentNode.removeChild(t);
    }, 320);
  }
  function dropToasts() {
    if (state.fx) [].forEach.call(state.fx.querySelectorAll('.wp-toast'), dropToast);
  }
  function placeToasts(pic) {
    const box = state.fx && state.fx.querySelector('.wp-toasts');
    if (!box || !box.firstChild) return;
    box.style.bottom = Math.min(16, pic.height * 0.7) + 'px';
  }

  // ---- the sticker tray (😀 in the dock) and drag-and-drop ----
  function ensureTray() {
    if (state.tray) return state.tray;
    const t = document.createElement('div');
    t.className = 'wp-stktray wp-dark';
    t.style.display = 'none';
    t.innerHTML =
      '<div class="wp-emote-bar"><input type="search" class="wp-emote-search" data-wp="stksearch" placeholder="Search GIFs and emotes" aria-label="Search GIFs and emotes"></div>' +
      '<div class="wp-stk-hint">Drag onto the movie · scroll or +/− to resize</div>' +
      '<div class="wp-emote-scroll" data-wp="stkscroll"></div>';
    contain(t, '.wp-emote-scroll');
    state.stk.gifView = O.gifSearchInto(t, trayButtons);
    t.querySelector('[data-wp="stksearch"]').addEventListener(
      'input',
      debounced(function (e) {
        renderTray(e.target.value);
      }, SEARCH_DEBOUNCE_MS)
    );
    t.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') toggleTray(false);
    });
    document.body.appendChild(t);
    state.tray = t;
    if (!state.stk.trayOutside) {
      state.stk.trayOutside = true;
      document.addEventListener('mousedown', function (e) {
        const tr = state.tray,
          b = state.dock && state.dock.querySelector('[data-wp="stickbtn"]');
        if (
          tr &&
          tr.style.display !== 'none' &&
          !state.stkDrag &&
          !tr.contains(e.target) &&
          !(b && b.contains(e.target))
        )
          toggleTray(false);
      });
    }
    return t;
  }
  function toggleTray(force) {
    const t = ensureTray(),
      open = typeof force === 'boolean' ? force : t.style.display === 'none';
    t.style.display = open ? '' : 'none';
    const b = state.dock && state.dock.querySelector('[data-wp="stickbtn"]');
    if (b) {
      b.setAttribute('aria-expanded', open ? 'true' : 'false');
      b.classList.toggle('wp-cb--on', open);
    }
    if (open) {
      O.toggleCallMenu(false);
      const q = t.querySelector('[data-wp="stksearch"]');
      q.value = '';
      renderTray('');
      placeTray();
      if (!state.stk.gifView.focus()) q.focus();
    }
    renderDockLook();
  }
  function placeTray() {
    const s = state.tray,
      d = state.dock;
    if (!s || !d || s.style.display === 'none') return;
    const r = d.getBoundingClientRect(),
      M = FLOAT_MARGIN,
      G = 8,
      vw = window.innerWidth,
      vh = window.innerHeight;
    const w = s.offsetWidth,
      h = s.offsetHeight;
    let left, top;
    const above = r.top - G - M >= h,
      below = vh - r.bottom - G - M >= h;
    if (above || below) {
      left = Math.min(vw - w - M, Math.max(M, r.right - w));
      top = above && (r.top > vh / 2 || !below) ? r.top - h - G : r.bottom + G;
    } else {
      left = r.left + r.width / 2 > vw / 2 ? r.left - w - G : r.right + G;
      left = Math.min(vw - w - M, Math.max(M, left));
      top = Math.min(vh - h - M, Math.max(M, r.bottom - h));
    }
    s.style.left = left + 'px';
    s.style.top = top + 'px';
  }
  // Tray items: {name: what goes on the wire, url/srcset for 7TV, char for a glyph, title}.
  function trayItems(q) {
    const out = [],
      seen = Object.create(null), // (by name, which a viewer chose)
      add = function (sec, it) {
        if (seen[it.name]) return;
        seen[it.name] = 1;
        sec.items.push(it);
      };
    if (!q) {
      const rec = { head: 'Recent', items: [] };
      state.recentEmotes.forEach(function (n) {
        const e = plainEmote(n);
        if (e) add(rec, { name: n, url: e.url, srcset: e.srcset, title: n });
        else if (state.reactionSet.indexOf(n) !== -1) add(rec, { name: n, char: n, title: n });
      });
      if (rec.items.length) out.push(rec);
      const rs = { head: 'Reactions', items: [] };
      state.reactionSet.forEach(function (c) {
        add(rs, { name: c, char: c, title: c });
      });
      if (rs.items.length) out.push(rs);
    }
    const ic = { head: 'Emoticons', items: [] };
    emoticonList(q || '', 0).forEach(function (e) {
      add(ic, { name: e.char, char: e.char, title: e.name + ' · ' + e.label });
    });
    if (ic.items.length) out.push(ic);
    // "All emotes": the cached grid (allGrid), filtered in place
    out.push({ head: q ? '' : 'All emotes', all: true, items: [] });
    return out;
  }
  // the sticker a cell of the tray makes
  function cellSticker(hit) {
    const g = hit.el._wpGif;
    return g && g.kind ? { gif: g } : { e: hit.name };
  }
  function trayButtons(grid) {
    grid.addEventListener('pointerdown', function (ev) {
      const hit = pickedName(ev, grid);
      if (hit) startStickDrag(ev, cellSticker(hit), hit.el);
    });
    grid.addEventListener('keydown', function (ev) {
      const hit = pickedName(ev, grid);
      if (hit && (ev.key === 'Enter' || ev.key === ' ')) {
        ev.preventDefault();
        dropSticker(cellSticker(hit), 0.5, 0.5, 1, null);
      }
    });
    const imgs = grid.querySelectorAll('img');
    for (let i = 0; i < imgs.length; i++) imgs[i].draggable = false;
  }
  // The room's GIFs and the viewer's own, above the rest
  function trayGifs() {
    const sets = gifSets('tray', ensureTray().querySelector('[data-wp="stksearch"]').value, trayButtons);
    dropLostDrag();
    return sets;
  }
  // One taken away in the middle of its drag: its button is gone, and would never hear the pointer let go
  function dropLostDrag() {
    if (state.stkDrag && !document.body.contains(state.stkDrag.btn)) state.stkDrag.cancel();
  }
  function renderTray(q) {
    const sc = state.tray && state.tray.querySelector('[data-wp="stkscroll"]');
    if (!sc) return;
    sc.innerHTML = '';
    let secs = trayItems(String(q || ''));
    const cache = allGrid('tray', trayButtons);
    if (!filterAll(cache, q))
      secs = secs.filter(function (sec) {
        return !sec.all;
      });
    const gifs = trayGifs();
    sc.appendChild(gifs.el);
    if (!secs.length && !gifs.n) {
      const e = document.createElement('div');
      e.className = 'wp-emote-empty';
      e.textContent = q ? 'No emotes match “' + q + '”' : 'No emotes loaded';
      sc.appendChild(e);
      return;
    }
    secs.forEach(function (sec) {
      if (sec.head || gifs.n) sc.appendChild(mkEmoteHead(sec.head || 'All emotes'));
      if (sec.all) {
        sc.appendChild(cache.grid);
        return;
      }
      const grid = document.createElement('div');
      grid.className = 'wp-emote-grid';
      sec.items.forEach(function (it) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'wp-emote-pick';
        b.title = it.title;
        if (it.url) {
          const img = document.createElement('img');
          img.className = 'wp-emote';
          img.src = it.url;
          img.alt = it.name;
          img.loading = 'lazy';
          if (it.srcset) img.srcset = it.srcset;
          img.draggable = false;
          b.appendChild(img);
        } else {
          const sp = document.createElement('span');
          sp.className = 'wp-emoji';
          sp.textContent = it.char;
          b.appendChild(sp);
        }
        b.addEventListener('pointerdown', function (ev) {
          startStickDrag(ev, { e: it.name }, b);
        });
        b.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            dropSticker({ e: it.name }, 0.5, 0.5, 1, null);
          }
        });
        grid.appendChild(b);
      });
      sc.appendChild(grid);
    });
  }
  // Cooldown as the server will judge it: 3 drops in 10 s, then 10 s off (a refusal from the
  // server sets the real end; this just greys the preview early).
  function noteOwnDrop() {
    const now = Date.now();
    state.stk.stkDrops = (state.stk.stkDrops || []).filter(function (t) {
      return now - t < 10000;
    });
    state.stk.stkDrops.push(now);
  }
  function coolLeftMs() {
    const now = Date.now();
    let until = state.stk.stkCoolUntil || 0;
    const d = (state.stk.stkDrops || []).filter(function (t) {
      return now - t < 10000;
    });
    if (d.length >= 3) until = Math.max(until, d[0] + 10000);
    return Math.max(0, until - now);
  }
  function renderCoolBtn() {
    const b = state.dock && state.dock.querySelector('[data-wp="stickbtn"]');
    if (!b) return;
    const left = Math.ceil((state.stk.stkCoolUntil || 0) - Date.now());
    b.classList.toggle('wp-stk-cool', left > 0);
    b.setAttribute('data-cool', left > 0 ? String(Math.ceil(left / 1000)) : '');
    if (left > 0) setTimeout(renderCoolBtn, Math.min(1000, left));
  }
  function startStickDrag(e, what, btn) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();
    const x0 = e.clientX,
      y0 = e.clientY;
    let ghost = null,
      scale = 1;
    const drag = (state.stkDrag = { scale: 1, btn: btn, cancel: cancel });
    function size() {
      const r = pictureRect();
      return Math.max(24, (r ? r.height : 640) * STICKER_BASE * scale);
    }
    function paint(cx, cy) {
      const sz = size(),
        cost = stickerCost(scale),
        used = stickersUsed();
      ghost.style.width = ghost.style.height = sz + 'px';
      ghost.style.fontSize = sz * 0.8 + 'px';
      ghost.style.left = cx - sz / 2 + 'px';
      ghost.style.top = cy - sz / 2 + 'px';
      const cool = coolLeftMs(),
        over = used + cost > STICKER_BUDGET + 1e-9;
      ghost.classList.toggle('wp-stk-ghost--cool', cool > 0);
      ghost.classList.toggle('wp-stk-ghost--over', !cool && over);
      ghost.querySelector('.wp-stk-cost').textContent =
        cool > 0
          ? 'wait ' + Math.ceil(cool / 1000) + ' s'
          : scale +
            '× · ' +
            Math.round(Math.min(used + cost, 99) * 100) / 100 +
            '/' +
            STICKER_BUDGET +
            (over ? ' · bumps oldest' : '');
      drag.cx = cx;
      drag.cy = cy;
    }
    function move(ev) {
      if (!ghost) {
        if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 4) return;
        ghost = document.createElement('div');
        ghost.className = 'wp-stk-ghost wp-dark';
        ghost.appendChild(stickerFace(what));
        const c = document.createElement('span');
        c.className = 'wp-stk-cost';
        ghost.appendChild(c);
        document.body.appendChild(ghost);
      }
      paint(ev.clientX, ev.clientY);
    }
    function wheel(ev) {
      if (!ghost) return;
      ev.preventDefault();
      ev.stopPropagation();
      scale = snapScale(scale + (ev.deltaY < 0 ? STICKER_S_STEP : -STICKER_S_STEP));
      drag.scale = scale;
      paint(drag.cx, drag.cy);
    }
    function key(ev) {
      if (!ghost) return;
      if (ev.key === '+' || ev.key === '=' || ev.key === '-' || ev.key === '−') {
        ev.preventDefault();
        ev.stopPropagation();
        scale = snapScale(scale + (ev.key === '-' || ev.key === '−' ? -STICKER_S_STEP : STICKER_S_STEP));
        drag.scale = scale;
        paint(drag.cx, drag.cy);
      } else if (ev.key === 'Escape') {
        ev.stopPropagation();
        end(null);
      }
    }
    function end(ev) {
      btn.removeEventListener('pointermove', move);
      btn.removeEventListener('pointerup', end);
      btn.removeEventListener('pointercancel', cancel);
      document.removeEventListener('wheel', wheel, true);
      document.removeEventListener('keydown', key, true);
      if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
      state.stkDrag = null;
      if (!ev) return;
      if (!ghost) {
        dropSticker(what, 0.5, 0.5, 1, null);
        return;
      } // a plain click: centre, 1x
      const at = stickerFrac(pictureRect(), ev.clientX, ev.clientY);
      if (at) dropSticker(what, at.x, at.y, scale, { x: ev.clientX, y: ev.clientY });
    }
    function cancel() {
      end(null);
    }
    try {
      btn.setPointerCapture(e.pointerId);
    } catch (x) {}
    btn.addEventListener('pointermove', move);
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', cancel);
    document.addEventListener('wheel', wheel, { capture: true, passive: false });
    document.addEventListener('keydown', key, true);
    e.preventDefault();
  }
  // what: as stickerFace takes it
  function dropSticker(what, x, y, s, at) {
    if (!pictureRect()) {
      stickNote('Nothing playing to stick it on', at);
      return;
    }
    if (!(state.ws && state.ws.readyState === 1)) {
      stickNote('Not connected', at);
      return;
    }
    const m = { type: 'sticker', x: x, y: y, s: snapScale(s) };
    if (what.gif) m.gif = gifAsk(what.gif);
    else {
      m.e = what.e;
      if (Object.prototype.hasOwnProperty.call(state.emoteMap, m.e)) noteRecent(m.e);
    }
    state.stk.stkLastAt = at;
    state.ws.send(JSON.stringify(m));
  }
  function stickNote(text, at) {
    const n = document.createElement('div');
    n.className = 'wp-stk-note wp-dark';
    n.textContent = text;
    document.body.appendChild(n);
    const r = pictureRect(),
      x = at ? at.x : r ? r.left + r.width / 2 : window.innerWidth / 2,
      y = at ? at.y : r ? r.top + r.height / 2 : window.innerHeight / 2;
    n.style.left = Math.max(8, Math.min(window.innerWidth - n.offsetWidth - 8, x - n.offsetWidth / 2)) + 'px';
    n.style.top = Math.max(8, y - n.offsetHeight / 2) + 'px';
    setTimeout(function () {
      if (n.parentNode) n.parentNode.removeChild(n);
    }, 2200);
  }
  function onStickerNo(m) {
    if (m.reason === 'cooldown') {
      state.stk.stkCoolUntil = Date.now() + (Number(m.retry_ms) || 0);
      renderCoolBtn();
      stickNote('Cooling down — ' + Math.ceil((Number(m.retry_ms) || 0) / 1000) + ' s', state.stk.stkLastAt);
    } else if (m.reason === 'full') stickNote('Screen full — try smaller', state.stk.stkLastAt);
    else stickNote("Can't stick that", state.stk.stkLastAt);
  }

  O.addSticker = addSticker;
  O.clearStickers = clearStickers;
  O.dropToasts = dropToasts;
  O.fxPref = fxPref;
  O.maybeToast = maybeToast;
  O.onStickerNo = onStickerNo;
  O.placeFx = placeFx;
  O.placeTray = placeTray;
  O.refreshStickerFaces = refreshStickerFaces;
  O.removeSticker = removeSticker;
  O.toggleTray = toggleTray;
  O.trayGifs = trayGifs;
  O.dropLostDrag = dropLostDrag;
  O.ready('stk');
})();
