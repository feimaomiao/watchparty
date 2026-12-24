/* Watch party overlay: the call's UI: the camera column, the stage, the video windows and tiles, the dock's call
 * controls, photos, devices, the camera watchdog and the bridge to call.js (the call itself).
 * A part of chat-overlay.js (its header says what the overlay is), which loads it beside itself
 * before it starts; they share window.__wpOverlayApp (O). ES5 only. */
(function () {
  'use strict';
  const O = window.__wpOverlayApp;
  const FLOAT_MARGIN = O.FLOAT_MARGIN,
    NO_DRAG = O.NO_DRAG,
    applyChatAlpha = O.applyChatAlpha,
    applyLayout = O.applyLayout,
    callButtonView = O.callButtonView,
    callRoster = O.callRoster,
    camPicks = O.camPicks,
    camTurn = O.camTurn,
    clearDivider = O.clearDivider,
    clearNewbar = O.clearNewbar,
    contain = O.contain,
    currentLayout = O.currentLayout,
    dict = O.dict,
    dragBox = O.dragBox,
    floatFrac = O.floatFrac,
    floatPlace = O.floatPlace,
    floatView = O.floatView,
    floatWidth = O.floatWidth,
    gridLayout = O.gridLayout,
    layoutPrefs = O.layoutPrefs,
    mkPic = O.mkPic,
    moviePlaying = O.moviePlaying,
    movieVideo = O.movieVideo,
    notice = O.notice,
    own = O.own,
    photoFileName = O.photoFileName,
    picUrl = O.picUrl,
    placeDock = O.placeDock,
    prefGet = O.prefGet,
    prefSet = O.prefSet,
    renderBadge = O.renderBadge,
    renderDockLook = O.renderDockLook,
    renderSettings = O.renderSettings,
    host = O.host,
    rosterStep = O.rosterStep,
    rotateCams = O.rotateCams,
    savePos = O.savePos,
    savedPos = O.savedPos,
    setCamPick = O.setCamPick,
    setCamTurn = O.setCamTurn,
    setIcon = O.setIcon,
    speakerCols = O.speakerCols,
    stageRects = O.stageRects,
    flyBox = O.flyBox,
    state = O.state,
    tileTrouble = O.tileTrouble,
    linkNote = O.linkNote,
    wakeChat = O.wakeChat,
    wakeDock = O.wakeDock;

  // ---- camera column (Sidebar video when the chat isn't the docked column) ----
  // .wp-float marks it as ours for movieVideo() (it holds the call's <video>s).
  function ensureCamCol() {
    if (state.camcol) return state.camcol;
    const c = document.createElement('div');
    c.className = 'wp-float wp-camcol wp-dark';
    c.setAttribute('data-wp', 'camcol');
    contain(c);
    document.body.appendChild(c);
    state.camcol = c;
    return c;
  }

  // ---- pure call: the stage (the call on the main screen, spec 2026-10-10) ----
  // .wp-float: movieVideo() skips the call's <video>s inside it. Sized to the area over the movie
  // (the docked chat column stays beside it); everything else of ours stays on top of it.
  function ensureStage() {
    if (state.call.stage) return state.call.stage;
    const s = document.createElement('div');
    s.className = 'wp-float wp-stage wp-dark';
    s.setAttribute('data-wp', 'stage');
    s.innerHTML =
      '<div class="wp-stage-people" data-wp="stagepeople"></div>' +
      '<div class="wp-stage-note" data-wp="stagemovie" data-wp-icon="play_arrow" hidden>The movie is still playing behind the call</div>';
    contain(s);
    document.body.appendChild(s);
    state.call.stage = s;
    placeStage();
    return s;
  }
  function placeStage() {
    const s = state.call.stage;
    if (!s) return;
    const v = floatView(),
      key = v.x0 + ',' + v.w + ',' + v.h;
    s.style.left = v.x0 + 'px';
    s.style.top = '0px';
    s.style.width = v.w + 'px';
    s.style.height = v.h + 'px';
    // the pictures are laid out for the stage's size (renderCall): a new size lays them out again
    if (key !== state.call.stageKey) {
      state.call.stageKey = key;
      if (!state.call.stageRelayout)
        state.call.stageRelayout = setTimeout(function () {
          state.call.stageRelayout = null;
          if (state.callSnap && state.callSnap.inCall && currentLayout().pure) {
            relayout();
            reportDisplaySize();
          }
        }, 0);
    }
  }
  // The party room's own place for the call (__wpHost.callSlot(): its info view's right half, while
  // that's up), used when nothing else stages the call: the video tab and pure call come first.
  function slotEl() {
    if (popWin() || currentLayout().pure || !(state.callSnap && state.callSnap.inCall)) return null;
    const el = host().callSlot();
    return el && el.isConnected ? el : null;
  }
  // Its stage: kept once made (a picture-in-picture tile in it must never be detached), laid out
  // again when the slot changes size.
  function ensureSlotStage(slot) {
    let s = state.call.slotStage;
    if (!s) {
      s = state.call.slotStage = document.createElement('div');
      s.className = 'wp-float wp-stage wp-slotstage';
      s.setAttribute('data-wp', 'slotstage');
      s.innerHTML = '<div class="wp-stage-people" data-wp="stagepeople"></div>';
      contain(s);
      if (window.ResizeObserver)
        new window.ResizeObserver(function () {
          if (state.call.slotRelayout) return;
          state.call.slotRelayout = setTimeout(function () {
            state.call.slotRelayout = null;
            if (slotEl()) {
              relayout();
              reportDisplaySize();
            }
          }, 0);
        }).observe(s);
    }
    if (s.parentNode !== slot) slot.appendChild(s);
    return s;
  }
  // A tile leaving the stage drops the geometry the stage gave it (and a spot dragged in the video tab).
  function unstage(t) {
    const c = t.el.classList,
      s = t.el.style;
    if (!c.contains('wp-tile--staged') && !c.contains('wp-tile--moved')) return;
    c.remove('wp-tile--staged');
    c.remove('wp-tile--moved');
    s.left = s.top = s.width = s.height = s.right = s.zIndex = '';
  }
  // A tile on a stage: in the video tab, the spot the viewer dragged it to when there is one
  // (popSpot), else the stage's rect rc (none for you: the CSS corner inset).
  function stagePlace(t, rc, popW) {
    const s = t.el.style,
      sp = popW ? popSpot(t) : null;
    if (t.el.classList.contains('wp-box--drag')) return !!sp; // being dragged: the pointer has it
    t.el.classList.toggle('wp-tile--moved', !!sp);
    s.zIndex = sp && t.popZ ? String(t.popZ) : '';
    if (sp) {
      const v = popView(popW),
        w = popWidth(sp.fw * v.w, v.w),
        at = floatPlace(sp.fx, sp.fy, w, (w * 9) / 16, v.w, v.h, 0);
      s.left = at.left + 'px';
      s.top = at.top + 'px';
      s.width = w + 'px';
      s.height = '';
      s.right = 'auto';
    } else if (t.key === SELF) s.left = s.top = s.width = s.height = s.right = '';
    else if (rc) {
      s.left = rc.left + 'px';
      s.top = rc.top + 'px';
      s.width = rc.width + 'px';
      s.height = rc.height + 'px';
      s.right = '';
    }
    return !!sp;
  }
  // Voice-only people as name cards while no camera is on (a blank black stage reads as broken).
  // stage: the main screen's (state.call.stage) or the video tab's (popOut).
  function renderStagePeople(stage, snap, show) {
    const box = stage && stage.querySelector('[data-wp="stagepeople"]');
    if (!box) return;
    const want = dict();
    let id;
    if (show) for (id in snap.peers) if (own(snap.peers, id)) want[id] = snap.peers[id];
    [].slice.call(box.children).forEach(function (c) {
      if (!want[c.getAttribute('data-id')]) c.remove();
    });
    for (id in want) {
      const pr = want[id];
      let card = box.querySelector('[data-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
      if (!card) {
        card = box.ownerDocument.createElement('div');
        card.className = 'wp-stage-card';
        card.setAttribute('data-id', id);
        card.innerHTML = '<span class="wp-stage-initial"></span><span class="wp-stage-name"></span>';
        box.appendChild(card);
      }
      const nm = pr.name || pr.user || 'guest';
      // their account picture over their initial; written only when it changed (this runs ~1/s)
      const ini = card.querySelector('.wp-stage-initial'),
        pic = picUrl(pr.user),
        key = nm.charAt(0).toUpperCase() + pic;
      if (ini.getAttribute('data-face') !== key) {
        ini.setAttribute('data-face', key);
        ini.textContent = nm.charAt(0).toUpperCase();
        if (pic) ini.appendChild(mkPic(pic, 'wp-stage-pic', box.ownerDocument));
      }
      const nmEl = card.querySelector('.wp-stage-name');
      if (nmEl.textContent !== nm) nmEl.textContent = nm;
      setIcon(nmEl, pr.remoteMic ? '' : 'mic_off', true); // muted: the crossed mic after the name
      card.classList.toggle('wp-speaking', pr.level > 0.05);
    }
    box.hidden = !show;
  }
  function renderStageNote() {
    const n = state.call.stage && state.call.stage.querySelector('[data-wp="stagemovie"]');
    if (n) n.hidden = !(document.body.classList.contains('wp-pure') && moviePlaying(movieVideo()));
  }

  // ---- the call's video in its own tab (the dock's ↗; drag that tab to another screen) ----
  // window.open('') is about:blank with this page's origin: the tiles themselves (their <video>s
  // and streams) move into a stage there and back, and the call and its sound stay in this tab.
  // The window is the truth, checked on every render (popWin); its pagehide only makes that
  // sooner. It closes with the call, and with this page (a reload ends the streams it shows).
  function popWin() {
    let w = state.call.pop,
      ok = false;
    try {
      ok = !!w && !w.closed && !!w.document.querySelector('[data-wp="popstage"]');
    } catch (e) {} // navigated away
    if (w && !ok) {
      state.call.pop = state.call.popStage = null;
      w = null;
      popGone();
      reportPop('closed how=gone');
    }
    return w;
  }
  // The video tab opened or closed, for the logs (`call pop`): pure call or not, and once a closed
  // tab's pictures had a moment to come home, where each one is (2026-12-10: after a closed tab in
  // pure call the cameras showed at the side, and no test could make them).
  function reportPop(what) {
    const c = window.__wpCall;
    if (!c || !c.reportEvent) return;
    const head = what + ' pure=' + (currentLayout().pure ? 'on' : 'off');
    if (what === 'open') return c.reportEvent({ ev: 'pop', detail: head });
    setTimeout(function () {
      const at = dict();
      let self = '-';
      const list = [];
      let k;
      for (k in state.call.callTiles || {}) {
        if (!own(state.call.callTiles, k)) continue;
        const el = state.call.callTiles[k].el,
          p = el.parentNode,
          name = !p ? 'none' : el.ownerDocument !== document ? 'away' : p.getAttribute('data-wp') || p.className || '?';
        if (k === SELF) self = name;
        else at[name] = (at[name] || 0) + 1;
      }
      for (k in at) if (own(at, k)) list.push(k + ':' + at[k]);
      c.reportEvent({
        ev: 'pop',
        detail:
          head +
          ' now=' +
          (currentLayout().pure ? 'on' : 'off') +
          ' cams=' +
          (list.join(',') || '-') +
          ' self=' +
          self +
          ' popped=' +
          (state.call.pop ? 1 : 0) +
          ' hidden=' +
          (document.hidden ? 1 : 0)
      });
    }, 1500);
  }
  // The video tab went: the boosted voices get a fresh sound path (call.js soundAgain, 2026-11-10).
  function popGone() {
    const c = window.__wpCall;
    if (c && c.soundAgain)
      setTimeout(function () {
        try {
          c.soundAgain();
        } catch (e) {}
      }, 0);
  }
  function popOut() {
    if (popWin()) {
      closePop();
      relayout();
      reportPop('closed how=button');
      return;
    }
    let w = null;
    try {
      w = window.open('', 'wp-call-video');
    } catch (e) {}
    if (!w) {
      callNotify('The browser blocked the new tab: allow pop-ups for this site, then press Video in a new tab again.');
      return;
    }
    const d = w.document;
    // a tab of that name left by an earlier page is rebuilt from scratch
    d.head.innerHTML = '<meta charset="utf-8"><title>Watch party: call video</title>';
    const css = d.createElement('link');
    css.rel = 'stylesheet';
    css.href = (window.__wpBase || '') + '/chat-overlay.css';
    css.addEventListener('load', function () {
      relayout();
    });
    d.head.appendChild(css);
    d.documentElement.className = 'wp-pop';
    d.body.innerHTML =
      '<div class="wp-stage wp-popstage" data-wp="popstage">' +
      '<div class="wp-stage-people" data-wp="stagepeople"></div>' +
      '<button type="button" class="wp-pop-arrange" data-wp="poparrange" title="Put every picture back in the automatic layout" hidden>Arrange</button>' +
      '<div class="wp-stage-note" data-wp="popnote">Drag a picture to move it, its corner to resize · double-click for full screen · close this tab to bring the video back</div></div>';
    const stg = d.body.firstChild;
    stg.addEventListener('dblclick', function (e) {
      if (e.target.closest && e.target.closest('button')) return;
      if (d.fullscreenElement) d.exitFullscreen().then(null, function () {});
      else if (d.documentElement.requestFullscreen) d.documentElement.requestFullscreen().then(null, function () {});
    });
    stg.addEventListener('pointerdown', function (e) {
      popDrag(e, w);
    });
    stg.querySelector('[data-wp="poparrange"]').addEventListener('click', popArrange);
    setTimeout(function () {
      const n = stg.querySelector('[data-wp="popnote"]');
      if (n) n.hidden = true;
    }, 8000);
    // a drag-resize (or fullscreen) fires resize many times a frame: lay out once per frame
    let popRaf = 0;
    w.addEventListener('resize', function () {
      if (popRaf) return;
      popRaf = w.requestAnimationFrame(function () {
        popRaf = 0;
        relayout();
      });
    });
    // a hidden tab (another tab of its window in front) asks for the smallest picture
    d.addEventListener('visibilitychange', function () {
      reportDisplaySize();
    });
    w.addEventListener('pagehide', function (e) {
      if (e.target !== d || state.call.pop !== w) return;
      state.call.pop = state.call.popStage = null;
      setTimeout(relayout, 0); // the tiles come home
      reportPop('closed how=tab');
    });
    state.call.pop = w;
    state.call.popStage = stg;
    popTheme();
    relayout();
    reportPop('open');
  }
  // The room's colors, in that tab too (the dark ones: it is all pictures): it has the chat's stylesheet, and
  // none of what this page sets on <html> (room-colors.js; 'wp-theme' as they change)
  function popTheme() {
    const w = popWin();
    if (!w) return;
    ['--wp-dark-accent-rgb', '--wp-dark-base-rgb'].forEach(function (name) {
      w.document.documentElement.style.setProperty(name, document.documentElement.style.getPropertyValue(name));
    });
  }
  // Pictures in the video tab move and resize like the Floating windows (dragBox): the spot is
  // kept per person (self / peer:<user>, as fractions of that window, the width as a share of
  // it), so a resized tab keeps the arrangement. Anyone never moved stays in the auto layout.
  function popView(w) {
    return { x0: 0, w: w.innerWidth, h: w.innerHeight };
  }
  function popWidth(w, vw) {
    const max = Math.max(160, Math.round(vw - 2 * FLOAT_MARGIN));
    return Math.min(max, Math.max(160, Math.round(+w || 320)));
  }
  function popKey(t) {
    return 'wp_pop_' + (t.key === SELF ? 'self' : 'peer:' + (t.user || t.key));
  }
  function popSpot(t) {
    const a = String(prefGet(popKey(t), '')).split(',');
    if (a.length !== 3 || a[0] === '') return null;
    const sp = { fx: +a[0], fy: +a[1], fw: +a[2] };
    return isFinite(sp.fx) && isFinite(sp.fy) && sp.fw > 0 ? sp : null;
  }
  function popDrag(e, w) {
    const el = e.target.closest && e.target.closest('.wp-tile');
    let t = null,
      k;
    if (!el || e.button !== 0 || state.call.pop !== w) return;
    for (k in state.call.callTiles)
      if (own(state.call.callTiles, k) && state.call.callTiles[k].el === el) t = state.call.callTiles[k];
    if (!t || t.pip) return;
    const resize = e.target.classList.contains('wp-tile-size');
    if (!resize && e.target.closest(NO_DRAG)) return;
    // on top of the others, and held by left/top/width (16:9) from here on, not the stage's rect
    const r = el.getBoundingClientRect(),
      s = el.style;
    t.popZ = state.call.popZ = Math.max(state.call.popZ || 0, 3) + 1;
    s.zIndex = String(t.popZ);
    s.left = r.left + 'px';
    s.top = r.top + 'px';
    s.width = r.width + 'px';
    s.height = '';
    s.right = 'auto';
    el.classList.add('wp-tile--moved');
    dragBox(
      e,
      el,
      {
        resize: resize,
        view: function () {
          return popView(w);
        },
        width: popWidth
      },
      function (q) {
        const v = popView(w),
          fr = floatFrac(q.left, q.top, q.width, q.height, v.w, v.h, 0);
        prefSet(popKey(t), fr.fx.toFixed(4) + ',' + fr.fy.toFixed(4) + ',' + (q.width / v.w).toFixed(4));
        relayout(); // a bigger picture may want a sharper stream
      }
    );
  }
  // "Arrange": every picture back in the auto layout.
  function popArrange() {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.indexOf('wp_pop_') === 0) localStorage.removeItem(k);
      }
    } catch (e) {}
    state.call.popZ = 0;
    for (const tk in state.call.callTiles) if (own(state.call.callTiles, tk)) state.call.callTiles[tk].popZ = 0;
    relayout();
  }
  function closePop() {
    const w = state.call.pop;
    state.call.pop = state.call.popStage = null;
    try {
      if (w && !w.closed) w.close();
    } catch (e) {}
    if (w) popGone();
  }
  window.addEventListener('pagehide', closePop);

  // ---- video windows (Floating video): one per camera, remembered per person ----
  // A reusable box: drag from anywhere but its controls, resize from the corner grip, placed
  // by fractions of the area over the movie. o.defaultAt(w, h, view) places a first-timer.
  function makeBox(key, o) {
    const el = document.createElement('div');
    el.className = 'wp-float wp-vbox wp-dark'; // .wp-float: movieVideo() skips videos inside
    el.setAttribute('data-box', key);
    const grip = document.createElement('div');
    grip.className = 'wp-box-size';
    grip.title = 'Drag to resize';
    el.appendChild(grip);
    contain(el);
    const box = { key: key, el: el, grip: grip };
    const prefKey = 'wp_box_' + key;
    el.addEventListener('pointerdown', function (e) {
      const resize = e.target === grip;
      if (e.button !== 0 || (!resize && e.target.closest && e.target.closest(NO_DRAG))) return;
      dragBox(
        e,
        el,
        { resize: resize, left: el.classList.contains('wp-box--grip-left'), width: floatWidth },
        function (q) {
          savePos(prefKey, el, Math.round(q.width));
          box.place();
          if (resize) reportDisplaySize(); // a bigger window may want a sharper picture
        }
      );
    });
    box.place = function () {
      if (el.classList.contains('wp-box--drag') || !el.parentNode) return;
      const v = floatView(),
        pos = savedPos(prefKey);
      const w = floatWidth((pos && pos[2]) || o.width || 320, v.w);
      el.style.width = w + 'px';
      const h = el.offsetHeight || Math.round((w * 9) / 16);
      const at = pos ? floatPlace(pos[0], pos[1], w, h, v.w, v.h, v.x0) : o.defaultAt(w, h, v);
      el.style.left = at.left + 'px';
      el.style.top = at.top + 'px';
      // resize grip on the side facing the middle, so it never sits against an edge
      el.classList.toggle('wp-box--grip-left', at.left + w / 2 > v.x0 + v.w / 2);
    };
    document.body.appendChild(el);
    return box;
  }
  const SELF = '__self';
  // Window for a tile. People stack down the right of the movie (top-right first); your own
  // camera starts bottom-left.
  function tileBox(key, t, index) {
    state.boxes = state.boxes || {};
    let bx = state.boxes[key];
    if (bx) return bx;
    const persist = key === SELF ? 'self' : 'peer:' + (t.user || key);
    bx = state.boxes[key] = makeBox(persist, {
      defaultAt: function (w, h, v) {
        const M = FLOAT_MARGIN;
        if (key === SELF) return { left: v.x0 + 16, top: Math.max(M, v.h - h - 110) };
        return { left: Math.max(v.x0 + M, v.x0 + v.w - w - 16), top: Math.min(v.h - h - M, 72 + index * (h + 12)) };
      }
    });
    return bx;
  }
  function dropBox(key) {
    const bx = state.boxes && state.boxes[key];
    if (!bx) return;
    bx.el.remove();
    delete state.boxes[key];
  }
  // Speaker view, Floating: ONE window holding the large picture and the strip (a grid inside).
  const SPK = '__speaker';
  function speakerBox() {
    state.boxes = state.boxes || {};
    let bx = state.boxes[SPK];
    if (bx) return bx;
    bx = state.boxes[SPK] = makeBox('speaker', {
      width: 480,
      defaultAt: function (w, h, v) {
        // top-left of the movie: the pill and the per-person windows live on the right
        return { left: v.x0 + 16, top: Math.min(Math.max(FLOAT_MARGIN, v.h - h - FLOAT_MARGIN), 72) };
      }
    });
    bx.el.classList.add('wp-vbox--speaker');
    bx.inner = document.createElement('div');
    bx.inner.className = 'wp-call-grid wp-call-grid--speaker';
    bx.el.insertBefore(bx.inner, bx.grip);
    bx.fresh = true;
    return bx;
  }

  // ---- tiles: one per camera (people, then you) ----
  function makeTile(key, self) {
    const d = document,
      el = d.createElement('div');
    el.className = 'wp-tile' + (self ? ' wp-tile--self' : '');
    const v = d.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.autoplay = true; // audio plays from call.js, in the tab
    if (self) v.setAttribute('data-wp', 'callself');
    const label = d.createElement('span');
    label.className = 'wp-tile-name';
    const note = d.createElement('span');
    note.className = 'wp-tile-note';
    // the resize corner: shown only in the video tab, where the pictures are dragged (popDrag)
    const grip = d.createElement('span');
    grip.className = 'wp-tile-size';
    grip.title = 'Drag to resize';
    el.appendChild(v);
    el.appendChild(label);
    el.appendChild(note);
    el.appendChild(grip);
    const t = {
      key: key,
      el: el,
      video: v,
      label: label,
      note: note,
      pip: false,
      user: null,
      shownAt: 0,
      frames: null,
      rvfc: 0
    };
    armFrames(t);
    if (!self) {
      // pin (always in this viewer's rotation) and, in Speaker view, keep-large
      const pin = d.createElement('button');
      pin.type = 'button';
      pin.className = 'wp-tile-pip wp-tile-pin';
      pin.setAttribute('data-wp', 'pin');
      pin.setAttribute('data-wp-icon', 'push_pin');
      pin.setAttribute('aria-label', 'Pin');
      pin.addEventListener('click', function () {
        const who = t.user || key;
        setCamPick(who, camPicks()[who] === 'pin' ? '' : 'pin');
      });
      const spot = d.createElement('button');
      spot.type = 'button';
      spot.className = 'wp-tile-pip wp-tile-spot';
      spot.setAttribute('data-wp', 'spot');
      spot.hidden = true;
      spot.setAttribute('aria-label', 'Keep large');
      spot.addEventListener('click', function () {
        const who = t.user || key;
        state.camSpot = state.camSpot === who ? null : who;
        relayout();
      });
      el.appendChild(spot);
      el.appendChild(pin);
      t.pin = pin;
      t.spot = spot;
      // call photos: shown only while everyone in the call allows them (renderCall)
      const shot = d.createElement('button');
      shot.type = 'button';
      shot.className = 'wp-tile-pip wp-tile-shot';
      shot.setAttribute('data-wp', 'shot');
      shot.hidden = true;
      shot.setAttribute('data-wp-icon', 'photo_camera');
      shot.title = 'Take a photo';
      shot.setAttribute('aria-label', 'Take a photo');
      shot.addEventListener('click', function () {
        shootTile(t);
      });
      el.appendChild(shot);
      t.shot = shot;
      const pip = d.createElement('button');
      pip.type = 'button';
      pip.className = 'wp-tile-pip';
      pip.setAttribute('data-wp', 'pip');
      pip.title = 'Picture-in-picture';
      pip.setAttribute('aria-label', 'Picture-in-picture');
      pip.setAttribute('data-wp-icon', 'picture_in_picture_alt');
      pip.addEventListener('click', function () {
        if (v.requestPictureInPicture) v.requestPictureInPicture().then(null, function () {});
      });
      el.appendChild(pip);
      // turn the picture a quarter clockwise (a sideways camera); only on this viewer's screen
      const turn = d.createElement('button');
      turn.type = 'button';
      turn.className = 'wp-tile-pip wp-tile-turn';
      turn.setAttribute('data-wp', 'turn');
      turn.setAttribute('data-wp-icon', 'rotate_right');
      turn.title = 'Rotate this camera (only for you)';
      turn.setAttribute('aria-label', 'Rotate this camera');
      turn.addEventListener('click', function () {
        const who = t.user || key;
        setCamTurn(who, (camTurn(who) + 90) % 360);
      });
      el.appendChild(turn);
    }
    // In the browser's own picture-in-picture window the tile's box or section hides entirely,
    // and comes back when that window closes. Never moved or re-attached meanwhile: either
    // would end the picture-in-picture.
    v.addEventListener('enterpictureinpicture', function () {
      t.pip = true;
      relayout();
    });
    v.addEventListener('leavepictureinpicture', function () {
      t.pip = false;
      relayout();
    });
    return t;
  }
  // Painted-frame counter for the watchdog (null where requestVideoFrameCallback is missing:
  // then "stuck" is never judged). ONE callback per arm: it counts the next painted frame and
  // stops; checkTiles re-arms every check. A callback re-armed on every frame of every tile (self
  // view included) cost ~5x the main-thread time, for a number read once per POLL_MS.
  function armFrames(t) {
    const v = t.video;
    if (!v.requestVideoFrameCallback) {
      t.frames = null;
      return;
    }
    if (t.frames === null) t.frames = 0;
    if (t.rvfc && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(t.rvfc);
    t.rvfc = v.requestVideoFrameCallback(function () {
      t.rvfc = 0;
      t.frames++;
    });
  }
  function dropTile(key) {
    const t = state.call.callTiles && state.call.callTiles[key];
    if (t) {
      if (t.video === document.pictureInPictureElement && document.exitPictureInPicture) {
        document.exitPictureInPicture().then(null, function () {});
      }
      flyEnd(t);
      t.video.srcObject = null;
      t.el.remove();
      delete state.call.callTiles[key];
      if (state.call.tileBad) delete state.call.tileBad[key]; // checkTiles counts this tile's frames; the next one starts at 0
    }
    dropBox(key);
  }
  function dropAllTiles() {
    for (const k in state.call.callTiles) if (state.call.callTiles.hasOwnProperty(k)) dropTile(k);
    for (const k in state.boxes) if (state.boxes.hasOwnProperty(k)) dropBox(k);
    state.call.callTiles = {};
    state.boxes = {};
  }
  // Put a tile in its place; only when that changed (a move pauses the video: re-attach it).
  function homeTile(t, parent, before) {
    if (t.pip) return; // never disturb a picture-in-picture video
    if (t.el.parentNode === parent && (before === undefined || t.el.nextSibling === before)) return;
    parent.insertBefore(t.el, before || null);
    reattach(t.video);
  }

  // ---- cameras glide to their new place (column or windows <-> half screen <-> pure call) ----
  // What moves is a stand-in: a canvas over the page showing the tile's picture, frame by frame. The
  // tile itself can't: the stage and the column both clip it, and moving its <video> blanks it until it
  // is attached again. It is in its new place at once, see-through until the stand-in lands on it, so
  // clicks, sizes and the watchdog read what's true.
  const FLY_MS = 340,
    FLY_STEP_MS = 34, // a frame takes it on by this much at most: a busy moment delays it, never skips it
    FLY_FADE_MS = 120, // ... and fades into it (a canvas's colors are a shade off the video's)
    FLY_WAIT_MS = 1200; // landed, but the tile has no picture yet: the stand-in stays this long at most
  // Where the cameras live now. 'tab' is another window: nothing glides there or back.
  function camPlace() {
    const lay = currentLayout();
    return popWin() ? 'tab' : lay.pure ? 'pure' : slotEl() ? 'slot' : lay.videoMode;
  }
  function onScreen(r) {
    return (
      r &&
      r.width > 1 &&
      r.height > 1 &&
      r.left + r.width > 0 &&
      r.top + r.height > 0 &&
      r.left < innerWidth &&
      r.top < innerHeight
    );
  }
  function flyDraw(t, f) {
    const v = t.video,
      c = f.el;
    if (!(v.readyState >= 2 && v.videoWidth > 0)) return f.drawn; // (attaching again: the last picture stays)
    const w = Math.min(v.videoWidth, 1280),
      h = Math.round((w * v.videoHeight) / v.videoWidth);
    // as its tile shows it: a camera this viewer turned (data-turn), you as in a mirror
    const turn = Number(t.el.getAttribute('data-turn')) || 0,
      cw = turn % 180 ? h : w,
      ch = turn % 180 ? w : h;
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const g = c.getContext('2d');
    g.setTransform(1, 0, 0, 1, cw / 2, ch / 2);
    g.rotate((turn * Math.PI) / 180);
    if (t.key === SELF) g.scale(-1, 1);
    g.drawImage(v, -w / 2, -h / 2, w, h);
    f.drawn = true;
    return true;
  }
  function flyEnd(t) {
    const f = t.fly;
    if (!f) return;
    t.fly = null;
    cancelAnimationFrame(f.raf);
    if (f.hide) f.hide.cancel();
    f.el.remove();
  }
  // Before the layout changes: each camera on screen, with its picture and the box it is in. One still on
  // its way sets off again from where it has got to.
  function flyFrom(place) {
    const was = state.call.camPlace,
      out = [];
    state.call.camPlace = place;
    if (!was || was === place) return out;
    const still =
      was === 'tab' ||
      place === 'tab' ||
      document.hidden ||
      !Element.prototype.animate ||
      (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    for (const k in state.call.callTiles) {
      if (!own(state.call.callTiles, k)) continue;
      const t = state.call.callTiles[k];
      let f = t.fly,
        r = f ? f.box : t.el.getBoundingClientRect();
      if (still || t.pip) {
        flyEnd(t);
        continue;
      }
      if (!(r.width > 1)) r = t.box; // its old place is gone already: where it was last seen
      if (!onScreen(r)) {
        flyEnd(t);
        continue;
      }
      if (!f) {
        f = { el: document.createElement('canvas'), raf: 0, hide: null, drawn: false };
        f.el.className = 'wp-fly';
        f.el.setAttribute('aria-hidden', 'true');
        if (!flyDraw(t, f)) continue; // no picture to carry
      }
      cancelAnimationFrame(f.raf);
      f.from = f.box = { left: r.left, top: r.top, width: r.width, height: r.height };
      t.fly = f;
      out.push(t);
    }
    return out;
  }
  // After it: each one glides to wherever its tile is now, read on every frame (a panel may still be
  // sliding in, and the stage lays out again for its new size).
  function flyTo(list) {
    // (you last, so on top: you're the small one over the stage)
    list.sort(function (a, b) {
      return (a.key === SELF) - (b.key === SELF);
    });
    list.forEach(function (t) {
      const f = t.fly,
        to = t.el.getBoundingClientRect();
      if (!f || state.call.callTiles[t.key] !== t || t.pip || !(to.width > 1)) return flyEnd(t);
      const bx = state.boxes && state.boxes[t.key];
      if (f.hide) f.hide.cancel();
      // (it ends by itself, whatever happens to the rest: a camera is never left invisible)
      f.hide = (bx ? bx.el : t.el).animate([{ opacity: 0 }, { opacity: 0 }], FLY_MS + FLY_WAIT_MS + 400);
      f.w = to.width;
      f.h = to.height;
      f.el.style.width = f.w + 'px';
      f.el.style.height = f.h + 'px';
      f.el.classList.toggle('wp-fly--self', t.key === SELF);
      f.t0 = f.last = performance.now();
      f.at = f.landed = 0;
      f.el.style.opacity = '';
      flyPut(f, f.from);
      if (!f.el.isConnected) document.body.appendChild(f.el);
      const step = function () {
        const now = performance.now(),
          late = now - f.t0 > FLY_MS + FLY_WAIT_MS,
          r = t.el.getBoundingClientRect();
        f.at += Math.min(now - f.last, FLY_STEP_MS);
        f.last = now;
        if (t.pip || !t.el.isConnected || !(r.width > 1)) return flyEnd(t);
        flyDraw(t, f);
        flyPut(f, flyBox(f.from, r, f.at / FLY_MS));
        if (!f.landed && (late || (f.at >= FLY_MS && t.video.readyState >= 2))) {
          f.landed = f.at;
          f.hide.cancel(); // the tile shows, under it
        }
        const gone = f.landed ? (f.at - f.landed) / FLY_FADE_MS : 0;
        if (gone >= 1) return flyEnd(t);
        f.el.style.opacity = String(1 - gone);
        f.raf = requestAnimationFrame(step);
      };
      f.raf = requestAnimationFrame(step);
    });
  }
  function flyPut(f, b) {
    f.box = b;
    f.el.style.transform =
      'translate(' + b.left + 'px,' + b.top + 'px) scale(' + b.width / f.w + ',' + b.height / f.h + ')';
  }
  // Where each camera is, for the next change (flyFrom: its place may be gone by then).
  function noteBoxes() {
    for (const k in state.call.callTiles) {
      if (!own(state.call.callTiles, k)) continue;
      const r = state.call.callTiles[k].el.getBoundingClientRect();
      if (r.width > 1) state.call.callTiles[k].box = r;
    }
  }

  function toggle() {
    state.open = !state.open;
    applyLayout();
    if (state.open) {
      state.unread = 0;
      renderBadge();
      wakeChat(true);
      const inp = state.panel && state.panel.querySelector('[data-wp="input"]');
      if (inp) inp.focus();
    } else {
      clearNewbar(state.panel);
      clearDivider(); // you've seen them; the next batch away gets a fresh marker
    }
  }
  // The chat button opens the chat; with the chat switched off (in a call) it switches it back on.
  function chatButtonClick() {
    if (!currentLayout().chat) {
      setChatOn(true);
      return;
    }
    toggle();
  }
  function setChatOn(on) {
    prefSet('wp_chat', on ? '1' : '0');
    if (on) {
      state.unread = 0;
      if (!state.open) toggle();
    }
    relayout();
    if (on) wakeChat(true);
  }

  // ---- call UI (renders call.js snapshots into the dock, the column and the windows) ----
  const VIDEO_TIERS = ['off', 'low', 'med', 'high', 'full']; // 1080p only in pure call or on a free link
  const VIDEO_LABELS = {
    off: 'Off',
    low: 'Low 360p',
    med: 'Medium 540p',
    high: 'High 720p',
    full: 'Full HD 1080p'
  };
  const AUDIO_TIERS = [24000, 32000, 64000];
  const AUDIO_LABELS = { 24000: 'Sound 24 kbps', 32000: 'Sound 32 kbps', 64000: 'Sound 64 kbps' };
  // Call controls may be in the panel, the call area (wherever it sits), the dock or settings.
  function callEl(p, name) {
    const sel = '[data-wp="' + name + '"]',
      roots = [p, state.callRoot, state.dock, state.setPanel];
    for (let i = 0; i < roots.length; i++) {
      const r = roots[i];
      if (!r) continue;
      if (r.matches && r.matches(sel)) return r;
      const hit = r.querySelector(sel);
      if (hit) return hit;
    }
    return null;
  }
  function attachStream(v, stream) {
    if (v.srcObject !== stream) v.srcObject = stream || null;
    if (stream && v.paused) {
      const pr = v.play();
      if (pr && pr.then) pr.then(null, function () {});
    }
  }
  // renderCall runs about once a second in a call: writes only what changed (an unchanged
  // textContent write still replaces the text node and dirties layout)
  function setText(el, v) {
    if (el.textContent !== v) el.textContent = v;
  }
  function setTitle(el, v) {
    if (el.title !== v) el.title = v;
  }
  // A <video> that moved in the DOM can stall: re-attaching its stream and calling play()
  // restarts it. Never for one in picture-in-picture (that would end it). Voice is unaffected
  // either way: call.js plays remote audio from the tab.
  function reattach(v) {
    const s = v.srcObject;
    if (!s || v === document.pictureInPictureElement) return;
    v.srcObject = null;
    attachStream(v, s);
  }
  function callReattach(root) {
    if (!root) return;
    const vids = root.querySelectorAll('.wp-tile video');
    for (let i = 0; i < vids.length; i++) reattach(vids[i]);
  }
  function fillSelect(sel, values, labels, cur) {
    if (!sel.options.length) {
      for (let i = 0; i < values.length; i++) {
        const o = sel.ownerDocument.createElement('option');
        o.value = String(values[i]);
        o.textContent = labels ? labels[values[i]] : values[i] / 1000 + ' kbps';
        sel.appendChild(o);
      }
    }
    sel.value = String(cur);
  }
  function callSelectedCaps() {
    const p = state.panel;
    return {
      up: { v: callEl(p, 'cap-up-v').value, a: Number(callEl(p, 'cap-up-a').value) },
      down: { v: callEl(p, 'cap-down-v').value, a: Number(callEl(p, 'cap-down-a').value) }
    };
  }
  function callNotify(text, icon) {
    notice(text, null, icon);
  } // a pop-up (chat-overlay.js notice), not a chat line

  function wireDock() {
    const p = state.panel,
      C = function () {
        return window.__wpCall;
      };
    callEl(p, 'settings').addEventListener('click', function () {
      O.openSettings();
    });
    callEl(p, 'stickbtn').addEventListener('click', function () {
      O.toggleTray();
    });
    // Call / Join opens the voice-or-video menu; picking one joins (inside that click, which
    // voice isolation's AudioContext needs)
    callEl(p, 'callbtn').addEventListener('click', function () {
      toggleCallMenu();
    });
    callEl(p, 'callbtnvoice').addEventListener('click', function () {
      toggleCallMenu(false);
      joinCall(false);
    });
    callEl(p, 'callbtncam').addEventListener('click', function () {
      toggleCallMenu(false);
      joinCall(true);
    });
    if (!state.call.menuOutside) {
      // once per page: the dock may be rebuilt
      state.call.menuOutside = true;
      document.addEventListener('mousedown', function (e) {
        const d = state.dock,
          m = d && d.querySelector('[data-wp="callmenu"]'),
          b = d && d.querySelector('[data-wp="callbtn"]');
        if (m && !m.hidden && !m.contains(e.target) && !(b && b.contains(e.target))) toggleCallMenu(false);
      });
    }
    state.dock.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') toggleCallMenu(false);
    });
    callEl(p, 'callmic').addEventListener('click', function () {
      const c = C(),
        snap = state.callSnap;
      if (c && snap) c.setMic(!snap.local.mic);
    });
    callEl(p, 'callcam').addEventListener('click', function () {
      const c = C(),
        snap = state.callSnap;
      if (!c || !snap) return;
      const r = c.setCam(!(snap.local.cam || snap.local.camPending)); // a click while asking cancels
      if (r && r.then)
        r.then(null, function (e) {
          if (c.reportEvent) c.reportEvent({ ev: 'cam-fail', err: String((e && (e.name || e.message)) || e) });
          callNotify('Camera unavailable (permission denied or in use).');
        });
    });
    callEl(p, 'callpure').addEventListener('click', function () {
      setPureCall(!layoutPrefs().pure);
    });
    callEl(p, 'callpop').addEventListener('click', function () {
      popOut();
    }); // window.open: in the click
    callEl(p, 'callleave').addEventListener('click', function (e) {
      const c = C();
      if (c) c.leave(leaveWhy(e));
    });
    callEl(p, 'callaudio').addEventListener('click', function () {
      const c = C();
      if (c) c.resumeAudio();
    });
    const sp = state.setPanel;
    sp.querySelector('[data-wp="setdockhide"]').addEventListener('click', function (e) {
      const b = e.target.closest && e.target.closest('[data-mode]');
      if (!b) return;
      prefSet('wp_dock_hide', b.getAttribute('data-mode'));
      state.dockWokeAt = 0; // restart the countdown with the new delay
      wakeDock();
      renderDockLook();
      renderSettings();
    });
    sp.querySelector('[data-wp="setfxstk"]').addEventListener('change', function (e) {
      prefSet('wp_fx_stickers', e.target.checked ? '1' : '0');
      if (!e.target.checked)
        Object.keys(state.stickers).forEach(function (id) {
          const st = state.stickers[id];
          if (st.user === state.user || !st.el) return;
          const el = st.el; // keep counting it for the budget, just stop drawing it
          st.el = null;
          el.style.transitionDuration = '300ms';
          el.classList.add('wp-stk--fade');
          setTimeout(function () {
            if (el.parentNode) el.parentNode.removeChild(el);
          }, 320);
        });
    });
    sp.querySelector('[data-wp="setfxtoast"]').addEventListener('change', function (e) {
      prefSet('wp_fx_toasts', e.target.checked ? '1' : '0');
      if (!e.target.checked) O.dropToasts();
    });
    sp.querySelector('[data-wp="setchat"]').addEventListener('click', function (e) {
      const b = e.target.closest && e.target.closest('[data-mode]');
      if (!b) return;
      prefSet('wp_chat_mode', b.getAttribute('data-mode'));
      relayout();
      wakeChat(true);
    });
    sp.querySelector('[data-wp="setvideo"]').addEventListener('click', function (e) {
      const b = e.target.closest && e.target.closest('[data-mode]');
      if (!b) return;
      prefSet('wp_video_mode', b.getAttribute('data-mode'));
      relayout();
    });
    sp.querySelector('[data-wp="setview"]').addEventListener('click', function (e) {
      const b = e.target.closest && e.target.closest('[data-mode]');
      if (!b) return;
      prefSet('wp_video_view', b.getAttribute('data-mode'));
      relayout();
    });
    sp.querySelector('[data-wp="setcammax"]').addEventListener('change', function (e) {
      prefSet('wp_cam_max', e.target.value);
      relayout();
    });
    // The resting (see-through) background opacity. While sliding, show the resting look so the
    // change is visible even though the chat would otherwise be solid.
    sp.querySelector('[data-wp="layalpha"]').addEventListener('input', function (e) {
      prefSet('wp_chat_alpha', String(Number(e.target.value) / 100));
      applyChatAlpha();
      sp.querySelector('[data-wp="layalphaval"]').textContent = e.target.value + '%';
      if (state.chatIdleTimer) {
        clearTimeout(state.chatIdleTimer);
        state.chatIdleTimer = null;
      }
      if (document.body.classList.contains('wp-chat-float')) document.body.classList.add('wp-chat-idle');
    });
    // in the click handler on purpose: call.js creates its AudioContext right here (see there)
    sp.querySelector('[data-wp="setvoiceiso"]').addEventListener('change', function (e) {
      const c = C();
      if (c && c.setVoiceIso) c.setVoiceIso(!!e.target.checked);
      else prefSet('wp_voiceiso', e.target.checked ? '1' : '0');
      relayout();
    });
    sp.querySelector('[data-wp="layself"]').addEventListener('change', function (e) {
      prefSet('wp_selfview', e.target.checked ? '1' : '0');
      relayout();
    });
    sp.querySelector('[data-wp="setpure"]').addEventListener('change', function (e) {
      setPureCall(!!e.target.checked);
    });
    sp.querySelector('[data-wp="setphotos"]').addEventListener('change', function (e) {
      const c = C();
      if (c && c.setPhotos) c.setPhotos(!!e.target.checked);
      else prefSet('wp_call_photos', e.target.checked ? '1' : '0');
      relayout();
    });
    ['mic', 'cam', 'spk'].forEach(function (kind) {
      sp.querySelector('[data-wp="dev' + kind + '"]').addEventListener('change', function (e) {
        const c = C(),
          v = e.target.value;
        if (c && c.setDevice) c.setDevice(kind, v).then(null, function () {});
        else prefSet('wp_dev_' + kind, v);
        if (kind === 'mic' && state.micTest) startMicTest(); // test the newly chosen mic
        relayout();
      });
      // a list that changed while it was open is applied once it closes (see fillDevices)
      sp.querySelector('[data-wp="dev' + kind + '"]').addEventListener('blur', function () {
        renderSettings();
      });
    });
    ['ns', 'ec', 'agc'].forEach(function (k) {
      sp.querySelector('[data-wp="proc' + k + '"]').addEventListener('change', function (e) {
        const c = C(),
          o = {};
        o[k] = !!e.target.checked;
        if (c && c.setMicProcessing) c.setMicProcessing(o);
        else prefSet('wp_mic_' + k, o[k] ? '1' : '0');
        if (state.micTest) startMicTest();
        relayout();
      });
    });
    sp.querySelector('[data-wp="mictest"]').addEventListener('click', function () {
      if (state.micTest) {
        stopMicTest();
        renderSettings();
      } else startMicTest();
    });
    sp.querySelector('[data-wp="spktest"]').addEventListener('click', function () {
      const c = C();
      if (c && c.testSpeaker) c.testSpeaker();
    });
    O.wheelRange(sp, '.wp-person input'); // the wheel turns the volumes
    const people = sp.querySelector('[data-wp="people"]');
    people.addEventListener('change', function (e) {
      const row = e.target.closest && e.target.closest('.wp-person');
      if (row && e.target.classList.contains('wp-person-pick'))
        setCamPick(row.getAttribute('data-user'), e.target.value);
    });
    people.addEventListener('input', function (e) {
      if (e.target.tagName === 'SELECT') return;
      const row = e.target.closest && e.target.closest('.wp-person'),
        c = C();
      if (row && c && c.setPeerVolume) c.setPeerVolume(row.getAttribute('data-user'), Number(e.target.value) / 100);
    });
    people.addEventListener('click', function (e) {
      const b = e.target.closest && e.target.closest('.wp-person-mute'),
        c = C();
      if (!b || !c || !c.setPeerVolume) return;
      c.setPeerVolume(b.parentNode.getAttribute('data-user'), null, b.getAttribute('aria-pressed') !== 'true');
    });
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', function () {
        if (state.setOpen) refreshDevices();
      });
    }
    sp.querySelector('[data-wp="callqpanel"]').addEventListener('change', function (e) {
      const c = C();
      if (!c) return;
      if (e.target && e.target.getAttribute('data-wp') === 'prio') {
        if (c.setPrio) c.setPrio(e.target.value);
        return;
      }
      c.setCaps(callSelectedCaps());
    });
  }
  // The Call menu (voice only / video) opens beside the Call button: below it when the pill is
  // in the top half of the screen, above it otherwise.
  function toggleCallMenu(force) {
    const d = state.dock,
      m = d && d.querySelector('[data-wp="callmenu"]'),
      btn = d && d.querySelector('[data-wp="callbtn"]');
    if (!m) return;
    let open = typeof force === 'boolean' ? force : m.hidden;
    if (open && (btn.hidden || btn.disabled)) open = false;
    if (open === !m.hidden) return;
    m.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) return;
    const live = btn.dataset.state === 'live';
    d.querySelector('[data-wp="callbtnvoice"]').textContent = live ? 'Join with voice only' : 'Voice only';
    d.querySelector('[data-wp="callbtncam"]').textContent = live ? 'Join with video' : 'Video';
    const r = d.getBoundingClientRect();
    m.classList.toggle('wp-callmenu--up', r.top > window.innerHeight / 2);
    // under the Call button, shifted left if it would run off the screen's right edge
    const left = Math.max(0, btn.offsetLeft),
      room = window.innerWidth - FLOAT_MARGIN - r.left - m.offsetWidth;
    m.style.left = Math.max(-r.left + FLOAT_MARGIN, Math.min(left, room)) + 'px';
    const first = m.querySelector('button');
    if (first) first.focus();
  }
  // Re-render after a settings change: renderCall when there is a snapshot (it re-applies the
  // layout first), else just the layout.
  function relayout() {
    if (state.callSnap) renderCall(state.callSnap);
    else applyLayout();
  }
  // Join (or start) the call, camera on or off. A camera that is denied or busy (FaceTime,
  // Zoom) fails getUserMedia for the whole join, so that case retries with voice only.
  // Resolves true once in the call; failures get a chat line.
  const MEDIA_ERRORS = {
    NotAllowedError: 1,
    NotReadableError: 1,
    NotFoundError: 1,
    OverconstrainedError: 1,
    AbortError: 1,
    SecurityError: 1
  };
  function joinCall(cam) {
    const c = window.__wpCall,
      snap = state.callSnap;
    if (!c || !snap || snap.inCall || callButtonView(snap).disabled) return Promise.resolve(false);
    stopMicTest(); // never hold the mic twice (some USB mics refuse)
    const method = cam ? 'video' : 'voice';
    const tell = function (ev, e) {
      if (c.reportEvent)
        c.reportEvent({ ev: ev, method: method, err: e ? String(e.name || e.message || e) : undefined });
    };
    const fail = function (e) {
      if (e && e.name === 'JoinCancelled') return false; // left while the browser asked: nothing to say
      tell('join-fail', e);
      callNotify(
        e && e.name === 'InsecureContextError'
          ? 'Calls need a secure page — open this page at its https:// address (browsers block the microphone on ' +
              location.protocol +
              '//' +
              location.host +
              ').'
          : e && e.name === 'NotSupportedError'
            ? "Couldn't join the call — this browser has no microphone access."
            : "Couldn't join the call — the microphone permission is needed."
      );
      return false;
    };
    // join() runs synchronously inside the click (call.js creates its AudioContext there); a
    // synchronous throw still lands in fail() (reported + a chat line), never a dead button
    let first;
    try {
      first = c.join({ cam: !!cam });
    } catch (e) {
      first = Promise.reject(e);
    }
    return first.then(
      function () {
        tell('join-ok');
        return true;
      },
      function (e) {
        if (!cam || !e || !MEDIA_ERRORS[e.name]) return fail(e);
        return c.join({ cam: false }).then(function () {
          tell('join-fallback', e);
          callNotify('Camera unavailable — joined with voice only.');
          return true;
        }, fail);
      }
    );
  }
  // ---- pure call on/off (dock ⛶ or Settings; spec 2026-10-10 §2) ----
  // It's the whole call's mode: the switch goes to the server, and everyone's stage follows the
  // call-state that comes back. On while something plays: this page pauses the room's playback
  // (through its timeline, so everyone stays in step) and leaves a player fullscreen that would hide
  // the stage. Off never resumes the movie.
  function setPureCall(on) {
    const c = window.__wpCall;
    if (!c || !c.setRoomPure || !(state.callSnap && state.callSnap.inCall)) return;
    const paused = on ? pauseForPure() : false;
    c.setRoomPure(on, paused);
    if (c.reportEvent) c.reportEvent({ ev: 'pure', detail: (on ? 'on' : 'off') + (paused ? ' paused' : '') });
  }
  // Everyone in the room (in the call or not) is told who switched it, and whether that paused
  // the movie; the state as found on (re)connect is applied silently.
  function notePureSwitch(snap) {
    const rp = snap && snap.roomPure;
    if (!rp) return;
    const was = state.call.pureSeen;
    state.call.pureSeen = rp.on;
    if (was === undefined || was === rp.on || !rp.live || !rp.by) return;
    notice(
      rp.on
        ? rp.by + ' switched the call to pure call' + (rp.paused ? ' and paused the movie' : '')
        : rp.by + ' ended pure call',
      null,
      'crop_free'
    );
  }
  // Who joins and leaves the call: a pop-up for everyone in the room, in the call or not (user,
  // 12-10). The roster as first found (a page load, another group) is taken silently. A leave waits,
  // and whoever is back by then never went: LEAVE_SURE_MS for someone who left the roster outright
  // (Leave, or a reload, which joins again in seconds), DROP_SURE_MS for someone the server held as
  // dropped first (grace) -- one viewer's dropped sockets came back 6-72 s after that, mostly 17-40
  // (11-18..12-10), with the call itself up all along. In the call, a leave also waits while our
  // own link to them is still connected; a restarted server rebuilds the call one resume at a time.
  const LEAVE_SURE_MS = 10000,
    DROP_SURE_MS = 45000;
  function linkedTo(user) {
    const c = window.__wpCall,
      snap = c && c.snapshot ? c.snapshot() : null;
    for (const id in (snap && snap.inCall && snap.peers) || {})
      if (own(snap.peers, id) && snap.peers[id].user === user && snap.peers[id].state === 'connected') return true;
    return false;
  }
  function noteRoster(snap) {
    const ro = snap && snap.roster;
    if (!ro || !ro.seq) return; // no roster from the server yet
    const R = state.call.roster,
      group = state.groupId || '',
      now = callRoster(snap.members, snap.id, state.user),
      held = dict();
    let i;
    for (i = 0; i < (snap.members || []).length; i++) {
      const m = snap.members[i];
      if (m && m.user && m.grace) held[m.user] = true;
    }
    if (!R || R.group !== group) {
      if (R) for (const g in R.gone) if (own(R.gone, g)) clearTimeout(R.gone[g]);
      state.call.roster = {
        group: group,
        seq: ro.seq,
        seen: rosterStep(dict(), now, false).seen,
        held: held,
        gone: dict()
      };
      return;
    }
    if (ro.seq === R.seq) return; // the same roster (a render for something else)
    R.seq = ro.seq;
    const step = rosterStep(R.seen, now, ro.live);
    let others = 0,
      k;
    for (k in now) if (own(now, k)) others++;
    step.joined.forEach(function (u, i) {
      if (R.gone[u]) {
        clearTimeout(R.gone[u]); // back in time: never gone
        delete R.gone[u];
        return;
      }
      // the first one into an empty call (as this viewer, outside it, sees it) started it
      const started = i === 0 && !snap.inCall && others === step.joined.length;
      notice(now[u] + (started ? ' started a call' : ' joined the call'), 'callwho:' + u, 'call');
    });
    step.left.forEach(function (u) {
      const name = R.seen[u],
        wait = R.held[u] ? DROP_SURE_MS : LEAVE_SURE_MS;
      function sure() {
        if (state.call.roster !== R) return;
        if (linkedTo(u)) {
          R.gone[u] = setTimeout(sure, LEAVE_SURE_MS); // still talking to us: not gone yet
          return;
        }
        delete R.gone[u];
        notice(name + ' left the call', 'callwho:' + u, 'call_end');
      }
      clearTimeout(R.gone[u]);
      R.gone[u] = setTimeout(sure, wait);
    });
    for (k in held) if (own(held, k)) R.held[k] = true;
    for (k in now) if (own(now, k) && !held[k]) delete R.held[k];
    R.seen = step.seen;
  }
  // A boosted voice the boost check gave back to its element (call.js boostCheck): say so once.
  function noteSoundFallback(snap) {
    const names = [];
    for (const id in (snap && snap.peers) || {})
      if (own(snap.peers, id) && snap.peers[id].soundFallback)
        names.push(snap.peers[id].name || snap.peers[id].user || '?');
    const key = names.sort().join(',');
    if (key === (state.call.soundFallback || '')) return;
    const fresh =
      key &&
      names.some(function (n) {
        return (',' + (state.call.soundFallback || '') + ',').indexOf(',' + n + ',') < 0;
      });
    state.call.soundFallback = key;
    if (fresh)
      notice(
        names.join(', ') +
          ' stopped playing above 100%, so they play at 100% for now. Click anywhere to try the boost again.',
        null,
        'volume_up'
      );
  }
  function noteMicGone(snap) {
    const gone = !!(snap && snap.local && snap.local.micGone);
    if (gone === !!state.call.micGone) return;
    state.call.micGone = gone;
    if (gone || snap.inCall)
      notice(
        gone ? 'Your mic stopped: nobody can hear you. Trying to get it back…' : 'Your mic is back',
        null,
        gone ? 'mic_off' : 'mic'
      );
  }
  function pauseForPure() {
    const v = movieVideo();
    if (!moviePlaying(v)) return false;
    const fs = document.fullscreenElement;
    if (fs && fs !== document.documentElement && document.exitFullscreen)
      document.exitFullscreen().then(null, function () {});
    try {
      host().pause();
    } catch (e) {}
    return true;
  }

  // ---- call photos: the shutter on a tile, the saved file, the pop-ups ----
  const PHOTO_REASONS = {
    off: 'they have call photos off',
    'not-everyone': 'not everyone in the call has photos on',
    'camera-off': 'their camera is off',
    busy: 'their camera is busy',
    'slow-down': 'one at a time',
    timeout: 'no answer',
    gone: 'they left the call',
    failed: "their camera couldn't take it"
  };
  function shootTile(t) {
    const c = window.__wpCall;
    if (!c || !c.takePhoto || t.shot.disabled) return;
    t.el.classList.remove('wp-tile--flash');
    void t.el.offsetWidth;
    t.el.classList.add('wp-tile--flash');
    setTimeout(function () {
      t.el.classList.remove('wp-tile--flash');
    }, 450);
    const who = t.label.textContent || 'them';
    c.takePhoto(t.key).then(
      function (shot) {
        const name = shot.name || who,
          url = savePhoto(shot.blob, photoFileName(name, new Date()));
        photoCard(url, 'Photo of ' + name + ' saved', shot.w + '×' + shot.h);
        callNotify('Photo of ' + name + ' saved (' + shot.w + '×' + shot.h + ')', 'photo_camera');
      },
      function (e) {
        callNotify(
          "Couldn't take a photo of " +
            who +
            ' — ' +
            (PHOTO_REASONS[e && e.reason] || (e && e.reason) || 'it failed') +
            '.',
          'photo_camera'
        );
      }
    );
  }
  // Someone took a photo of me: I see what they got (the subject always knows).
  function onPhotoEvent(ev) {
    if (!ev || ev.kind !== 'of-me' || !ev.blob) return;
    photoCard(keepUrl(URL.createObjectURL(ev.blob)), ev.by + ' took a photo of you', ev.w + '×' + ev.h);
    callNotify(ev.by + ' took a photo of you', 'photo_camera');
  }
  // blob: URLs of this session's photos, newest last; the oldest are released past a dozen.
  function keepUrl(url) {
    state.call.shotUrls = state.call.shotUrls || [];
    state.call.shotUrls.push(url);
    while (state.call.shotUrls.length > 12) URL.revokeObjectURL(state.call.shotUrls.shift());
    return url;
  }
  function savePhoto(blob, filename) {
    const url = keepUrl(URL.createObjectURL(blob)),
      a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return url;
  }
  function photoCard(url, text, sub) {
    let box = state.call.shotBox;
    if (!box) {
      box = state.call.shotBox = document.createElement('div');
      box.className = 'wp-shots wp-dark';
      box.setAttribute('aria-live', 'polite');
      document.body.appendChild(box);
    }
    const card = document.createElement('div'),
      img = document.createElement('img'),
      txt = document.createElement('div');
    card.className = 'wp-shot';
    img.src = url;
    img.alt = text;
    img.title = 'Open the photo';
    img.addEventListener('click', function () {
      window.open(url, '_blank');
    });
    txt.className = 'wp-shot-text';
    txt.textContent = text;
    const s2 = document.createElement('div');
    s2.className = 'wp-shot-sub';
    s2.textContent = sub || '';
    txt.appendChild(s2);
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'wp-shot-x';
    x.setAttribute('data-wp-icon', 'close');
    x.setAttribute('aria-label', 'Dismiss');
    x.addEventListener('click', function () {
      card.remove();
    });
    card.appendChild(img);
    card.appendChild(txt);
    card.appendChild(x);
    box.appendChild(card);
    while (box.children.length > 3) box.removeChild(box.firstChild);
    setTimeout(function () {
      card.remove();
    }, 8000);
  }

  function renderCallQuality() {
    const snap = state.callSnap,
      p = state.panel;
    if (!snap || !snap.caps) return;
    fillSelect(callEl(p, 'cap-up-v'), VIDEO_TIERS, VIDEO_LABELS, snap.caps.up.v);
    fillSelect(callEl(p, 'cap-up-a'), AUDIO_TIERS, AUDIO_LABELS, snap.caps.up.a);
    fillSelect(callEl(p, 'cap-down-v'), VIDEO_TIERS, VIDEO_LABELS, snap.caps.down.v);
    fillSelect(callEl(p, 'cap-down-a'), AUDIO_TIERS, AUDIO_LABELS, snap.caps.down.a);
    const pr = callEl(p, 'prio');
    if (pr && snap.prio && pr.value !== snap.prio) pr.value = snap.prio;
  }
  O.meter = null;
  // Level meter on one mic track (the call's raw mic, or the pre-join test); restarted when
  // that track changes (a device or processing switch swaps it).
  function startMicMeter(t) {
    stopMicMeter();
    if (!t || !window.AudioContext) return;
    try {
      const ac = new AudioContext(),
        an = ac.createAnalyser();
      an.fftSize = 512;
      ac.createMediaStreamSource(new MediaStream([t])).connect(an);
      const buf = new Float32Array(an.fftSize),
        bar = callEl(state.panel, 'callmeter');
      O.meter = { ac: ac, raf: 0, track: t };
      const step = function () {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        // a scale, not a width: the compositor moves it, no layout every frame
        bar.style.transform = 'scaleX(' + Math.min(1, Math.round(Math.sqrt(sum / buf.length) * 400) / 100) + ')';
        O.meter.raf = requestAnimationFrame(step);
      };
      step();
      ac.resume().then(null, function () {});
    } catch (e) {
      O.meter = null;
    }
  }
  function stopMicMeter() {
    if (!O.meter) return;
    try {
      cancelAnimationFrame(O.meter.raf);
      O.meter.ac.close();
    } catch (e) {}
    O.meter = null;
    const bar = callEl(state.panel, 'callmeter');
    if (bar) bar.style.transform = 'scaleX(0)';
  }

  // ---- devices, the pre-join mic test, per-person volume ----
  function stored(k, def) {
    return prefGet(k, def);
  }
  function devState() {
    const l = state.callSnap && state.callSnap.local;
    if (l && l.dev) return { dev: l.dev, miss: l.devMiss, proc: l.proc, canSink: l.canSink };
    return {
      dev: { mic: stored('wp_dev_mic', ''), cam: stored('wp_dev_cam', ''), spk: stored('wp_dev_spk', '') },
      miss: {},
      canSink: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
      proc: {
        ns: stored('wp_mic_ns', '1') !== '0',
        agc: stored('wp_mic_agc', '1') !== '0',
        ec: stored('wp_mic_ec', '1') !== '0'
      }
    };
  }
  function refreshDevices() {
    const C = window.__wpCall;
    const p =
      C && C.listDevices
        ? C.listDevices()
        : navigator.mediaDevices && navigator.mediaDevices.enumerateDevices
          ? navigator.mediaDevices.enumerateDevices().then(function (ds) {
              const o = { mic: [], cam: [], spk: [], labeled: false };
              ds.forEach(function (d) {
                const k = { audioinput: 'mic', videoinput: 'cam', audiooutput: 'spk' }[d.kind];
                if (k && d.deviceId) {
                  o[k].push({ id: d.deviceId, label: d.label || '' });
                  if (d.label) o.labeled = true;
                }
              });
              return o;
            })
          : Promise.resolve({ mic: [], cam: [], spk: [], labeled: false });
    return p.then(
      function (d) {
        state.call.devices = d;
        renderSettings();
      },
      function () {}
    );
  }
  const DEV_NAMES = { mic: 'Microphone', cam: 'Camera', spk: 'Speaker' };
  // Options rebuilt only when the list changed, and never while the <select> has focus: replacing
  // the options closes an open dropdown under the user (the first click after opening Settings,
  // while enumerateDevices was still answering). The blur/change handlers re-render.
  // "System default" first; a chosen device that's gone stays listed as missing.
  function fillDevices(sel, kind, list, cur) {
    const ids = list.filter(function (d) {
      return d.id !== 'default' && d.id !== 'communications';
    });
    const sig =
      kind +
      '|' +
      cur +
      '|' +
      ids
        .map(function (d) {
          return d.id + ':' + d.label;
        })
        .join(',');
    if (sel.getAttribute('data-sig') !== sig && (document.activeElement !== sel || !sel.options.length)) {
      sel.setAttribute('data-sig', sig);
      sel.textContent = '';
      const add = function (v, text) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = text;
        sel.appendChild(o);
      };
      add('', 'System default');
      ids.forEach(function (d, i) {
        add(d.id, d.label || DEV_NAMES[kind] + ' ' + (i + 1));
      });
      if (
        cur &&
        !ids.some(function (d) {
          return d.id === cur;
        })
      )
        add(cur, '(chosen device — not connected)');
    }
    if (document.activeElement !== sel) sel.value = cur || '';
  }
  function renderDevices(s, inCall) {
    const d = state.call.devices || { mic: [], cam: [], spk: [], labeled: false },
      st = devState();
    fillDevices(s.querySelector('[data-wp="devmic"]'), 'mic', d.mic, st.dev.mic);
    fillDevices(s.querySelector('[data-wp="devcam"]'), 'cam', d.cam, st.dev.cam);
    fillDevices(s.querySelector('[data-wp="devspk"]'), 'spk', d.spk, st.dev.spk);
    s.querySelector('[data-wp="spksec"]').style.display = st.canSink ? '' : 'none';
    const note = function (name, text) {
      const el = s.querySelector('[data-wp="' + name + '"]');
      el.textContent = text;
      el.style.display = text ? '' : 'none';
    };
    note('micnote', st.miss && st.miss.mic ? 'Chosen microphone not found — using the system default.' : '');
    note('camnote', st.miss && st.miss.cam ? 'Chosen camera not found — using the system default.' : '');
    note('spknote', st.miss && st.miss.spk ? 'Chosen speaker not available — using the system default.' : '');
    note(
      'devnote',
      d.labeled ? '' : 'Device names appear once the microphone is allowed (Test mic, or join the call).'
    );
    ['ns', 'ec', 'agc'].forEach(function (k) {
      s.querySelector('[data-wp="proc' + k + '"]').checked = !!st.proc[k];
    });
    const mt = s.querySelector('[data-wp="mictest"]');
    mt.style.display = inCall ? 'none' : '';
    mt.textContent = state.micTest ? 'Stop test' : 'Test mic';
    mt.classList.toggle('wp-cb--on', !!state.micTest);
  }
  // Rows keyed by person, updated in place (this runs ~1/s in a call; a rebuild would make a
  // slider jump while it's dragged).
  function renderPeople(s, inCall) {
    const box = s.querySelector('[data-wp="people"]'),
      snap = state.callSnap,
      seen = dict();
    if (inCall && snap) {
      for (const id in snap.peers) {
        if (!own(snap.peers, id)) continue;
        const pr = snap.peers[id],
          user = pr.user || id;
        if (seen[user]) continue;
        seen[user] = true;
        let row = box.querySelector('[data-user="' + (window.CSS && CSS.escape ? CSS.escape(user) : user) + '"]');
        if (!row) {
          row = document.createElement('div');
          row.className = 'wp-person';
          row.setAttribute('data-user', user);
          const nm = document.createElement('span');
          nm.className = 'wp-person-name';
          const sl = document.createElement('input');
          sl.type = 'range';
          sl.min = '0';
          sl.max = '200';
          sl.step = '1';
          sl.setAttribute('aria-label', 'Volume');
          const pc = document.createElement('span');
          pc.className = 'wp-person-pct';
          const mb = document.createElement('button');
          mb.type = 'button';
          mb.className = 'wp-cb wp-person-mute';
          const pk = document.createElement('select');
          pk.className = 'wp-set-sel wp-person-pick';
          pk.setAttribute('aria-label', 'Camera');
          [
            ['', 'Auto'],
            ['pin', 'Pin'],
            ['hide', 'Hide']
          ].forEach(function (o) {
            const op = document.createElement('option');
            op.value = o[0];
            op.textContent = o[1];
            pk.appendChild(op);
          });
          pk.title =
            'Camera: Auto = rotates in when they talk; Pin = always shown; Hide = never shown (voice still plays)';
          row.appendChild(nm);
          row.appendChild(sl);
          row.appendChild(pc);
          row.appendChild(mb);
          row.appendChild(pk);
          box.appendChild(row);
        }
        row.querySelector('.wp-person-name').textContent = pr.name || user;
        const slider = row.querySelector('input'),
          v = String(Math.round((pr.vol === undefined ? 1 : pr.vol) * 100));
        if (document.activeElement !== slider && slider.value !== v) slider.value = v;
        const shown = (document.activeElement === slider ? slider.value : v) + '%';
        slider.title = 'Volume ' + shown + ' (only for you; past 100% boosts their voice)';
        const pcEl = row.querySelector('.wp-person-pct');
        if (pcEl && pcEl.textContent !== shown) pcEl.textContent = shown;
        const pks = row.querySelector('.wp-person-pick'),
          pv = camPicks()[user] || '';
        if (document.activeElement !== pks && pks.value !== pv) pks.value = pv;
        const mute = row.querySelector('.wp-person-mute');
        setIcon(mute, pr.localMute ? 'volume_off' : 'volume_up');
        mute.title = pr.localMute ? 'Unmute (only for you)' : 'Mute (only for you)';
        mute.setAttribute('aria-pressed', pr.localMute ? 'true' : 'false');
      }
    }
    [].slice.call(box.children).forEach(function (r) {
      if (!seen[r.getAttribute('data-user')]) r.remove();
    });
    // alone in the call there is nobody to list: no heading over nothing
    s.querySelector('[data-wp="peoplesec"]').style.display = box.children.length ? '' : 'none';
  }
  function startMicTest() {
    const C = window.__wpCall;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    const c = C && C.micConstraints ? C.micConstraints() : true;
    const gen = (state.call.micTestGen = (state.call.micTestGen || 0) + 1);
    navigator.mediaDevices
      .getUserMedia({ audio: c })
      .then(null, function () {
        return navigator.mediaDevices.getUserMedia({ audio: true }); // chosen mic gone: default
      })
      .then(
        function (st) {
          // stopped (settings closed, Join, a newer test) while the browser asked: never hold the mic twice
          if (gen !== state.call.micTestGen) {
            st.getTracks().forEach(function (t) {
              try {
                t.stop();
              } catch (e) {}
            });
            return;
          }
          stopMicTest();
          state.micTest = st;
          refreshDevices(); // names appear now
          renderSettings();
        },
        function () {
          callNotify("Couldn't open the microphone for a test (permission?).");
        }
      );
  }
  // Released on stop, when settings close, on join (never hold the mic twice) and on group leave.
  function stopMicTest() {
    state.call.micTestGen = (state.call.micTestGen || 0) + 1; // a test still being asked won't land
    if (!state.micTest) return;
    state.micTest.getTracks().forEach(function (t) {
      try {
        t.stop();
      } catch (e) {}
    });
    state.micTest = null;
    if (O.meter && !(state.callSnap && state.callSnap.inCall)) stopMicMeter();
  }

  // The dock's buttons for this snapshot. Every toggle gets a real boolean:
  // classList.toggle(name, undefined) FLIPS the class instead of setting it.
  function renderDock(snap) {
    const d = state.dock,
      p = state.panel;
    if (!d) return;
    const view = callButtonView(snap),
      inCall = !!(snap && snap.inCall);
    const btn = callEl(p, 'callbtn');
    btn.hidden = view.state === 'hidden' || inCall;
    btn.dataset.state = view.state;
    if (btn.textContent !== view.text) btn.textContent = view.text; // (its phone icon: data-wp-icon)
    btn.title =
      view.state === 'idle'
        ? 'Start a call — voice or video'
        : view.state === 'live'
          ? view.title + ' — voice or video'
          : view.title;
    btn.setAttribute('aria-label', btn.title || 'Call');
    btn.disabled = !!view.disabled;
    callEl(p, 'dkcall').hidden = !inCall;
    // the call segment (and its separator) only exist once call.js is there
    const noCall = view.state === 'hidden' && !inCall;
    callEl(p, 'callseg').hidden = noCall;
    callEl(p, 'sepcall').hidden = noCall;
    if (inCall || view.disabled) toggleCallMenu(false);
    const menu = callEl(p, 'callmenu');
    if (!menu.hidden) {
      callEl(p, 'callbtnvoice').textContent = view.state === 'live' ? 'Join with voice only' : 'Voice only';
      callEl(p, 'callbtncam').textContent = view.state === 'live' ? 'Join with video' : 'Video';
    }
    // Voice-only people's chips, keyed by peer id and updated in place (this runs on every level
    // change while anyone talks): kept in peer order ahead of the .wp-more chips.
    const chips = callEl(p, 'callchips'),
      voiceHave = dict();
    let prevChip = null;
    [].slice.call(chips.children).forEach(function (c) {
      if (c.classList.contains('wp-more')) return;
      const pid = c.getAttribute('data-peer');
      if (pid != null && !voiceHave[pid]) voiceHave[pid] = c;
      else c.remove();
    });
    if (inCall) {
      const eff = currentLayout();
      let id;
      for (id in snap.peers) {
        if (!own(snap.peers, id)) continue;
        const vp = snap.peers[id];
        if (vp.remoteCam) continue;
        // voice-only people (names via textContent)
        let chip = voiceHave[id];
        if (chip) delete voiceHave[id];
        else {
          chip = document.createElement('span');
          chip.setAttribute('data-peer', id);
        }
        const chipCls =
          'wp-call-chip' +
          (vp.level > 0.05 ? ' wp-speaking' : '') +
          (vp.state !== 'connected' ? ' wp-call-chip--wait' : '');
        if (chip.className !== chipCls) chip.className = chipCls;
        const chipName = vp.name || vp.user || 'guest';
        if (chip.textContent !== chipName) chip.textContent = chipName;
        setIcon(chip, vp.remoteMic ? '' : 'mic_off', true);
        const slot = prevChip ? prevChip.nextSibling : chips.firstChild;
        if (chip !== slot) chips.insertBefore(chip, slot);
        prevChip = chip;
      }
      const mic = callEl(p, 'callmic'),
        cam = callEl(p, 'callcam');
      setIcon(mic, snap.local.mic ? 'mic' : 'mic_off');
      mic.setAttribute('aria-pressed', snap.local.mic ? 'false' : 'true');
      mic.title = snap.local.mic ? 'Mute' : 'Unmute';
      cam.classList.toggle('wp-cb--on', !!snap.local.cam);
      setIcon(cam, snap.local.cam ? 'videocam' : 'videocam_off');
      cam.title = snap.local.cam ? 'Turn camera off' : 'Turn camera on';
      const pureOn = !!eff.pure,
        pb = callEl(p, 'callpure');
      pb.classList.toggle('wp-cb--on', pureOn);
      pb.setAttribute('aria-pressed', pureOn ? 'true' : 'false');
      pb.title = pureOn
        ? 'End pure call (for everyone)'
        : "Pure call for everyone: the call fills the screen (pauses what's playing)";
      const popOn = !!popWin(),
        ob = callEl(p, 'callpop');
      ob.classList.toggle('wp-cb--on', popOn);
      ob.setAttribute('aria-pressed', popOn ? 'true' : 'false');
      ob.title = popOn ? 'Bring the video back to this tab' : 'Video in a new tab (drag it to another screen)';
    }
    for (const gone in voiceHave) voiceHave[gone].remove(); // left the call, turned a camera on, or we left
    callEl(p, 'callaudio').style.display = snap && snap.audioBlocked ? '' : 'none';
    callEl(p, 'callnote').textContent = snap && snap.pressure >= 2 ? 'Saving bandwidth for the movie' : '';
    renderDockLook(); // "Enable call audio" holds it open
    // the dock grows while you're in a call: keep it on screen (and its corner) as it does
    if (d.offsetWidth !== state.dockW) placeDock();
  }

  // After a reload mid-call: call.js says (once, when the room is known) whether this tab left a
  // call in this room moments ago; if so join again the same way (camera on/off).
  function maybeRejoin(snap) {
    const c = window.__wpCall;
    if (!c || !c.takeRejoin || !snap || snap.inCall) return;
    const plan = c.takeRejoin();
    if (!plan) return;
    setTimeout(function () {
      if (c.reportEvent) c.reportEvent({ ev: 'rejoin', method: plan.cam ? 'video' : 'voice' });
      joinCall(plan.cam).then(function (ok) {
        if (ok) callNotify('Rejoined the call after the page reloaded.');
      });
    }, 0);
  }
  // Video plainly arriving (track unmuted, frames decoding). Telemetry for "the roster says
  // camera off but its picture is arriving" (one candidate for 2026-10-05 22:25, no cameras on screen).
  function videoArriving(pr) {
    return !!(pr && pr.flowing && pr.inTier && pr.inTier.fps > 0);
  }
  // ---- camera watchdog: a tile that should be showing a live picture, but isn't ----
  // Every POLL_MS in a call: each remote tile with a live camera is checked on screen (attached,
  // visible, inside the window, playing, frames advancing). Two bad checks in a row heal it
  // (re-render, re-place its window, re-attach the stream) and report what was wrong, so the
  // cause shows up in telemetry instead of as "toggle your camera".
  function checkTiles() {
    // fresh: the cached snapshot only refreshes on an emit, and inbound stats (inTier) don't emit
    const C = window.__wpCall,
      snap = C && C.snapshot && state.callSnap ? C.snapshot() : state.callSnap;
    // the video tab closed without a pagehide: the tiles come home
    const hadPop = !!state.call.pop,
      popW = popWin();
    if (hadPop && !popW) relayout();
    // the pictures are in the video tab while it's open: judged while THAT is in sight
    if (!snap || !snap.inCall || (popW ? popW.document : document).hidden) {
      state.call.tileBad = {};
      return;
    }
    state.call.tileBad = state.call.tileBad || {};
    const stale = syncPip();
    if (stale.length) {
      for (let si = 0; si < stale.length; si++) reportTileHeal(stale[si], ['pip-stale'], Date.now());
      relayout();
    }
    const lay = currentLayout(),
      heal = [],
      seen = {},
      nowMs = Date.now(),
      floatMode = lay.videoMode === 'float' || lay.pure || !!popW;
    renderStageNote();
    // pure call and no video tab: every camera shown belongs on the stage. 2026-12-10, after a closed
    // video tab, they were at the side instead (never reproduced): say where one is, and lay out again.
    if (lay.pure && !popW) {
      for (const sk in state.call.callTiles) {
        if (!own(state.call.callTiles, sk) || sk === SELF || state.call.callTiles[sk].pip) continue;
        const sp = state.call.callTiles[sk].el.parentNode;
        if (sp && sp === state.call.stage) continue;
        reportTileHeal(sk, ['off-stage:' + (!sp ? 'none' : sp.getAttribute('data-wp') || sp.className || '?')], nowMs);
        relayout();
        break;
      }
    }
    for (const id in snap.peers) {
      if (!own(snap.peers, id)) continue;
      const pr = snap.peers[id];
      if (!pr.remoteCam && videoArriving(pr)) reportTileHeal(id, ['roster-cam'], nowMs);
      if (!pr.hasVideo || pr.state !== 'connected' || !(pr.inTier && pr.inTier.fps > 0)) continue;
      const t = state.call.callTiles && state.call.callTiles[id];
      if (!t) continue; // outside this viewer's rotation: by choice
      if (t.pip) continue;
      // in the sidebar a tile with no box on screen is tucked away on purpose (column closed);
      // a floating window is never hidden except for picture-in-picture
      if (!floatMode && !(t.el.isConnected && t.el.getClientRects().length)) continue;
      seen[id] = true;
      const v = t.video,
        r = t.el.getBoundingClientRect(),
        bx = state.boxes && state.boxes[id],
        tw = t.el.ownerDocument.defaultView || window;
      const frames = t.frames,
        prev = state.call.tileBad[id] || { frames: null, n: 0 };
      const flags = tileTrouble({
        connected: t.el.isConnected,
        hidden: !!(bx && bx.el.classList.contains('wp-box--hidden')) || !t.el.getClientRects().length,
        w: r.width,
        h: r.height,
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        vw: tw.innerWidth,
        vh: tw.innerHeight,
        srcOk: v.srcObject === pr.stream,
        paused: v.paused,
        frames: frames,
        lastFrames: prev.frames
      });
      const n = flags.length ? prev.n + 1 : 0;
      state.call.tileBad[id] = { frames: frames, n: n };
      if (n >= 2) {
        heal.push(id);
        reportTileHeal(id, flags, nowMs);
        state.call.tileBad[id].n = 0;
      }
      if (!t.rvfc) armFrames(t); // it counted a frame since the last check: next one
    }
    for (const k in state.call.tileBad)
      if (state.call.tileBad.hasOwnProperty(k) && !seen[k]) delete state.call.tileBad[k];
    if (!heal.length) return;
    relayout();
    for (let j = 0; j < heal.length; j++) {
      const ht = state.call.callTiles[heal[j]],
        hb = state.boxes && state.boxes[heal[j]];
      if (!ht) continue;
      if (hb) hb.place();
      reattach(ht.video);
      armFrames(ht);
    }
  }
  // The browser's own picture-in-picture element is the truth; t.pip only mirrors it from the
  // enter/leave events. A missed leave left t.pip stuck true: the tile's window stayed hidden
  // and never re-homed while its "size" read as full screen (top tier still sent) — "no cameras
  // on screen" with healthy stats until the other person toggled their camera (2026-10-05 22:25,
  // right after a pop-out). Returns the keys that were wrong.
  function syncPip() {
    const real = document.pictureInPictureElement || null,
      fixed = [];
    for (const k in state.call.callTiles) {
      if (!state.call.callTiles.hasOwnProperty(k)) continue;
      const t = state.call.callTiles[k],
        is = !!real && t.video === real;
      if (!!t.pip !== is) {
        t.pip = is;
        fixed.push(k);
      }
    }
    return fixed;
  }
  function reportTileHeal(id, flags, nowMs) {
    state.call.tileHealAt = state.call.tileHealAt || {};
    const key = id + ':' + flags.join(',');
    if (state.call.tileHealAt[key] && nowMs - state.call.tileHealAt[key] < 60000) return;
    state.call.tileHealAt[key] = nowMs;
    const C = window.__wpCall;
    if (C && C.reportEvent) {
      const vis = document.fullscreenElement ? ' fs=' + (document.fullscreenElement.tagName || '?').toLowerCase() : '';
      C.reportEvent({
        ev: 'tile-heal',
        detail: flags.join(',') + vis + ' view=' + layoutPrefs().view + '/' + currentLayout().videoMode
      });
    }
  }
  function renderCall(snap) {
    state.callSnap = snap;
    notePureSwitch(snap);
    noteRoster(snap);
    noteMicGone(snap);
    noteSoundFallback(snap);
    maybeRejoin(snap);
    const p = state.panel;
    if (!p) return;
    const fly = flyFrom(snap && snap.inCall ? camPlace() : '');
    applyLayout(); // moves the call area first, so everything below renders in place
    renderDock(snap);
    p.classList.toggle('wp-in-call', !!(snap && snap.inCall));
    state.call.callTiles = state.call.callTiles || {};
    state.boxes = state.boxes || {};
    const grid = callEl(p, 'callgrid'),
      area = callEl(p, 'call');
    let id;
    if (!snap || !snap.inCall) {
      closePop();
      document.body.classList.remove('wp-callpop');
      dropAllTiles();
      state.call.camRot = null;
      state.camSpot = null;
      state.call.camExtra = [];
      state.call.camMoreOpen = false;
      renderMoreChips(snap);
      area.classList.remove('wp-has-video');
      stopMicMeter();
      return;
    }
    const eff = currentLayout(),
      prefs = layoutPrefs(),
      floatMode = eff.videoMode === 'float';
    const now = Date.now();
    // in the video tab (popOut): every picture goes to its stage, and this page's stays hidden
    const popW = popWin();
    document.body.classList.toggle('wp-callpop', !!popW);
    const pipFixed = syncPip();
    for (let pf = 0; pf < pipFixed.length; pf++) reportTileHeal(pipFixed[pf], ['pip-stale'], now);
    // tiles: the people in this viewer's rotation (see rotateCams; a paused or still-connecting
    // camera shows a note), then you. In Speaker view the large one comes first.
    const cams = [];
    for (id in snap.peers) {
      if (!own(snap.peers, id) || !snap.peers[id].remoteCam) continue;
      const cp = snap.peers[id];
      cams.push({ id: id, user: cp.user || cp.name || id, speaking: cp.level > 0.05 });
    }
    const speaker = prefs.view === 'speaker';
    const wasExtra = state.call.camExtra || [];
    const rot = rotateCams(
      cams,
      { max: prefs.camMax, pick: prefs.pick, spot: state.camSpot, speaker: speaker },
      state.call.camRot,
      now
    );
    state.call.camRot = rot.st;
    state.call.camExtra = rot.extra;
    let order = rot.shown.slice();
    if (rot.large) {
      order.splice(order.indexOf(rot.large), 1);
      order.unshift(rot.large);
    }
    const mine = !!(snap.local.cam && snap.local.stream && prefs.self);
    for (id in state.call.callTiles) {
      if (state.call.callTiles.hasOwnProperty(id) && (id === SELF ? !mine : order.indexOf(id) === -1)) dropTile(id);
    }
    for (let i = 0; i < order.length; i++) {
      const pr = snap.peers[order[i]];
      let t = state.call.callTiles[order[i]];
      if (!t) {
        t = state.call.callTiles[order[i]] = makeTile(order[i], false);
        t.shownAt = wasExtra.indexOf(order[i]) !== -1 ? now : 0;
      }
      t.user = pr.user || pr.name || null;
      setText(t.label, pr.name || pr.user || 'guest');
      setIcon(t.label, pr.remoteMic ? '' : 'mic_off'); // muted; before the name, where a long one can't cut it off
      attachStream(t.video, pr.stream);
      // a camera that just rotated IN (it wasn't being sent) takes a moment to start again: no alarm
      const showing = pr.hasVideo;
      const note = linkNote(pr, now - t.shownAt);
      setText(t.note, note.text);
      t.el.classList.toggle('wp-tile--weak', note.over);
      const who = t.user || order[i],
        pinned = prefs.pick[who] === 'pin';
      t.pin.setAttribute('aria-pressed', pinned ? 'true' : 'false');
      setTitle(t.pin, pinned ? 'Unpin' : 'Pin (always show this camera)');
      const deg = String(camTurn(who) || '');
      if ((t.el.getAttribute('data-turn') || '') !== deg) {
        if (deg) t.el.setAttribute('data-turn', deg);
        else t.el.removeAttribute('data-turn');
      }
      t.spot.hidden = !speaker;
      const spotOn = !!state.camSpot && state.camSpot === who;
      setIcon(t.spot, spotOn ? 'close_fullscreen' : 'open_in_full');
      setTitle(t.spot, spotOn ? 'Back to whoever is talking' : 'Keep this camera large');
      t.el.classList.toggle('wp-tile--large', order[i] === rot.large);
      t.el.classList.toggle('wp-tile--quiet', !showing && !note.over);
      t.el.classList.toggle('wp-speaking', pr.level > 0.05);
      t.shot.hidden = !(snap.photos && snap.photos.allOn && showing);
      t.shot.disabled = !!pr.shooting;
    }
    if (mine) {
      let st = state.call.callTiles[SELF];
      if (!st) st = state.call.callTiles[SELF] = makeTile(SELF, true);
      setText(st.label, 'You');
      attachStream(st.video, snap.local.stream);
      order.push(SELF);
    }
    if (state.call.callTiles[SELF]) state.call.callTiles[SELF].el.classList.remove('wp-tile--large');
    // homes: Speaker view = one grid (the column, or one window when Floating); Everyone = a
    // window each (Floating) or a section each in the column (Sidebar)
    const slot = slotEl();
    let n = 0,
      spk = speaker && order.length > 0;
    const staged = eff.pure || !!popW || !!slot;
    if (!(spk && floatMode) || staged) dropBox(SPK);
    let stg = null; // (the stage they are on, where they are on one)
    if (staged) {
      // the stage (this page's, the video tab's, or the room's slot): every camera in it (rects from
      // stageRects), you as a corner inset
      stg = popW ? state.call.popStage : slot ? ensureSlotStage(slot) : ensureStage();
      const vis = [];
      for (let i = 0; i < order.length; i++) {
        const pk = order[i],
          pt = state.call.callTiles[pk];
        dropBox(pk);
        pt.el.classList.toggle('wp-tile--pip', !!pt.pip);
        if (pk !== SELF && !pt.pip) vis.push(pk);
      }
      const rects = stageRects(
        vis.length,
        popW ? popW.innerWidth : stg.clientWidth,
        popW ? popW.innerHeight : stg.clientHeight,
        speaker && vis.length > 1
      );
      let moved = false;
      for (let i = 0; i < vis.length; i++) {
        const vt = state.call.callTiles[vis[i]];
        homeTile(vt, stg); // positioned absolutely: DOM order doesn't matter
        vt.el.classList.add('wp-tile--staged');
        if (stagePlace(vt, rects[i], popW)) moved = true;
      }
      const selfT = state.call.callTiles[SELF];
      if (selfT) {
        homeTile(selfT, stg);
        if (!popW) unstage(selfT);
        else if (stagePlace(selfT, null, popW)) moved = true;
      }
      const arr = popW && stg.querySelector('[data-wp="poparrange"]');
      if (arr) arr.hidden = !moved;
      renderStagePeople(stg, snap, cams.length === 0);
      if (!popW) renderStageNote();
      spk = false;
      order = []; // nothing for the column or the windows
    } else {
      for (const uk in state.call.callTiles)
        if (state.call.callTiles.hasOwnProperty(uk)) unstage(state.call.callTiles[uk]);
      renderStagePeople(state.call.stage, snap, false);
    }
    if (state.call.slotStage && stg !== state.call.slotStage) renderStagePeople(state.call.slotStage, snap, false);
    if (spk) {
      let home = grid,
        sb = null;
      if (floatMode) {
        sb = speakerBox();
        home = sb.inner;
      }
      for (let i = 0; i < order.length; i++) {
        const sk = order[i],
          stt = state.call.callTiles[sk];
        dropBox(sk);
        stt.el.classList.toggle('wp-tile--pip', !!stt.pip);
        let bef = null;
        for (let jj = i + 1; jj < order.length; jj++) {
          const nx = state.call.callTiles[order[jj]];
          if (nx && nx.el.parentNode === home) {
            bef = nx.el;
            break;
          }
        }
        homeTile(stt, home, bef);
        if (!stt.pip) n++;
      }
      home.style.gridTemplateColumns = 'repeat(' + speakerCols(n) + ', minmax(0, 1fr))';
      home.classList.add('wp-call-grid--speaker');
      if (sb && sb.fresh) {
        sb.fresh = false;
        sb.place();
      }
      if (floatMode) n = 0; // nothing in the column
    }
    for (let i = 0; i < order.length && !spk; i++) {
      const key = order[i],
        tt = state.call.callTiles[key];
      if (floatMode) {
        const bx = tileBox(key, tt, i);
        bx.el.classList.toggle('wp-box--hidden', !!tt.pip);
        // the stage or the column set this while it was popped out; left on, the tile came back
        // into its window invisible until it was rebuilt (2026-10-10, pop-out across pure call)
        tt.el.classList.toggle('wp-tile--pip', !!tt.pip);
        const fresh = tt.el.parentNode !== bx.el;
        homeTile(tt, bx.el, bx.grip);
        if (fresh && !tt.pip) bx.place();
      } else {
        dropBox(key);
        tt.el.classList.toggle('wp-tile--pip', !!tt.pip);
        // keep the order (people, then you) without moving tiles that are already in place
        let before = null;
        for (let j = i + 1; j < order.length; j++) {
          const nt = state.call.callTiles[order[j]];
          if (nt && nt.el.parentNode === grid) {
            before = nt.el;
            break;
          }
        }
        homeTile(tt, grid, before);
        if (!tt.pip) n++;
      }
    }
    // Sidebar: each section is its 16:9 picture (you smaller, see the CSS); two across from 4
    if (!(spk && !floatMode)) {
      const lay = gridLayout(n);
      grid.style.gridTemplateColumns = lay.cols ? 'repeat(' + lay.cols + ', minmax(0, 1fr))' : '';
      grid.classList.remove('wp-call-grid--speaker');
      grid.classList.toggle('wp-call-grid--scroll', !!lay.scroll);
    } else grid.classList.remove('wp-call-grid--scroll');
    grid.style.gridTemplateRows = '';
    area.classList.toggle('wp-has-video', !floatMode && n > 0);
    flyTo(fly);
    noteBoxes();
    renderMoreChips(snap);
    renderBadge();
    renderSettings();
    reportDisplaySize();
  }
  // "+N" in the dock: cameras outside this viewer's rotation. Clicking it lists them as chips;
  // one click on a name pins it (a hidden person's chip shows them again instead).
  function renderMoreChips(snap) {
    const chips = callEl(state.panel, 'callchips'),
      extra = (snap && snap.inCall && state.call.camExtra) || [];
    if (!chips) return;
    if (!extra.length) state.call.camMoreOpen = false;
    // updated in place (never rebuilt: this runs ~1/s while anyone talks and would eat clicks)
    const want = [],
      picks = camPicks();
    let i;
    if (extra.length)
      want.push({
        key: '+',
        text: '+' + extra.length,
        icon: 'videocam',
        title: extra.length + ' more camera' + (extra.length === 1 ? '' : 's') + ' — pick who you see'
      });
    if (state.call.camMoreOpen)
      extra.forEach(function (id) {
        const pr = snap.peers[id];
        if (!pr) return;
        const who = pr.user || pr.name || id,
          hidden = picks[who] === 'hide';
        want.push({
          key: 'u:' + who,
          who: who,
          hidden: hidden,
          speaking: pr.level > 0.05,
          text: pr.name || who,
          icon: hidden ? 'visibility' : 'push_pin',
          title: hidden ? 'Show this camera again' : 'Pin — always show this camera'
        });
      });
    const have = {},
      els = chips.querySelectorAll('.wp-more');
    for (i = 0; i < els.length; i++) have[els[i].getAttribute('data-key')] = els[i];
    const keep = {};
    want.forEach(function (w) {
      let b = have[w.key];
      if (!b) {
        b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('data-key', w.key);
        b.setAttribute('data-wp', w.key === '+' ? 'camsmore' : 'campick');
        b.addEventListener('click', function () {
          if (w.key === '+') {
            state.call.camMoreOpen = !state.call.camMoreOpen;
            relayout();
            return;
          }
          state.call.camMoreOpen = false; // one pick closes the list
          setCamPick(b._who, b._hidden ? '' : 'pin');
        });
      }
      b._who = w.who;
      b._hidden = w.hidden;
      b.className = 'wp-call-chip wp-more' + (w.key === '+' ? ' wp-more-n' : '') + (w.speaking ? ' wp-speaking' : '');
      if (b.textContent !== w.text) b.textContent = w.text;
      setIcon(b, w.icon, true); // after the text: a chip's own ::before is its talking dot
      b.title = w.title;
      if (w.key === '+') b.setAttribute('aria-expanded', state.call.camMoreOpen ? 'true' : 'false');
      if (b.parentNode !== chips) chips.appendChild(b);
      keep[w.key] = true;
    });
    for (const k in have) if (!keep[k]) have[k].remove();
  }
  // Tell call.js how big the other people's pictures really are on screen, so they send no more
  // than that (see tierForDisplay): the tallest visible remote picture in device pixels, any
  // picture-in-picture window counts as full size, hidden video as nothing.
  // Per person when call.js supports it: a camera outside this viewer's rotation (no tile) isn't
  // sent at all; a tile tucked away (PiP / hidden) keeps the smallest live tier (1 px).
  // A tile in the video tab (popOut) is measured in that window; while that tab is out of sight
  // it counts as hidden.
  function tileHeight(t) {
    const d = t.el.ownerDocument,
      w = d.defaultView;
    if (!w || (d !== document && d.hidden) || !t.el.isConnected || !t.el.getClientRects().length) return 0;
    return t.el.getBoundingClientRect().height * (w.devicePixelRatio || 1);
  }
  function reportDisplaySize() {
    const C = window.__wpCall,
      snap = state.callSnap;
    if (!C || !C.setDisplayHeights || !snap || !snap.inCall) return;
    const per = {};
    for (const pk in state.call.callTiles) {
      if (!state.call.callTiles.hasOwnProperty(pk) || pk === SELF) continue;
      const pt = state.call.callTiles[pk];
      per[pk] = pt.pip ? Infinity : Math.max(1, tileHeight(pt));
    }
    C.setDisplayHeights(per);
  }

  // ---- call.js bridge (voice/video; own lifecycle in call.js) ----
  // call.js owns every RTC object; the chat socket is only its signaling pipe to the server.
  // Frames that arrive before call.js has loaded wait here (bounded), then flush in order.
  const CALL_FRAMES = {
    'call-state': 1,
    'call-ok': 1,
    'call-error': 1,
    rtc: 1,
    'call-photo-req': 1,
    'call-photo-part': 1,
    'call-photo-end': 1,
    'call-photo-no': 1
  };
  const callQueue = [];
  let callAttached = false;
  function callSend(obj) {
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }
  function callBridge() {
    const C = window.__wpCall;
    if (!C) return null;
    if (!callAttached) {
      C.attach(callSend);
      callAttached = true;
      C.on(renderCall);
      if (C.onPhoto) C.onPhoto(onPhotoEvent);
      // call telemetry: the stats reports carry the layout this viewer is using (the overlay
      // owns those settings; call.js only relays them)
      if (C.setContext)
        C.setContext(function () {
          const e = currentLayout(),
            p = layoutPrefs();
          let shown = 0;
          for (const tk in state.call.callTiles) {
            if (!state.call.callTiles.hasOwnProperty(tk) || tk === SELF) continue;
            const te = state.call.callTiles[tk].el;
            if (te.isConnected && te.getClientRects().length) shown++;
          }
          return {
            chat: e.chat ? e.chatMode : 'off',
            video: e.pure ? 'pure' : e.videoMode,
            self: !!p.self,
            view: p.view,
            camMax: p.camMax,
            tiles: shown
          };
        });
    }
    while (callQueue.length) C.onFrame(callQueue.shift());
    return C;
  }
  function toCall(m) {
    const C = callBridge();
    if (C) {
      C.onFrame(m);
      return;
    }
    callQueue.push(m);
    if (callQueue.length > 16) callQueue.shift();
  }
  // A Leave click, described for the call telemetry: a real mouse (trusted, detail > 0, where),
  // or a script/keyboard (detail 0) -- then the stack names who clicked it.
  function leaveWhy(e) {
    const d = state.dock,
      look = d ? (d.classList.contains('wp-dock--gone') ? 'gone' : 'shown') : '-';
    let st = '';
    try {
      st = String(new Error().stack || '')
        .split('\n')
        .slice(2, 6)
        .map(function (l) {
          return l
            .replace(/^\s*at\s*/, '')
            .replace(/https?:\/\/[^\s)]*\//g, '')
            .replace(/\?[^:\s)]*/g, '');
        })
        .join(' < ');
    } catch (x) {}
    return (
      'button t=' +
      (e && e.isTrusted ? 1 : 0) +
      ' d=' +
      (e ? e.detail : '-') +
      ' xy=' +
      (e ? Math.round(e.clientX) + ',' + Math.round(e.clientY) : '-') +
      ' dock=' +
      look +
      ' shown=' +
      (state.dockShownAt ? Date.now() - state.dockShownAt : '-') +
      ' | ' +
      st
    );
  }

  O.CALL_FRAMES = CALL_FRAMES;
  O.callBridge = callBridge;
  O.callReattach = callReattach;
  O.chatButtonClick = chatButtonClick;
  O.checkTiles = checkTiles;
  O.ensureCamCol = ensureCamCol;
  O.ensureStage = ensureStage;
  O.placeStage = placeStage;
  O.slotEl = slotEl;
  O.refreshDevices = refreshDevices;
  O.popTheme = popTheme;
  O.relayout = relayout;
  O.renderCallQuality = renderCallQuality;
  O.renderDevices = renderDevices;
  O.renderDock = renderDock;
  O.renderPeople = renderPeople;
  O.reportDisplaySize = reportDisplaySize;
  O.setPureCall = setPureCall;
  O.startMicMeter = startMicMeter;
  O.stopMicMeter = stopMicMeter;
  O.stopMicTest = stopMicTest;
  O.joinCall = joinCall;
  O.toCall = toCall;
  O.toggle = toggle;
  O.toggleCallMenu = toggleCallMenu;
  O.wireDock = wireDock;
  O.ready('call');
})();
