/* The room's colors: an accent and a background, everyone's in the room (its meta's `theme`: party.py
 * clean_theme). What the page is drawn in, and the Colors block that picks them, in Settings (This room) and
 * in New room. The two colors every shade comes from are set on <html>, over the default ones of room.css
 * and chat-overlay.css (room.js themeColors makes the picks readable), and 'wp-theme' on window says so:
 * the call's video tab, a document of its own, takes them from there (overlay-call.js popTheme).
 * A part of room.js (its header says what the page does): room.html loads it after room-gifs.js, and they
 * share window.__wpRoomApp (R). ES5 only. */
(function () {
  'use strict';
  var R = window.__wpRoomApp,
    $ = R.$,
    AMBER = R.ACCENTS[0][1],
    LEFT_MS = 250; // a picker closed by a click elsewhere: its `change` may come after the field was left

  // ---- what the page is drawn in ----
  // `now`: the room's theme, or on the homepage the featured room's. `preview`: one being picked, on this
  // page only, which wins until it is undefined (null is the default colors)
  var now = null,
    preview;
  function paint() {
    var vars = R.themeVars(preview === undefined ? now : preview);
    for (var k in vars) document.documentElement.style.setProperty(k, vars[k]);
    window.dispatchEvent(new CustomEvent('wp-theme'));
  }
  function previewTheme(theme) {
    preview = theme;
    paint();
  }

  // ---- the Colors block ----
  // Shows `theme`; set(theme) shows another, as somebody else changes it. onPreview(theme) while a color is
  // being picked, onPreview(undefined) when that ends without one; onPick(theme) once it is. end() gives up a
  // color being picked, for when the block goes out of sight. Each color is put into the theme as it is by
  // then, so two people changing one each keep both.
  function colorsBlock(theme, onPreview, onPick) {
    var el = document.createElement('div'),
      picking = null, // the field whose color is being picked
      leaving = 0;
    el.className = 'wp-ed-set wp-colors';
    el.innerHTML =
      '<b>Colors</b>' +
      '<div class="wp-set-item"><span class="wp-set-name">Accent</span>' +
      '<div class="wp-set-swatches" role="group" aria-label="The room’s accent color"></div></div>' +
      '<div class="wp-set-item"><span class="wp-set-name">Background' +
      '<small>The background follows the accent until you pick one.</small></span>' +
      '<button type="button" class="wp-set-btn" title="Let the background follow the accent">Auto</button></div>';
    var swatches = el.querySelector('.wp-set-swatches'),
      auto = el.querySelector('.wp-set-btn');
    R.ACCENTS.forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'wp-swatch';
      b.style.background = a[1];
      b.title = a[0];
      b.setAttribute('aria-label', a[0]);
      b.setAttribute('data-hex', a[1]);
      b.addEventListener('click', function () {
        pick('accent', a[1]);
      });
      swatches.appendChild(b);
    });
    var accent = field('accent', 'wp-swatch-own', 'Any color', 'Any accent color'),
      bg = field('bg', 'wp-swatch-bg', 'Pick a background', 'Background color');
    swatches.appendChild(accent.el);
    var dropper = document.createElement('span');
    dropper.className = 'material-icons';
    dropper.setAttribute('aria-hidden', 'true');
    dropper.textContent = 'colorize';
    bg.el.insertBefore(dropper, bg.input);
    auto.parentNode.insertBefore(bg.el, auto);
    auto.addEventListener('click', function () {
      pick('bg', '');
    });

    // a swatch over the browser's own color picker. `shown`: the color it was given last, which its picker
    // starts from; any other in it is the viewer's
    function field(key, cls, title, label) {
      var f = { key: key, el: document.createElement('label'), input: document.createElement('input'), shown: '' };
      f.el.className = 'wp-swatch ' + cls;
      f.el.title = title;
      f.input.type = 'color';
      f.input.setAttribute('aria-label', label);
      f.el.appendChild(f.input);
      f.input.addEventListener('input', function () {
        clearTimeout(leaving);
        picking = f;
        draw();
      });
      f.input.addEventListener('change', function () {
        if (f.input.value === f.shown) end();
        else pick(key, f.input.value);
      });
      f.input.addEventListener('blur', function () {
        // (the picker's own window took the focus: the field is still the page's)
        if (document.activeElement === f.input) return;
        if (picking !== f) return draw(); // (what changed while it was in use)
        clearTimeout(leaving);
        leaving = setTimeout(end, LEFT_MS);
      });
      return f;
    }
    // a field's color as the theme has it now; one in use is left as it is (`force`: it isn't any more)
    function put(f, hex, force) {
      if (!force && (f === picking || f.input === document.activeElement)) return;
      f.input.value = f.shown = hex;
    }
    function draw(force) {
      var t = picking ? R.themeWith(theme, picking.key, picking.input.value) : theme,
        hue = (t && t.accent) || AMBER,
        listed = false;
      [].forEach.call(swatches.querySelectorAll('[data-hex]'), function (b) {
        var on = b.getAttribute('data-hex') === hue;
        listed = listed || on;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      accent.el.classList.toggle('wp-swatch--on', !listed);
      accent.el.style.background = listed ? '' : hue;
      // (as this page shows it; the picker starts from the dark one, which is what a pick is held to)
      var c = R.themeColors(t),
        back = c.base;
      bg.el.style.background = 'rgb(' + (lightPage() ? c.light.base : back) + ')';
      bg.el.classList.toggle('wp-swatch--on', !!(t && t.bg));
      put(accent, hue, force);
      put(bg, (t && t.bg) || rgbHex(back), force);
      if (document.activeElement === auto && !(t && t.bg)) bg.input.focus(); // (not lost with the button's use)
      auto.disabled = !(t && t.bg);
      if (picking) onPreview(t);
    }
    function pick(key, hex) {
      var next = R.themeWith(theme, key, hex),
        same = JSON.stringify(next) === JSON.stringify(theme);
      if (same) return end();
      clearTimeout(leaving);
      picking = null;
      theme = next;
      draw(true);
      onPick(theme);
    }
    function end() {
      clearTimeout(leaving);
      var was = picking;
      picking = null;
      draw(true);
      if (was) onPreview(undefined);
    }
    theme = theme || null;
    draw(true);
    return {
      el: el,
      end: end,
      get: function () {
        return theme;
      },
      set: function (t) {
        theme = t || null;
        draw();
      }
    };
  }
  function rgbHex(rgb) {
    return (
      '#' +
      rgb
        .split(', ')
        .map(function (n) {
          return ('0' + (+n).toString(16)).slice(-2);
        })
        .join('')
    );
  }

  // ---- Settings, Appearance: light or dark ----
  // This viewer's, in this browser only (wp_mode; none: dark). room.html's first script shows it, on 'wp-mode'.
  function lightPage() {
    return document.documentElement.getAttribute('data-wp-mode') === 'light';
  }
  function modeButtons() {
    return $('wp-mode') ? [].slice.call($('wp-mode').querySelectorAll('[data-mode]')) : [];
  }
  function markMode() {
    var mode = R.pref('wp_mode', 'dark');
    modeButtons().forEach(function (b) {
      b.setAttribute('aria-checked', b.getAttribute('data-mode') === mode ? 'true' : 'false');
    });
  }
  modeButtons().forEach(function (b) {
    b.addEventListener('click', function () {
      var mode = b.getAttribute('data-mode');
      R.setPref('wp_mode', mode === 'dark' ? null : mode);
      window.dispatchEvent(new CustomEvent('wp-mode'));
      markMode();
      block.set(now); // (its background swatch is the page's own color)
    });
  });
  window.addEventListener('storage', markMode);
  markMode();

  // Settings, This room: one block for the page's life, following what the room has. A color picked shows at
  // once, and stays while the server answers (it says nothing to one that changes nothing).
  var block = colorsBlock(null, previewTheme, function (theme) {
    showTheme(theme);
    previewTheme(undefined);
    R.send({ type: 'room-meta', theme: theme });
  });
  $('wp-roomcolors').appendChild(block.el);
  window.addEventListener('wp-settings', function (e) {
    if (!e.detail.open || e.detail.part !== 'room') block.end();
  });
  function showTheme(theme) {
    now = theme || null;
    block.set(now);
    paint();
  }

  R.showTheme = showTheme;
  R.previewTheme = previewTheme;
  R.colorsBlock = colorsBlock;
  R.ready('colors');
})();
