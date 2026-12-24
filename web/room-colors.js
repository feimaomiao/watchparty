/* The room's colors: an accent and a background, everyone's in the room (its meta's `theme`: party.py
 * clean_theme). What the page is drawn in, and the Colors block that picks them, in Settings (This room) and
 * in New room; and light or dark (Settings, Appearance). The colors every shade comes from are set on <html>, for
 * a dark page and a light one, over the default ones of room.css and chat-overlay.css (themeColors makes the picks
 * readable), and 'wp-theme' on window says so:
 * the call's video tab, a document of its own, takes them from there (overlay-call.js popTheme).
 * A part of room.js (its header says what the page does): room.html loads it after room-gifs.js, and they
 * share window.__wpRoomApp (R). ES5 only. */
(function () {
  'use strict';
  var R =
      typeof window === 'undefined'
        ? Object.assign(
            {},
            require('./src/room/numbers.ts'),
            require('./src/room/settings.ts'),
            require('./src/shared/person.ts')
          )
        : window.__wpRoomApp,
    clamp = R.clamp,
    hexRgb = R.hexRgb,
    validColor = R.validColor;

  // -- the room's colors (its meta's `theme`: party.py clean_theme) --
  // {accent, bg}, what people picked, or none. The suggestions, [name, color], in the order new rooms take
  // them; the first is a room's accent until someone picks one (party.py ACCENT).
  var ACCENTS = [
      ['Amber', '#ffb454'],
      ['Blue', '#93b5ff'],
      ['Rose', '#f7a1cf'],
      ['Lemon', '#eedb6c'],
      ['Violet', '#b9a0ff'],
      ['Coral', '#ff9a7d']
    ],
    THEME_DEFAULT = { accent: '255, 180, 84', base: '16, 16, 20' }; // (as in room.css and chat-overlay.css)
  // A color is worked on as {l, c, h} (OKLCH): how light it looks, 0..1; how colorful; its hue, in radians.
  var ACCENT_CONTRAST = 7, // the accent on the background, at least (WCAG's ratio)
    ACCENT_L_MAX = 0.93, // lighter than this and it is white, whatever its hue
    ACCENT_L_STEP = 0.01,
    AUTO_L = 0.176, // a background nobody picked: as light as the default's black,
    AUTO_C_SHARE = 0.15, // with this much of the accent's color,
    AUTO_C_MAX = 0.022, // and no more than this
    BG_L_MIN = 0.15, // one that was picked: dark, but not black (raised shades and hairlines are lighter),
    BG_L_MAX = 0.24, // nor so light that text on it fades
    BG_C_MAX = 0.07,
    LIGHT_L = 0.965, // light mode's background, always this light: with this much of the accent's color,
    LIGHT_C_SHARE = 0.12,
    LIGHT_C_MAX = 0.016, // and no more than this;
    LIGHT_BG_C_MAX = 0.035, // or of a picked background's
    LIGHT_CONTRAST = 6, // the accent as text, darkened until it has this much on it
    LIGHT_ACCENT_L_MIN = 0.2,
    GAMUT_C_STEP = 0.004,
    GAMUT_SLACK = 0.0005; // (rounding: a color a screen has may come back this far outside 0..1)
  // a channel, 0..255, as light, 0..1; and back
  function toLight(v) {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  function fromLight(x) {
    x = clamp(x, 0, 1);
    return Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
  }
  function luminance(rgb) {
    return 0.2126 * toLight(rgb[0]) + 0.7152 * toLight(rgb[1]) + 0.0722 * toLight(rgb[2]);
  }
  function contrast(a, b) {
    var x = luminance(a) + 0.05,
      y = luminance(b) + 0.05;
    return Math.max(x, y) / Math.min(x, y);
  }
  // sRGB <-> OKLCH, with the numbers of its author (bottosson.github.io/posts/oklab)
  function toLch(rgb) {
    var r = toLight(rgb[0]),
      g = toLight(rgb[1]),
      b = toLight(rgb[2]),
      l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
      m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b),
      a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return {
      l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      c: Math.sqrt(a * a + bb * bb),
      h: Math.atan2(bb, a)
    };
  }
  function lchLight(L, c, h) {
    var a = c * Math.cos(h),
      b = c * Math.sin(h),
      l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3),
      m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3),
      s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ];
  }
  // as [r, g, b]: a color no screen has loses color, never its lightness or its hue
  function fromLch(L, c, h) {
    for (;;) {
      var light = lchLight(L, c, h),
        fits = light.every(function (x) {
          return x >= -GAMUT_SLACK && x <= 1 + GAMUT_SLACK;
        });
      if (fits || c === 0) return light.map(fromLight);
      c = Math.max(0, c - GAMUT_C_STEP);
    }
  }
  // The colors every shade of the page comes from, as "r, g, b": the picks, made readable, once for a dark page
  // and once for a light one (`light`). Dark: the background is held dark, or takes a little of the accent's
  // color when nobody picked one; then the accent is made lighter until it stands out on it.
  function themeColors(theme) {
    var pick = validColor(theme && theme.accent) || ACCENTS[0][1],
      bg = validColor(theme && theme.bg),
      a = toLch(hexRgb(pick)),
      b = bg ? toLch(hexRgb(bg)) : null,
      plain = !bg && pick === ACCENTS[0][1],
      out = plain ? { accent: THEME_DEFAULT.accent, base: THEME_DEFAULT.base } : darkColors(a, b);
    // (a neutral page for the default colors, as in the dark)
    out.light = lightColors(a, b, plain ? 0 : LIGHT_C_SHARE);
    return out;
  }
  function darkColors(a, b) {
    var base = b
        ? fromLch(clamp(b.l, BG_L_MIN, BG_L_MAX), Math.min(b.c, BG_C_MAX), b.h)
        : fromLch(AUTO_L, Math.min(a.c * AUTO_C_SHARE, AUTO_C_MAX), a.h),
      L = Math.min(ACCENT_L_MAX, a.l),
      accent = fromLch(L, a.c, a.h);
    while (contrast(accent, base) < ACCENT_CONTRAST && L < ACCENT_L_MAX) {
      L += ACCENT_L_STEP;
      accent = fromLch(L, a.c, a.h);
    }
    return { accent: accent.join(', '), base: base.join(', ') };
  }
  // Light: the background a tint of the same hue; the accent in two: `accent`, darkened until it reads as text,
  // and `fill`, the bright one of the dark page, for what is solid (its text is dark)
  function lightColors(a, b, share) {
    var base = fromLch(LIGHT_L, b ? Math.min(b.c, LIGHT_BG_C_MAX) : Math.min(a.c * share, LIGHT_C_MAX), (b || a).h),
      L = a.l,
      accent = fromLch(L, a.c, a.h);
    while (contrast(accent, base) < LIGHT_CONTRAST && L > LIGHT_ACCENT_L_MIN) {
      L -= ACCENT_L_STEP;
      accent = fromLch(L, a.c, a.h);
    }
    return { accent: accent.join(', '), base: base.join(', '), fill: darkColors(a, null).accent };
  }
  // ...as the properties set on <html>: both sets, always. The stylesheets pick one (room.css: the dark one, and
  // in light mode the light one, but for the areas that stay dark).
  function themeVars(theme) {
    var c = themeColors(theme);
    return {
      '--wp-dark-accent-rgb': c.accent,
      '--wp-dark-base-rgb': c.base,
      '--wp-light-accent-rgb': c.light.accent,
      '--wp-light-base-rgb': c.light.base,
      '--wp-light-fill-rgb': c.light.fill
    };
  }
  // `theme` with one of its colors picked ('': none, the default), as party.py clean_theme keeps it: only what
  // differs from the default, and null when nothing does
  function themeWith(theme, key, hex) {
    var out = Object.create(null),
      accent = key === 'accent' ? hex : (theme || {}).accent,
      bg = key === 'bg' ? hex : (theme || {}).bg;
    if (accent && accent !== ACCENTS[0][1]) out.accent = accent;
    if (bg) out.bg = bg;
    return out.accent || out.bg ? out : null;
  }
  // What wp_room_theme holds for a theme: those properties (null: the default colors, nothing kept)
  function keptColors(theme) {
    return theme ? JSON.stringify(themeVars(theme)) : null;
  }
  // A new room's accent: the suggestion the fewest of these rooms (cards of /rooms.json) have, the first in
  // the list on a tie
  function leastUsedAccent(rooms) {
    var used = ACCENTS.map(function (a) {
      return (rooms || []).filter(function (c) {
        return ((c.theme && c.theme.accent) || ACCENTS[0][1]) === a[1];
      }).length;
    });
    return ACCENTS[used.indexOf(Math.min.apply(null, used))][1];
  }

  var parts = {
    ACCENTS: ACCENTS,
    themeColors: themeColors,
    themeVars: themeVars,
    themeWith: themeWith,
    leastUsedAccent: leastUsedAccent,
    keptColors: keptColors
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = parts;
  if (typeof window === 'undefined') return; // node import stops here

  // ---- browser half ----
  Object.keys(parts).forEach(function (k) {
    R[k] = parts[k];
  });
  var $ = R.$,
    LEFT_MS = 250; // a picker closed by a click elsewhere: its `change` may come after the field was left

  // ---- what the page is drawn in ----
  // `now`: the room's theme, or on the homepage the featured room's. `preview`: one being picked, on this
  // page only, which wins until it is undefined (null is the default colors)
  var now = null,
    preview;
  function paint() {
    var vars = themeVars(preview === undefined ? now : preview);
    for (var k in vars) document.documentElement.style.setProperty(k, vars[k]);
    window.dispatchEvent(new CustomEvent('wp-theme'));
  }
  function previewTheme(theme) {
    preview = theme;
    paint();
  }

  // ---- the Colors block ----
  // Shows `theme`; set(theme) shows another, as somebody else changes it. onPreview(theme) while a color is
  // being picked, onPreview(undefined) when that ends without one; onPick(theme) once it is (its false: that
  // couldn't be done, and the block keeps the theme it had). end() gives up a color being picked, for when the
  // block goes out of sight. Each color is put into the theme as it is by then, so two people changing one each
  // keep both, unless they do it at the same instant.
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
    ACCENTS.forEach(function (a) {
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
      var t = picking ? themeWith(theme, picking.key, picking.input.value) : theme,
        hue = (t && t.accent) || ACCENTS[0][1],
        listed = false;
      [].forEach.call(swatches.querySelectorAll('[data-hex]'), function (b) {
        var on = b.getAttribute('data-hex') === hue;
        listed = listed || on;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      accent.el.classList.toggle('wp-swatch--on', !listed);
      accent.el.style.background = listed ? '' : hue;
      // (as this page shows it; the picker starts from the dark one, which is what a pick is held to)
      var c = themeColors(t),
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
      var next = themeWith(theme, key, hex),
        same = JSON.stringify(next) === JSON.stringify(theme);
      if (same) return end();
      clearTimeout(leaving);
      picking = null;
      if (onPick(next) !== false) theme = next;
      draw(true);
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
  // once, and stays while the server answers (it says nothing to one that changes nothing). One picked while
  // the room can't be reached is not kept for later: others may have picked since.
  var block = colorsBlock(null, previewTheme, function (theme) {
    var sent = R.sendChange({ type: 'room-meta', theme: theme });
    if (sent) showTheme(theme);
    previewTheme(undefined);
    return sent;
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
  // The default colors, whatever was shown or being picked (the sign-in). The block first: while a color is
  // being picked in it, it previews that one again each time it is drawn.
  function resetTheme() {
    block.end();
    showTheme(null);
  }

  R.showTheme = showTheme;
  R.resetTheme = resetTheme;
  R.previewTheme = previewTheme;
  R.colorsBlock = colorsBlock;
  R.ready('colors');
})();
