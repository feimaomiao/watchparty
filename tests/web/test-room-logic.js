// Tests of the party room's logic (web/src/room/), and of its parts on a stub of the page.
// Run: node tests/web/test-room-logic.js
'use strict';
const { WEB_DIST } = require('../toolchain');
const { DOM, roomElement } = require('./fake-room.js');
const { createShown } = require('../../web/src/room/shown.ts');
const fs = require('fs'),
  path = require('path');
const from = (dir, names) =>
  Object.assign({}, ...names.split(' ').map(name => require(`../../web/src/${dir}/${name}.ts`)));
// everything the room's parts take from R, and what only the room's own modules use
const r = {
  ...from('shared', 'buffer clip-curve jellyfin person room-settings wheel'),
  ...from(
    'room',
    'bar-view home info jellyfin-address kept link loading numbers play-row player-health settings shows'
  ),
  ...from('room', 'socket-health status-line subtitles timeline tracks true-time up-next words')
};
const { PIECES_SAFE_S } = r;
const colors = from('colors', 'math');
let failures = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
// async: an await that never settles would end the run early and quietly; that is a failure too
let reachedEnd = false;
process.on('exit', () => {
  if (reachedEnd) return;
  console.error(`ended before the last test (${failures} failure(s) so far)`);
  process.exitCode = 1;
});
// two blocks run async (room-sync's up next, room-player's loads): the last one out reports
let finishing = 2;
function finish() {
  if (--finishing) return;
  reachedEnd = true;
  if (failures) {
    console.error(failures + ' failure(s)');
    process.exit(1);
  }
  console.log('all room helper tests passed');
}
// ---- the room's GIFs (gifs/names.ts) ----
{
  const g = require('../../web/src/gifs/names.ts');
  eq(
    'gifName: what a name can have, out of the file name',
    [
      'party cat!.gif',
      'Party-Cat_2.WEBP',
      'a.b.c.gif',
      '(1) funny.gif',
      '猫.gif',
      'x.gif',
      '',
      'n'.repeat(40) + '.gif',
      'm'.repeat(31) + ' end.gif'
    ].map(g.gifName),
    ['party_cat', 'Party-Cat_2', 'a_b_c', '1_funny', '', '', '', 'n'.repeat(32), 'm'.repeat(31)]
  );
  const gif = { by: 'bob' };
  eq(
    'mayRemove: who added it, and who made the room',
    [
      g.mayRemove(gif, 'bob', { by: 'alice' }),
      g.mayRemove(gif, 'alice', { by: 'alice' }),
      g.mayRemove(gif, 'carol', { by: 'alice' }),
      g.mayRemove(gif, 'carol', {}),
      g.mayRemove({ by: '' }, '', {})
    ],
    [true, true, false, false, false]
  );
  const py = require('fs').readFileSync(require('path').join(__dirname, '../../watchparty/chat/gifs.py'), 'utf8');
  eq("GIF_MAX is the server's", eval(/^GIF_MAX = ([\d *]+)/m.exec(py)[1]), g.GIF_MAX);
}
// ---- the room's colors ----
{
  const fs = require('fs'),
    path = require('path');
  const read = p => fs.readFileSync(path.join(__dirname, '../..', p), 'utf8');
  const nums = c => c.split(', ').map(Number);
  const hex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
  // WCAG's contrast, of [r, g, b]
  const light = rgb =>
    rgb
      .map(v => v / 255)
      .map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => {
    const [hi, lo] = [light(a) + 0.05, light(b) + 0.05].sort((x, y) => y - x);
    return hi / lo;
  };
  const mix = (top, under, share) => under.map((v, i) => Math.round(v + (top[i] - v) * share));

  const amber = {
    accent: '255, 180, 84',
    base: '16, 16, 20',
    light: { accent: '127, 80, 4', base: '243, 243, 243', fill: '255, 180, 84' }
  };
  eq(
    'themeColors: nothing picked, or amber: exactly the default',
    [null, undefined, {}, { accent: '#ffb454' }, { accent: 'red', bg: 7 }].map(colors.themeColors),
    [amber, amber, amber, amber, amber]
  );
  eq(
    'themeColors: the suggestions are used as they are',
    colors.ACCENTS.map(a => hex(nums(colors.themeColors({ accent: a[1] }).accent))),
    colors.ACCENTS.map(a => a[1])
  );
  eq(
    'themeColors: the background follows the accent, until one is picked',
    [
      colors.themeColors({ accent: '#93b5ff' }).base !== colors.themeColors({ accent: '#f7a1cf' }).base,
      colors.themeColors({ accent: '#93b5ff', bg: '#302010' }).base ===
        colors.themeColors({ accent: '#f7a1cf', bg: '#302010' }).base
    ],
    [true, true]
  );
  // 216 colors over the whole cube: each as the accent alone, and with each as the background
  const grid = [];
  for (const R of [0, 51, 102, 153, 204, 255])
    for (const G of [0, 51, 102, 153, 204, 255]) for (const B of [0, 51, 102, 153, 204, 255]) grid.push(hex([R, G, B]));
  // [what, on what, at least]: --wp-raised is the background with 8% white, --wp-dim is --wp-text at 55%
  const TEXT = [233, 233, 239];
  const least = { accent: 99, accentRaised: 99, text: 99, dim: 99 };
  const see = (k, c) => (least[k] = Math.min(least[k], c));
  for (const accent of grid)
    for (const bg of [undefined, ...grid]) {
      const c = colors.themeColors({ accent, bg }),
        a = nums(c.accent),
        b = nums(c.base),
        raised = mix([255, 255, 255], b, 0.08);
      see('accent', contrast(a, b));
      see('accentRaised', contrast(a, raised));
      see('text', contrast(TEXT, raised));
      see('dim', contrast(mix(TEXT, b, 0.55), b));
    }
  for (const [k, min] of Object.entries({ accent: 7, accentRaised: 5, text: 9, dim: 4.5 }))
    eq(`themeColors: any picks stay readable: ${k} at least ${min}:1 (${least[k].toFixed(2)})`, least[k] >= min, true);

  // ...and in light mode. The page as room.css mixes it: raised shades are 5% black, popovers 60% white; dim and
  // faint text --wp-text at 72% and 66%; a chosen row, and a line that
  // mentions you, 18% of the bright accent (your name there: 13% more). A person's name as the browser draws it:
  // their color at a lightness of .44 at most (room.css .wp-named), a channel no screen has cut off.
  const DARK_TEXT = [28, 28, 34],
    [LIVE, ALERT] = [
      [8, 107, 60],
      [181, 18, 47]
    ];
  const nameInk = rgb => {
    const lin = rgb.map(v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    const by = (m, v) => m.map(row => row.reduce((sum, k, i) => sum + k * v[i], 0));
    const lms = by(
      [
        [0.4122214708, 0.5363325363, 0.0514459929],
        [0.2119034982, 0.6806995451, 0.1073969566],
        [0.0883024619, 0.2817188376, 0.6299787005]
      ],
      lin
    ).map(Math.cbrt);
    const [L, a, b] = by(
      [
        [0.2104542553, 0.793617785, -0.0040720468],
        [1.9779984951, -2.428592205, 0.4505937099],
        [0.0259040371, 0.7827717662, -0.808675766]
      ],
      lms
    );
    const cube = by(
      [
        [1, 0.3963377774, 0.2158037573],
        [1, -0.1055613458, -0.0638541728],
        [1, -0.0894841775, -1.291485548]
      ],
      [Math.min(L, 0.44), a, b]
    ).map(v => v ** 3);
    return by(
      [
        [4.0767416621, -3.3077115913, 0.2309699292],
        [-1.2684380046, 2.6097574011, -0.3413193965],
        [-0.0041960863, -0.7034186147, 1.707614701]
      ],
      cube
    ).map(v => {
      v = Math.min(1, Math.max(0, v));
      return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
    });
  };
  const names = [...grid, ...r.colorSwatches().map(c => c.hex)].map(h =>
    nameInk([1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)))
  );
  // [at least, the lowest seen]
  const lit = {
    'accent on the page': [6, 99],
    'accent on its soft tint': [4.5, 99],
    'your name on a line that mentions you': [4.5, 99],
    'accent on raised': [4.5, 99],
    'words on a solid button': [6, 99],
    'dim on raised': [4.5, 99],
    'faint on the page': [4.5, 99],
    'faint on raised': [4.5, 99],
    'live on raised': [4.5, 99],
    'alert on raised': [4.5, 99],
    'names on the page': [4.5, 99],
    'names on raised': [4.5, 99],
    "others' names on that line": [4.5, 99]
  };
  const saw = (k, a, b) => (lit[k][1] = Math.min(lit[k][1], contrast(a, b)));
  const pages = new Map(); // (a name is checked on each different page once: many pairs share one)
  for (const accent of grid)
    for (const bg of [undefined, ...grid]) {
      const c = colors.themeColors({ accent, bg }).light,
        [a, b, fill] = [c.accent, c.base, c.fill].map(nums),
        raised = mix([0, 0, 0], b, 0.05),
        soft = mix(fill, b, 0.18);
      saw('accent on the page', a, b);
      saw('accent on its soft tint', a, soft);
      saw('your name on a line that mentions you', a, mix(fill, soft, 0.13));
      saw('accent on raised', a, raised);
      saw('words on a solid button', [20, 20, 26], fill);
      saw('dim on raised', mix(DARK_TEXT, raised, 0.72), raised);
      saw('faint on the page', mix(DARK_TEXT, b, 0.66), b);
      saw('faint on raised', mix(DARK_TEXT, raised, 0.66), raised);
      saw('live on raised', LIVE, raised);
      saw('alert on raised', ALERT, raised);
      if (!bg) pages.set(c.base + '|' + soft, [b, raised, soft]);
      else if (!pages.has(c.base)) pages.set(c.base, [b, raised, soft]);
    }
  for (const [b, raised, soft] of pages.values())
    for (const n of names) {
      saw('names on the page', n, b);
      saw('names on raised', n, raised);
      saw("others' names on that line", n, soft);
    }
  for (const [k, [min, got]] of Object.entries(lit))
    eq(`light mode: any picks stay readable: ${k} at least ${min}:1 (${got.toFixed(2)})`, got >= min, true);

  eq(
    'themeWith: only what differs from the default is kept, the other color as it was',
    [
      colors.themeWith(null, 'accent', '#93b5ff'),
      colors.themeWith({ accent: '#93b5ff' }, 'bg', '#101820'),
      colors.themeWith({ accent: '#93b5ff', bg: '#101820' }, 'accent', '#ffb454'),
      colors.themeWith({ accent: '#93b5ff', bg: '#101820' }, 'bg', ''),
      colors.themeWith({ accent: '#93b5ff' }, 'accent', '#ffb454'),
      colors.themeWith(null, 'bg', '')
    ],
    [{ accent: '#93b5ff' }, { accent: '#93b5ff', bg: '#101820' }, { bg: '#101820' }, { accent: '#93b5ff' }, null, null]
  );
  // room.html's first script, before the first paint, in the room at `path`: [property, value]s it sets
  const early = (at, store) => {
    const code = /\(function \(\) \{\s*try \{\s*var id = [\s\S]*?\}\)\(\);/.exec(read('web/room.html'))[0],
      set = [];
    new Function('location', 'localStorage', 'document', code)(
      { pathname: at },
      { getItem: k => store[k] ?? null },
      { documentElement: { style: { setProperty: (k, v) => set.push([k, v]) } } }
    );
    return set;
  };
  const kept = {};
  const ls = { getItem: k => kept[k] ?? null, setItem: (k, v) => (kept[k] = v), key: i => Object.keys(kept)[i] };
  r.roomSettingPut(ls, 'abc123', 'wp_room_theme', colors.keptColors({ accent: '#93b5ff' }), 1);
  const auth = JSON.stringify({ user: 'u1', name: 'alice', token: 't' });
  eq(
    'a reload: the kept colors before anything is painted; none signed out, in another room, on the homepage',
    [
      early('/wp/room/abc123', { ...kept, wp_room_auth: auth }),
      early('/room/abc123', kept),
      early('/room/other1', { ...kept, wp_room_auth: auth }),
      early('/', { ...kept, wp_room_auth: auth }),
      colors.keptColors(null)
    ],
    [
      [
        ['--wp-dark-accent-rgb', '147, 181, 255'],
        ['--wp-dark-base-rgb', colors.themeColors({ accent: '#93b5ff' }).base],
        ...['accent', 'base', 'fill'].map(k => [
          `--wp-light-${k}-rgb`,
          colors.themeColors({ accent: '#93b5ff' }).light[k]
        ])
      ],
      [],
      [],
      [],
      null
    ]
  );
  const has = (...names) =>
    names.map(n => ({ theme: n ? { accent: colors.ACCENTS.find(a => a[0] === n)[1] } : undefined }));
  const next = rooms => colors.ACCENTS.find(a => a[1] === colors.leastUsedAccent(rooms))[0];
  eq(
    'leastUsedAccent: the first nobody uses; the fewest; a tie: the first; no rooms: amber',
    [
      next(has('')),
      next(has('', 'Blue', 'Lemon')),
      next(has('', 'Blue', 'Rose', 'Lemon', 'Violet', 'Coral', 'Blue', '')),
      next(has('', 'Blue', 'Rose', 'Lemon', 'Violet', 'Coral')),
      next(has('Blue')),
      next([{ theme: { bg: '#101820' } }, { theme: { accent: '#123456' } }]),
      next([]),
      next(undefined)
    ],
    ['Blue', 'Rose', 'Rose', 'Amber', 'Amber', 'Blue', 'Amber', 'Amber']
  );

  // The page (room.css) and the chat (chat-overlay.css) are one palette, each with its own copy of it
  const css = ['web/room.css', 'web/chat-overlay.css'].map(read);
  const tokens = text =>
    Object.fromEntries([...text.matchAll(/^\s*(--wp-[\w-]+):\s*([^;]+);/gm)].map(m => [m[1], m[2]]));
  // (the room's two colors, and what is made of them: the latter on whatever stays dark on a light page too)
  const roots = css.map(text =>
    tokens([...text.matchAll(/^:root(?:, \.wp-dark)? \{([^}]*)\}/gm)].map(m => m[1]).join(''))
  );
  const shared = Object.keys(roots[0]).filter(k => k in roots[1]);
  const only = (own, keys) => Object.fromEntries(keys.map(k => [k, own[k]]));
  eq('palette: the same :root colors in both files', only(roots[0], shared), only(roots[1], shared));
  eq(
    'palette: ...none missing on the page',
    Object.keys(roots[1]).filter(k => !(k in roots[0])),
    []
  );
  const shades = css.map(text =>
    tokens(/^@supports \(color: color-mix[^{]*\{\s*:root, \.wp-dark \{([^}]*)\}/m.exec(text)[1])
  );
  eq('palette: the same shades made from them', shades[0], shades[1]);
  eq('palette: ...eight of them', Object.keys(shades[0]).length, 8);
  eq(
    'palette: no colors picked = the two in the files, and where the homepage fade starts',
    [
      ['dark-accent', 'dark-base', 'light-accent', 'light-base', 'light-fill'].map(k => roots[0][`--wp-${k}-rgb`]),
      ['accent', 'bg'].map(
        k => new RegExp(`@property --wp-${k} \\{[^}]*initial-value: rgb\\(([^)]*)\\)`).exec(css[0])[1]
      )
    ],
    [
      [amber.accent, amber.base, ...Object.values(amber.light)],
      [amber.accent, amber.base]
    ]
  );
  // Light mode changes the colors of <html>. An area that stays dark has its own (.wp-dark), so each one light mode
  // changes must be there too; and a color written out in numbers there would stay as it is on a light page.
  const block = (text, head) => new RegExp('^' + head + ' \\{([^}]*)\\}', 'm').exec(text)[1];
  const inDark = tokens(block(css[0], ':root, \\.wp-dark'));
  const inLight = tokens(block(css[0], ':root\\[data-wp-mode="light"\\]'));
  eq(
    'light mode: each color it changes, the areas that stay dark have of their own',
    Object.keys(inLight).filter(k => !(k in inDark)),
    []
  );
  eq(
    'light mode: ...and it changes each one that is written out',
    Object.keys(inDark).filter(k => /^(#|rgba?\(\d|\d+, \d+, \d+$)/.test(inDark[k]) && !(k in inLight)),
    []
  );
  // Every other rule takes its colors from those: one written out would be the same on a light page and a dark one.
  // Fine where the page is always dark (what lies over the picture), in a mask, and in a shadow or the shade
  // behind a dialog that light mode makes fainter.
  const ALWAYS_DARK =
    /^(?:body[.\w-]* )?(?:#wp-(?:stage|video|mini|subbox|status)\b|\.wp-(?:info|btn|tile|call-leave|dock|camcol|vbox|callmenu|stk|stktray|toast|fly|pop|stage|shot|lc-toast)(?![a-z]))|^body\.wp-chat-?float\b/;
  const FIXED = {
    '.wp-badge': 'color: #fff', // on red
    '.wp-newbar': 'color: #fff',
    '.wp-swatch': 'box-shadow: inset 0 0 0 1px rgba(0, 0, 0, .25)', // the edge of a color to pick
    '.wp-swatch-own': 'background: conic-gradient(' // any color
  };
  const written = text => {
    const out = [],
      open = [];
    let from = 0;
    text = text.replace(/\/\*[\s\S]*?\*\//g, '');
    for (let i = 0; i < text.length; i++) {
      if (!'{};'.includes(text[i])) continue;
      const bit = text.slice(from, i).trim().replace(/\s+/g, ' ');
      from = i + 1;
      if (text[i] === '{') {
        open.push(bit);
        continue;
      }
      const rule = open[open.length - 1] || '';
      if (text[i] === '}') open.pop();
      if (!/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(\s*\d|[:\s,(](?:white|black)\b(?!-)/i.test(bit)) continue;
      if (/^(?:-webkit-)?mask-image:|var\(--wp-(?:shadow|scrim)\)/.test(bit)) continue;
      if (/^--wp-/.test(bit) ? /^:root/.test(rule) : /^@property/.test(rule)) continue;
      if (rule.split(/, ?/).every(sel => ALWAYS_DARK.test(sel) || (sel in FIXED && bit.startsWith(FIXED[sel]))))
        continue;
      out.push(`${rule} { ${bit} }`);
    }
    return out;
  };
  eq('light mode: no rule of the page has a color written out', written(css[0]), []);
  eq('light mode: ...nor one of the chat', written(css[1]), []);
  eq('light mode: ...nor one of the guide', written(read('web/help.css')), []);
  eq(
    '(what that finds: words, a background, a shadow)',
    written(
      '.wp-panel { color: #fff; } .x { background: rgba(0, 0, 0, .5); } .y { box-shadow: 0 0 9px black; } .wp-tile { background: #000; } .z { white-space: nowrap; color: var(--wp-text); }'
    ),
    ['.wp-panel { color: #fff }', '.x { background: rgba(0, 0, 0, .5) }', '.y { box-shadow: 0 0 9px black }']
  );

  // Who chooses it: room.html's script, the same in the guide and in the harness that has the buttons
  const modeScripts = ['web/room.html', 'web/help.html', 'tests/harness/render-test-room-home.html'].map(
    p => /\/\/ Light or dark: [\s\S]*?\}\)\(\);/.exec(read(p))[0]
  );
  eq('light or dark: one script, the same in every page', new Set(modeScripts).size, 1);
  // a page opened with `kept` in the browser's storage, on a device set to light or not (null: it can't say)
  const opened = (kept, device) => {
    const heard = Object.create(null),
      attr = Object.create(null),
      on = (k, f) => (heard[k] = f);
    const media = device === null ? undefined : () => ({ matches: device, addEventListener: on });
    const get = kept instanceof Error ? () => { throw kept; } : () => kept; // prettier-ignore
    new Function('window', 'matchMedia', 'localStorage', 'document', modeScripts[0])(
      { matchMedia: media, addEventListener: on },
      media,
      { getItem: get },
      { documentElement: { setAttribute: (k, v) => (attr[k] = v), removeAttribute: k => delete attr[k] } }
    );
    return [attr['data-wp-mode'] || 'dark', Object.keys(heard).sort().join()];
  };
  const LISTENS = 'change,storage,wp-mode';
  eq(
    'light or dark, as a page opens: dark without a choice, whatever the device; the choice; or the device',
    [
      opened(null, true),
      opened('light', false),
      opened('auto', true),
      opened('auto', false),
      opened('dark', true),
      opened('auto', null),
      opened('light', null),
      opened(new Error('storage is off'), true)
    ],
    [
      ['dark', LISTENS],
      ['light', LISTENS],
      ['light', LISTENS],
      ['dark', LISTENS],
      ['dark', LISTENS],
      ['dark', 'storage,wp-mode'],
      ['light', 'storage,wp-mode'],
      ['dark', LISTENS]
    ]
  );
  eq(
    "palette: the default accent is the server's",
    /^ACCENT = "(#[0-9a-f]{6})"/m.exec(read('watchparty/room/party.py'))[1],
    colors.ACCENTS[0][1]
  );
}
// ---- the room page's base address: never another host's ----
{
  const html = require('fs').readFileSync(require('path').join(__dirname, '../../web/room.html'), 'utf8');
  const line = /window\.__WATCHPARTY_BASE = (location\.pathname[^;\n]*);/.exec(html)[1];
  const base = address => new Function('location', 'return ' + line)(new URL(address));
  eq(
    'base: at the root, under a sub-path, and a //host address stays on this site',
    [
      base('https://wp.example/room/abc123'),
      base('https://wp.example/'),
      base('https://wp.example/wp/room/abc123'),
      base('https://wp.example//evil.example/..%2fwp/room'),
      base('https://wp.example/\\evil.example/room')
    ],
    ['', '', '/wp', '/evil.example/..%2fwp', '/evil.example']
  );
}
const ranges = rs => ({ length: rs.length, start: i => rs[i][0], end: i => rs[i][1] });

// ---- a viewer's settings for a room are that room's only (2026-11-24) ----
{
  const mk = init => {
    const m = new Map(Object.entries(init || {}));
    return {
      get length() {
        return m.size;
      },
      key: i => [...m.keys()][i],
      getItem: k => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => {
        m.set(k, String(v));
      },
      removeItem: k => {
        m.delete(k);
      },
      m
    };
  };
  eq(
    "room settings: the room's, the browser's own, a longer key",
    ['wp_lc_ahead', 'wp_lc_lang:x', 'wp_room_vol', 'wp_lc_budget_gb', 'wp_lc_ahead2'].map(r.roomSetting),
    [true, true, false, false, false]
  );
  const the = 'wp_lc_stream_share wp_lc_quality wp_lc_play wp_lc_whole:x wp_room_bitrate wp_room_theme',
    not = 'wp_lc_store xwp_lc_play wp_room_bitrate2 wp_link';
  eq(
    'room settings: each of them, and what only looks like one',
    [(the + ' wp_room_audio_1 wp_room_sub_1').split(' ').every(r.roomSetting), not.split(' ').some(r.roomSetting)],
    [true, false]
  );
  const ls = mk();
  r.roomSettingPut(ls, 'aaaaaa', 'wp_lc_ahead', '5', 1);
  eq(
    'room settings: set in one, not in another',
    [
      r.roomSettingGet(ls, 'aaaaaa', 'wp_lc_ahead', 'd'),
      r.roomSettingGet(ls, 'bbbbbb', 'wp_lc_ahead', 'd'),
      r.roomSettingGet(ls, null, 'wp_lc_ahead', 'd')
    ],
    ['5', 'd', 'd']
  );
  r.roomSettingPut(ls, 'aaaaaa', 'wp_lc_ahead', null, 2);
  eq('room settings: taken off: the default', r.roomSettingGet(ls, 'aaaaaa', 'wp_lc_ahead', 'd'), 'd');
  r.roomSettingPut(ls, null, 'wp_lc_ahead', '1', 3);
  eq('room settings: no room, nothing written', ls.m.size, 1);
  ls.setItem('wp_room_set:bad', '{');
  eq('room settings: unreadable ones are the defaults', r.roomSettingGet(ls, 'bad', 'wp_lc_ahead', 'd'), 'd');
  // before: one value for every room. A room from then keeps it, a room made since doesn't get it
  const old = mk({ wp_lc_quality: 'full', wp_lc_ahead: '0', wp_room_vol: '1', wp_room_auth: 'x' });
  eq(
    'seed: a room made since: the defaults',
    [r.seedRoomSettings(old, 'newone', 2000, 1500000, 9), r.roomSettingGet(old, 'newone', 'wp_lc_quality', 'small')],
    [false, 'small']
  );
  eq(
    'seed: a room from before',
    [
      r.seedRoomSettings(old, 'oldone', 1000, 1500000, 9),
      r.roomSettingGet(old, 'oldone', 'wp_lc_quality', 'small'),
      r.roomSettingGet(old, 'oldone', 'wp_lc_ahead', '2'),
      r.roomSettingGet(old, 'oldone', 'wp_room_vol', '-')
    ],
    [true, 'full', '0', '-']
  );
  r.roomSettingPut(old, 'oldone', 'wp_lc_quality', 'small', 10);
  eq(
    'seed: once',
    [
      r.seedRoomSettings(old, 'oldone', 1000, 1500000, 11),
      r.roomSettingGet(old, 'oldone', 'wp_lc_quality', '-'),
      old.getItem('wp_lc_quality')
    ],
    [false, 'small', 'full']
  );
  const many = mk();
  for (let i = 0; i < r.SET_ROOMS_MAX + 5; i++) r.roomSettingPut(many, 'room' + i, 'wp_lc_ahead', '1', i);
  eq(
    'room settings: the rooms set longest ago go',
    [many.m.size, many.getItem('wp_room_set:room4'), !!many.getItem('wp_room_set:room5')],
    [r.SET_ROOMS_MAX, null, true]
  );
}

// ---- a listed movie's line in Settings, Shows ----
{
  const L = r.movieLine,
    GB = 1073741824;
  [
    ['whole, here', { copy: { state: 'done' } }, 'The whole movie is downloaded here'],
    [
      'whole, as a file',
      { copy: { state: 'downloading', pct: 40 }, how: 'original' },
      'Whole movie · 40% here · downloading'
    ],
    [
      'whole, in pieces so far',
      { want: true, copy: { state: 'none' }, roll: { held: 2 * GB, size: 4 * GB, fetching: true } },
      'Whole movie · 2.0 GB of 4.0 GB here · downloading'
    ],
    [
      "whole doesn't fit",
      { want: true, roll: { held: GB, need: 22 * GB, nofit: true } },
      'Whole movie needs 22.0 GB: more than Storage for copies leaves, so it comes in parts · 1.0 GB here'
    ],
    [
      'in parts',
      { roll: { held: GB, open: true, aheadS: 600 } },
      'In parts · 1.0 GB of it here, 10:00 ahead of the room'
    ],
    [
      'plays as it is',
      { how: 'original', copy: { state: 'none' } },
      'Plays as it is, so it downloads whole · not here yet'
    ],
    ['nothing yet', {}, 'In parts · not downloaded here yet'],
    ['nothing yet, whole', { want: true }, 'Whole movie · not downloaded here yet'],
    ['nothing yet, Streaming only', { streamOnly: true }, 'Not downloaded here yet (Streaming only)']
  ].forEach(([name, o, want]) => eq('movie: ' + name, L(o), want));
}

// ---- the shared clock: the shortest round trip wins ----
eq(
  'clock: best sample',
  r.clockOffset([
    { c: 1000, s: 5100, r: 1200 },
    { c: 2000, s: 6020, r: 2040 },
    { c: 3000, s: 7000, r: 3300 }
  ]),
  { offset: 4000, rtt: 40 }
);
eq('clock: none usable', r.clockOffset([{ c: 10, s: 0, r: 5 }]), null);
eq('clock: empty', r.clockOffset([]), null);

// ---- the page's own check of its socket (2026-11-09: one dead in both directions went unnoticed) ----
{
  const run = heards => {
    const live = { asked: 0 };
    return heards.map(h => r.liveCheck(live, h));
  };
  eq('live: a socket that answers is asked again each check', run([false, true, true, true]), [
    'ask',
    'ask',
    'ask',
    'ask'
  ]);
  eq('live: silence: given up after the question was out three checks', run([false, false, false, false]), [
    'ask',
    'wait',
    'wait',
    'dead'
  ]);
  eq('live: any frame in between starts over', run([false, false, false, true, false, false, false]), [
    'ask',
    'wait',
    'wait',
    'ask',
    'wait',
    'wait',
    'dead'
  ]);
  eq('live: it stays dead until someone starts over', run([false, false, false, false, false]).slice(3), [
    'dead',
    'dead'
  ]);
}

// ---- how the page lost its socket, for the server's join line (2026-11-10) ----
{
  const open = { openAt: 1000, heardAt: 61000 };
  eq(
    'lost: the browser reported the close',
    r.lostNote(open, { code: 1006, wasClean: false }, false, 63000, true, false),
    {
      at: 63000,
      how: 'close',
      code: 1006,
      clean: false,
      openMs: 62000,
      quietMs: 2000,
      online: true,
      hidden: false,
      tries: 0
    }
  );
  eq('lost: a quiet socket the page gave up itself', r.lostNote(open, null, true, 75000, false, true), {
    at: 75000,
    how: 'dead',
    code: null,
    clean: false,
    openMs: 74000,
    quietMs: 14000,
    online: false,
    hidden: true,
    tries: 0
  });
  eq(
    'lost: one that never opened, given up or closed',
    [
      r.lostNote({ openAt: 0, heardAt: 0 }, null, true, 5000, true, false).how,
      r.lostNote({ openAt: 0, heardAt: 0 }, { code: 1006 }, false, 5000, true, false).how
    ],
    ['connect', 'connect']
  );
  const lost = r.lostNote(open, { code: 1001, wasClean: true }, false, 63000, undefined, false);
  lost.tries = 3;
  eq('back: what the next hello carries', r.backNote(lost, 65600), {
    how: 'close',
    code: 1001,
    clean: true,
    awayMs: 2600,
    openMs: 62000,
    quietMs: 2000,
    tries: 3,
    online: true,
    hidden: false
  });
  eq('back: a clock that went backwards', r.backNote(lost, 100).awayMs, 0);
  // where the player is, for a drop's reconcile (timeline.py back)
  const P = (v, o) =>
    Object.assign(
      { item: 'a'.repeat(32), meta: {}, v: Object.assign({ currentTime: 61.23456, paused: false, readyState: 4 }, v) },
      o
    );
  eq('play: a moving picture', r.playNote(P(), 1700000000000.4), {
    item: 'a'.repeat(32),
    pos: 61.235,
    at: 1700000000000,
    playing: true
  });
  eq(
    'play: paused, starved or waiting on a click is not playing',
    [
      r.playNote(P({ paused: true }), 1).playing,
      r.playNote(P({ readyState: 2 }), 1).playing,
      r.playNote(P({}, { needGesture: true }), 1).playing
    ],
    [false, false, false]
  );
  eq(
    'play: no player to speak of',
    [
      r.playNote(null, 1),
      r.playNote(P({}, { v: null }), 1),
      r.playNote(P({}, { meta: null }), 1),
      r.playNote(P({ currentTime: NaN }), 1)
    ],
    [undefined, undefined, undefined, undefined]
  );
}

// ---- where the room is ----
const playing = { phase: 'playing', pos: 100, at: 50000 };
eq('target: before the start instant', r.targetPos(playing, 49000), 100);
eq('target: moving after it', r.targetPos(playing, 52500), 102.5);
eq('target: paused stays put', r.targetPos({ phase: 'paused', pos: 7, at: 0 }, 99999), 7);
eq('target: no timeline', r.targetPos(null, 1), 0);

// ---- drift: nudge the rate, seek when far ----
eq('drift: close enough', r.driftAction(0.03, 'hls'), { seek: false, rate: 1 });
eq('drift: ahead -> slower', r.driftAction(0.1, 'file'), { seek: false, rate: 0.95 });
eq('drift: behind -> faster', r.driftAction(-0.1, 'file'), { seek: false, rate: 1.05 });
eq('drift: capped at 8%', r.driftAction(0.9, 'file'), { seek: false, rate: 0.92 });
eq('drift: a file seeks past 1 s', r.driftAction(1.2, 'file'), { seek: true, rate: 1 });
eq('drift: HLS tolerates 2.5 s (a seek costs a segment)', r.driftAction(-2.0, 'hls'), { seek: false, rate: 1.08 });
eq('drift: HLS seeks past 2.5 s', r.driftAction(-2.6, 'hls'), { seek: true, rate: 1 });

// ---- ready for the start gate ----
eq('ready: a file is always', r.readyEnough(0, true), true);
eq('ready: a stream needs 2 s ahead', [r.readyEnough(1.9, false), r.readyEnough(2, false)], [false, true]);
eq(
  'ready: the tail of an item needs only what is left',
  [r.readyEnough(0.8, false, 1), r.readyEnough(0.8, false, 3), r.readyEnough(0, false, 0.2)],
  [true, false, true]
);
eq(
  'reachable: never past the end',
  [r.reachable(130, 120), r.reachable(50, 120), r.reachable(130, 0)],
  [119.95, 50, 130]
);
eq(
  'stall over: a second here, or what is left of the item',
  [
    r.stallOver(4, 0.9, false, 50, 100),
    r.stallOver(4, 1, false, 50, 100),
    r.stallOver(4, 0.55, false, 1350.9, 1351.45),
    r.stallOver(4, 0, false, 1351.45, 1351.45),
    r.stallOver(2, 30, false, 50, 100),
    r.stallOver(3, 0, true, 50, 100),
    r.stallOver(4, 0.9, false, 50, 0)
  ],
  [false, true, true, true, false, true, false]
);
eq(
  'ends at: what is left from now; kept while only the clocks differ; a pause or a seek moves it',
  [
    r.endsAt(0, 1000, 60, 100),
    r.endsAt(41000, 2400, 61, 100),
    r.endsAt(41000, 21000, 60, 100),
    r.endsAt(41000, 1000, 90, 100),
    r.endsAt(41000, 1000, 120, 100),
    r.endsAt(41000, 1000, 0, 0)
  ],
  [41000, 41000, 61000, 11000, 1000, 0]
);
// ---- how each player is doing, and what the others are told ----
{
  const rate = (...ends) => r.fillRate(ends.map((end, i) => ({ t: i * 5000, end })));
  eq(
    'fillRate: seconds in per second, once there is enough to go by',
    [
      rate(10),
      r.fillRate([
        { t: 0, end: 5 },
        { t: 4000, end: 9 }
      ]),
      rate(10, 12.5),
      rate(10, 10, 20)
    ],
    [null, null, 0.5, 1]
  );
  const ok = {
    ready: true,
    loaded: true,
    usualMs: 3000,
    tookMs: 1000,
    ahead: 60,
    need: 2,
    stalled: false,
    rate: 1.5,
    piece: null,
    now: 10000,
    stream: true,
    left: 900,
    was: 'ok'
  };
  const st = o => {
    const a = r.playerState(Object.assign({}, ok, o));
    return a.state + (a.eta === null ? '' : ' ' + a.eta);
  };
  [
    ['playing well', {}, 'ok'],
    ['gave up', { failed: true, stalled: true }, 'failed'],
    ['waits for a click', { click: true, ready: false }, 'click'],
    ['loading: what it usually takes, less so far', { ready: false, loaded: false }, 'loading 2'],
    ['loading longer than usual: no guess', { ready: false, loaded: false, tookMs: 5000 }, 'loading'],
    ['a first load here: no guess', { ready: false, loaded: false, usualMs: 0 }, 'loading'],
    [
      'stalled: one piece of the stream, less since the last',
      { stalled: true, ahead: 0, piece: { s: 6, dur: 3, at: 8000 } },
      'stalled 4'
    ],
    [
      'stalled: as many pieces as it takes',
      { stalled: true, ahead: 0, need: 8, piece: { s: 6, dur: 3, at: 8000 } },
      'stalled 16'
    ],
    ['stalled: by the speed it had', { stalled: true, ahead: 0, rate: 0.5 }, 'stalled 4'],
    ['stalled with nothing coming: no guess', { stalled: true, ahead: 0, rate: 0 }, 'stalled'],
    ['slower than it plays, nearly dry', { ahead: 6, rate: 0.5 }, 'low 12'],
    ['slower, with plenty here', { ahead: 60, rate: 0.5 }, 'ok'],
    ['little here, filling', { ahead: 3, rate: 1.4 }, 'ok'],
    ['little here, but that is all there is', { ahead: 6, rate: 0, left: 6 }, 'ok'],
    ['low stays low until it is well clear', { ahead: 14, rate: 0.7, was: 'low' }, 'low 47'],
    ['a copy is never low', { ahead: 6, rate: 0.5, stream: false }, 'ok']
  ].forEach(([n, o, want]) => eq('playerState: ' + n, st(o), want));

  const S = (state, eta) => ({ state, eta: eta === undefined ? null : eta });
  eq(
    'stateDue: a change, or an estimate well off',
    [
      r.stateDue(null, S('ok'), 0),
      r.stateDue(null, S('loading', 3), 0),
      r.stateDue({ state: 'stalled', eta: 10, at: 0 }, S('ok'), 100),
      r.stateDue({ state: 'stalled', eta: 10, at: 0 }, S('stalled', 5), 5000),
      r.stateDue({ state: 'stalled', eta: 10, at: 0 }, S('stalled', 12), 5000),
      r.stateDue({ state: 'stalled', eta: 10, at: 0 }, S('stalled', 20), 1000),
      r.stateDue({ state: 'stalled', eta: null, at: 0 }, S('stalled', 8), 4000),
      r.stateDue({ state: 'ok', eta: null, at: 0 }, S('ok'), 60000)
    ],
    [false, true, true, false, true, false, true, false]
  );
  const users = [
    { user: 'bob', name: 'Bob', state: 'stalled', eta: 10 },
    { user: 'cat', name: 'Cat', state: 'failed', eta: null },
    { user: 'cat', name: 'Cat', state: 'ok', eta: null },
    { user: 'old', name: 'Old' }
  ];
  eq(
    'stateOf: run down since it came; the tab that plays counts; none from an older page',
    [
      r.stateOf(users, 'bob', 1000, 5000),
      r.stateOf(users, 'bob', 1000, 20000).eta,
      r.stateOf(users, 'cat', 0, 0).state,
      r.stateOf(users, 'old', 0, 0)
    ],
    [{ state: 'stalled', eta: 6, name: 'Bob' }, null, 'ok', null]
  );

  const W = (states, sinceMs) => ({ states: new Map(Object.entries(states)), sinceMs: sinceMs || 0 });
  const wait = { item: 'i', phase: 'waiting', why: 'buffering', by: 'bob', byNick: 'Bob' };
  const start = { item: 'i', phase: 'starting', waitingFor: [{ user: 'bob', name: 'Bob' }] };
  const both = Object.assign({}, start, {
    waitingFor: [
      { user: 'alice', name: 'Al' },
      { user: 'bob', name: 'Bob' }
    ]
  });
  const drop = Object.assign({}, wait, { why: 'dropped' });
  const bob = (state, eta) => ({ bob: Object.assign(S(state, eta), { name: 'Bob' }) });
  [
    ['a stall says how long', wait, W(bob('stalled', 6.4)), 'Waiting for Bob (buffering)… about 6 s'],
    ['a long one, rounded', wait, W(bob('stalled', 43)), 'Waiting for Bob (buffering)… about 45 s'],
    ['no estimate: nothing at first', wait, W(bob('stalled'), 3000), 'Waiting for Bob (buffering)…'],
    ['...then how long it has been', wait, W(bob('stalled'), 12400), 'Waiting for Bob (buffering)… 12 s so far'],
    ['a drop: never a guess', drop, W(bob('stalled', 5), 9000), 'Waiting for Bob to come back… 9 s so far'],
    ['a start', start, W(bob('loading', 3)), 'Starting when Bob is ready… about 3 s'],
    [
      'a start waiting for two: the slower',
      both,
      W(Object.assign({ alice: S('loading', 7) }, bob('loading', 3))),
      'Starting when you and Bob are ready… about 7 s'
    ],
    ['...one of them unknown', both, W(bob('loading', 3)), 'Starting when you and Bob are ready…'],
    ['a click is needed there', start, W(bob('click')), 'Starting when Bob has clicked on their page…'],
    ['from an older page: as before', start, undefined, 'Starting when Bob is ready…']
  ].forEach(([n, tl, w, want]) => eq('statusLine: ' + n, r.statusLine(tl, 'alice', w), want));

  const T = (states, ms) =>
    r.troubleLine(new Map(Object.entries(states)), 'alice', new Map([['bob', ms === undefined ? 5000 : ms]]));
  eq(
    'troubleLine: while the room plays',
    [
      T(bob('ok')),
      T(bob('loading', 4)),
      T(bob('loading', 4), 500),
      T(bob('low', 12)),
      T(bob('low', 25)),
      T(bob('failed')),
      T(bob('failed'), 40000),
      T(bob('away'), 4200),
      T(Object.assign({ alice: S('low', 22) }, bob('low', 12))),
      T({ alice: S('loading', 3) })
    ],
    [
      '',
      "Bob's video is loading… about 4 s",
      '',
      "Bob's video is running low. It may stop to load in about 10 s.",
      '',
      "Bob's video stopped working. The room goes on without it.",
      '',
      'Bob lost the connection. Reconnecting… 4 s',
      'This video comes in slower than it plays. It may stop to load in about 20 s.',
      ''
    ]
  );
  eq('usualLoad: a running average', [r.usualLoad(0, 2000), r.usualLoad(2000, 4000)], [2000, 2600]);
}
// ---- the call's half of the info view: never for an item coming on or changing (2026-12-15: over and back) ----
eq(
  'slot: the lobby, and a card the room sits paused on',
  [
    { mode: 'lobby', was: false },
    { mode: null, was: true },
    { mode: 'card', was: false, phase: 'starting', heldMs: 0 },
    { mode: 'card', was: false, phase: 'playing', heldMs: 0 },
    { mode: 'card', was: false, phase: 'paused', heldMs: 500 },
    { mode: 'card', was: false, phase: 'paused', heldMs: 2000 },
    { mode: 'card', was: true, phase: 'starting', heldMs: 0 }
  ].map(r.slotTakes),
  [true, false, false, false, false, true, true]
);
{
  const tl = { phase: 'playing', queue: ['j'] };
  eq(
    'ahead: due a minute before the countdown can start, with something next',
    [r.aheadDue(tl, 29, 90), r.aheadDue(tl, 30, 90), r.aheadDue({ queue: [] }, 80, 90), r.aheadDue(tl, 80, null)],
    [false, true, false, false]
  );
  const o = { here: false, left: 60, ahead: 10, link: 40e6, now: 0, need: 8e6 };
  const fits = over => r.aheadFits(Object.assign({}, o, over));
  eq('ahead: a fast link carries the next file beside this one', fits({}), true);
  eq('ahead: never on a link that barely carries this one', [fits({ link: 20e6 }), fits({ now: 9e6 })], [false, false]);
  eq(
    'ahead: nor with this one near dry, or rates unknown',
    [fits({ ahead: 3 }), fits({ need: 0 }), fits({ link: 0 })],
    [false, false, false]
  );
  eq(
    'ahead: a slow link will do once this one is all here, or on this disk',
    [fits({ link: 2e6, ahead: 59.8 }), fits({ link: 0, here: true })],
    [true, true]
  );
}
eq(
  'title: a quick card leaves its words over the picture a moment, a long one nothing',
  [r.titleLinger(true, 400), r.titleLinger(true, 9000), r.titleLinger(false, 400)],
  [2200, 0, 0]
);
eq(
  'bank: a stream that ran dry again waits for more',
  [
    r.bankWant(2, 0, 1000),
    r.bankWant(2, 1, 1000),
    r.bankWant(1, 2, 1000),
    r.bankWant(2, 5, 1000),
    r.readyEnough(7, false, 0, 8),
    r.readyEnough(7, false, 5, 8),
    r.stallOver(4, 7, false, 0, 0, 8)
  ],
  [2, 2, 8, 15, false, true, false]
);
const twoRanges = ranges([
  [0, 30],
  [40, 50]
]);
eq(
  'ahead: in one of two ranges, between them, past them',
  [5, 35, 45, 60].map(t => r.bufferAhead(twoRanges, t)),
  [25, 0, 5, 0]
);

// ---- ready at a start whose buffer begins a little late (2026-11-10: Chrome plays across the gap; the room never called it ready) ----
eq('startAhead: as bufferAhead when the place is buffered', r.startAhead(ranges([[0, 30]]), 10, true), 20);
eq(
  'startAhead: a player that can play counts it, from where it begins',
  r.startAhead(ranges([[0.423, 24.423]]), 0, true),
  24
);
eq('startAhead: not for a player that cannot play yet', r.startAhead(ranges([[0.423, 24.423]]), 0, false), 0);
eq('startAhead: nor a range further off than a start gap', r.startAhead(ranges([[1.5, 30]]), 0, true), 0);
eq('startAhead: nor one behind the place', r.startAhead(ranges([[0, 5]]), 9, true), 0);
eq(
  'startAhead: such a start is ready enough',
  r.readyEnough(r.startAhead(ranges([[0.8, 24]]), 0, true), false, 100),
  true
);

// ---- a player the browser paused while the room plays ----
{
  const tl = { phase: 'playing', pos: 0, at: 1000 },
    s = o => Object.assign({ paused: true, ended: false, nearEnd: false, needGesture: false, failed: false }, o);
  eq('resume: paused while the room plays', r.resumeDue(tl, 5000, s()), true);
  eq('resume: not one that plays', r.resumeDue(tl, 5000, s({ paused: false })), false);
  eq('resume: not before the start instant (apply holds it there)', r.resumeDue(tl, 900, s()), false);
  eq(
    'resume: not at the end (play() there starts over)',
    [r.resumeDue(tl, 5000, s({ ended: true })), r.resumeDue(tl, 5000, s({ nearEnd: true }))],
    [false, false]
  );
  eq(
    'resume: not one waiting for a click, nor one that gave up',
    [r.resumeDue(tl, 5000, s({ needGesture: true })), r.resumeDue(tl, 5000, s({ failed: true }))],
    [false, false]
  );
  eq(
    'resume: not while the room is paused or waiting',
    ['paused', 'waiting', 'starting', 'loading'].map(phase => r.resumeDue({ phase, pos: 0, at: 0 }, 5000, s())),
    [false, false, false, false]
  );
  eq('resume: no timeline', r.resumeDue(null, 5000, s()), false);
}

// ---- a seek flag whose 'seeked' never came ----
eq('seekStuck: the player is not seeking and a second has gone', r.seekStuck(true, false, 1000), true);
eq('seekStuck: a seek still under way is left alone, however long', r.seekStuck(true, true, 600000), false);
eq('seekStuck: not at once (seeked is on its way)', r.seekStuck(true, false, 200), false);
eq('seekStuck: no flag', r.seekStuck(false, false, 5000), false);

// ---- a load's time: only while the page is looked at ----
{
  const w = { ms: 0, at: 0 };
  eq('visibleMs: the first look counts nothing', r.visibleMs(w, 10000, false), 0);
  eq('visibleMs: a second on', r.visibleMs(w, 11000, false), 1000);
  eq(
    'visibleMs: hidden time is not counted',
    [r.visibleMs(w, 12000, true), r.visibleMs(w, 500000, true)],
    [1000, 1000]
  );
  eq('visibleMs: nor the time a tab slept, once it is back', r.visibleMs(w, 900000, false), 3000);
  eq('lateLoad: once more, then it gives up', [r.lateLoad(0), r.lateLoad(1), r.lateLoad(2)], ['again', 'fail', 'fail']);
}

// ---- a jump out of what a Jellyfin stream has loaded: a fresh load, not a second encode's pieces ----
{
  const b = ranges([[260.6, 370]]);
  eq('farSeek: 4:24 back to 0:00 (2026-12-09)', r.farSeek(b, 264.3, 0, true, true), true);
  eq('farSeek: far ahead, past what is loaded', r.farSeek(b, 264.3, 900, true, true), true);
  eq('farSeek: inside what is loaded stays a seek', r.farSeek(b, 264.3, 330, true, true), false);
  eq('farSeek: just past its end stays a seek', r.farSeek(b, 300, 370.8, true, true), false);
  eq('farSeek: a little ahead is the same encode', r.farSeek(b, 366, 374, true, true), false);
  // 2026-12-15: "back 10 s" twice; the second was a hair under 10 s off
  const second = ranges([[2906.9, 2936.94]]);
  eq('farSeek: back out of what is loaded, by under 10 s', r.farSeek(second, 2910.8, 2900.9, true, true), true);
  eq('farSeek: the same from the drift loop stays a seek', r.farSeek(second, 2910.8, 2900.9, true), false);
  eq(
    'farSeek: into a hole between two encodes',
    r.farSeek(
      ranges([
        [0, 20],
        [40, 90]
      ]),
      45,
      38,
      true,
      true
    ),
    true
  );
  eq('farSeek: not when no piece is in yet', r.farSeek(b, 264.3, 0, false, true), false);
  eq('farSeek: a load just begun (nothing loaded) stays a seek', r.farSeek(ranges([]), 0, 264.3, true, true), false);
}

// ---- a player standing at a hole ----
{
  const b = ranges([
    [2899.68, 2936.94],
    [2938.72, 3310]
  ]);
  eq('atHole: in it (2026-12-15)', r.atHole(b, 2938.1), true);
  eq('atHole: at its edge, where a player stalls', r.atHole(b, 2936.85), true);
  eq('atHole: well before it', r.atHole(b, 2930), false);
  eq('atHole: past it', r.atHole(b, 2939), false);
  eq('atHole: at the end of what is loaded', r.atHole(b, 3310), false);
  eq('atHole: what is loaded is far off (a load under way)', r.atHole(ranges([[300, 400]]), 100), false);
  eq('atHole: nothing loaded', r.atHole(ranges([]), 0), false);
}

// ---- a Jellyfin stream's pieces at their real time ----
{
  const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const box = (t, ...b) => {
    const body = b.flat();
    return [...u32(body.length + 8), ...[...t].map(c => c.charCodeAt(0)), ...body];
  };
  const ab = bytes => new Uint8Array(bytes).buffer;
  const zeros = n => Array(n).fill(0);
  const trak = (id, scale, kind, v1) =>
    box(
      'trak',
      box('tkhd', v1 ? [1, 0, 0, 0, ...zeros(16)] : zeros(12), u32(id), zeros(8)),
      box(
        'mdia',
        box('mdhd', v1 ? [1, 0, 0, 0, ...zeros(16)] : zeros(12), u32(scale), zeros(4)),
        box(
          'hdlr',
          zeros(8),
          [...kind].map(c => c.charCodeAt(0)),
          zeros(4)
        )
      )
    );
  const init = ab([...box('ftyp', zeros(8)), ...box('moov', trak(1, 24000, 'vide'), trak(2, 48000, 'soun', true))]);
  const traf = (id, at) => {
    const hi = Math.floor(at / 4294967296);
    return box('traf', box('tfhd', zeros(4), u32(id)), box('tfdt', [1, 0, 0, 0], u32(hi), u32(at - hi * 4294967296)));
  };
  const piece = (...t) => ab([...box('moof', ...t), ...box('mdat', zeros(4))]);
  const tracks = r.pieceTracks(init);
  eq('pieceTracks', Object.fromEntries(tracks), { 1: 24000, 2: 48000 });
  eq('pieceTracks: not an init', [r.pieceTracks(ab(zeros(4))), r.pieceTracks(piece())], [null, null]);
  eq('pieceTime: its sound first', r.pieceTime(piece(traf(1, 24000 * 2891), traf(2, 48000 * 2890.5)), tracks), 2890.5);
  eq('pieceTime: its picture first', r.pieceTime(piece(traf(1, 24000 * 90), traf(2, 48000 * 90.5)), tracks), 90);
  eq('pieceTime: no sound, by its picture', r.pieceTime(piece(traf(1, 24000 * 2891)), tracks), 2891);
  eq('pieceTime: past 32 bits', r.pieceTime(piece(traf(2, 48000 * 100000)), tracks), 100000);
  eq('pieceTime: the AAC frame before 0', r.pieceTime(piece(traf(2, -1024)), tracks), -1024 / 48000);
  eq('pieceTime: nothing to read', r.pieceTime(ab(zeros(40)), tracks), null);
  eq('pieceStart: the keyframe before its place', r.pieceStart(2891.67, 0, 2897.9), 2891.67);
  eq('pieceStart: an item that begins at 1.4 s', r.pieceStart(13.4, 1.4, 12), 12);
  eq('pieceStart: a clock of its own: left to hls.js', r.pieceStart(95443, 0, 12), null);
  eq('pieceStart: no time', r.pieceStart(null, 0, 12), null);

  // the loader: the init, then each piece placed before hls.js hears of it
  const run = (frags, fail) => {
    const seen = [];
    const Base = function () {
      this.stats = {};
      this.load = function (ctx, conf, cb) {
        if (fail) cb.onError({ code: 500 });
        else cb.onSuccess({ data: ctx.data }, this.stats, ctx);
      };
    };
    const L = r.trueTimeLoader(Base);
    frags.forEach(f => {
      f.start = f.playlistOffset;
      f.setStart = at => (f.start = at);
      const l = new L({});
      l.load(
        { frag: f, data: f.data },
        {},
        {
          onSuccess: () => seen.push(f.start),
          onError: () => seen.push('error')
        }
      );
    });
    return seen;
  };
  const I = { sn: 'initSegment', data: init, playlistOffset: 0 };
  const P = (sn, at, data) => ({ sn, playlistOffset: sn * 3, data: data || piece(traf(2, 48000 * at)) });
  eq('trueTimeLoader: joined mid-movie', run([I, P(965, 2889), P(966, 2892)]).slice(1), [2889, 2892]);
  // (Jellyfin 12.0 to 12.4: an encode's first piece has its sound from 0.5 s after its picture)
  eq(
    'trueTimeLoader: a piece whose sound begins late has its picture in its place',
    run([I, P(30, 0, piece(traf(1, 24000 * 90), traf(2, 48000 * 90.5))), P(31, 93)]).slice(1),
    [90, 93]
  );
  eq('trueTimeLoader: from the start', run([I, P(0, 0, piece(traf(2, -1024))), P(1, 3)]).slice(1), [0, 3]);
  eq('trueTimeLoader: an item that begins late', run([I, P(0, 1.5), P(1, 4.5)]).slice(1), [0, 3]);
  eq('trueTimeLoader: no init seen, or not fMP4: left', run([P(965, 2889), I, P(9, 0, ab(zeros(8)))]), [2895, 0, 27]);
  eq('trueTimeLoader: errors pass', run([I], true), ['error']);
}

// ---- a Jellyfin stream that never gets ready: loaded again, once (2026-12-09) ----
{
  const s = o =>
    r.readyStuck(
      Object.assign(
        { phase: 'starting', sent: false, stuck: true, stream: true, needGesture: false, failed: false, ms: 25000 },
        o
      )
    );
  eq('readyStuck: stuck 25 s of looked-at time while the room waits', [s({}), s({ phase: 'loading' })], [true, true]);
  eq('readyStuck: not before', s({ ms: 24999 }), false);
  eq('readyStuck: not once ready was sent', s({ sent: true }), false);
  eq('readyStuck: not when it is playable at the start (only short of buffer)', s({ stuck: false }), false);
  eq('readyStuck: a copy or a movie in pieces waits for its download', s({ stream: false }), false);
  eq('readyStuck: a page waiting for a click waits for it', s({ needGesture: true }), false);
  eq('readyStuck: nor a player that failed', s({ failed: true }), false);
  eq(
    'readyStuck: nor while the room plays or is paused',
    [s({ phase: 'playing' }), s({ phase: 'paused' }), s({ phase: 'waiting' })],
    [false, false, false]
  );
}

// ---- hls.js fatal errors: a recovery that held is forgotten ----
{
  const run = errs => {
    const st = { net: 0, media: 0, pos: null };
    return errs.map(e => r.hlsRecovery(st, e[0], e[1]));
  };
  eq(
    'hls: five network recoveries at one place, then it fails',
    run([
      ['net', 10],
      ['net', 10],
      ['net', 10],
      ['net', 10],
      ['net', 10],
      ['net', 10]
    ]),
    ['net', 'net', 'net', 'net', 'net', 'fail']
  );
  eq(
    'hls: three media recoveries at one place',
    run([
      ['media', 10],
      ['media', 10.5],
      ['media', 11],
      ['media', 11]
    ]),
    ['media', 'media', 'media', 'fail']
  );
  eq(
    'hls: blips far apart over a long movie never add up',
    run([0, 1, 2, 3, 4, 5, 6, 7].map(i => ['net', 600 * i])),
    [0, 1, 2, 3, 4, 5, 6, 7].map(() => 'net')
  );
  eq(
    'hls: network trouble no longer uses up the media recoveries',
    run([
      ['net', 10],
      ['net', 10],
      ['net', 10],
      ['media', 10]
    ]),
    ['net', 'net', 'net', 'media']
  );
  eq(
    'hls: a loop stuck at one place still ends',
    run([
      ['media', 50],
      ['media', 50],
      ['media', 50],
      ['media', 79],
      ['media', 50]
    ]).slice(3),
    ['fail', 'fail']
  );
  eq('hls: another kind of fatal error fails', run([['', 0]]), ['fail']);
}

// ---- a movie in pieces: seconds on disk, for call.js ----
eq('pieces: what is here, unbroken', r.piecesHere({ aheadS: 340, done: true }, 100, 7200), 340);
eq('pieces: still short of the end of a finished conversion', r.piecesHere({ aheadS: 30, done: true }, 7100, 7200), 30);
eq('pieces: all that is left is here -> the safe line', r.piecesHere({ aheadS: 30, done: true }, 7170, 7200), 120);
eq('pieces: rounded down a second short still counts', r.piecesHere({ aheadS: 29, done: true }, 7170, 7200), 120);
eq(
  'pieces: still converting, the end of what is here is no end',
  r.piecesHere({ aheadS: 30, done: false }, 7170, 7200),
  30
);
eq('pieces: unknown end', r.piecesHere({ aheadS: 30, done: true }, 7170, 0), 30);
eq('pieces: no info yet', r.piecesHere(null, 0, 7200), 0);
eq('pieces: the line is the one every script has', r.PIECES_SAFE_S, PIECES_SAFE_S);

// ---- subtitles: who draws what ----
eq(
  'subs: kinds',
  ['ass', 'SSA', 'PGSSUB', 'hdmv_pgs_subtitle', 'dvdsub', 'subrip', 'mov_text', 'vtt', 'eia_608'].map(r.subtitleKind),
  ['ass', 'ass', 'pgs', 'pgs', 'burn', 'text', 'text', 'text', null]
);
const vtt =
  'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.500 align:middle\n<i>Hello</i> &amp; welcome\n\n00:01:02.25 --> 00:01:04.000\nTwo\nlines\n\nbad --> cue\nnope\n';
const cues = r.parseVtt(vtt);
eq('vtt: parsed, tags and entities gone', cues, [
  { start: 1, end: 3.5, text: 'Hello & welcome' },
  { start: 62.25, end: 64, text: 'Two\nlines' }
]);
eq(
  'vtt: what shows when',
  [r.cuesAt(cues, 0.5), r.cuesAt(cues, 1), r.cuesAt(cues, 3.5), r.cuesAt(cues, 63)],
  ['', 'Hello & welcome', '', 'Two\nlines']
);
eq(
  'vtt: overlapping cues stack',
  r.cuesAt(r.parseVtt('WEBVTT\n\n00:00.000 --> 00:05.000\nA\n\n00:01.000 --> 00:02.000\nB\n'), 1.5),
  'A\nB'
);
eq('vtt: hours', r.parseVtt('WEBVTT\n\n01:00:00.000 --> 01:00:01.000\nH\n')[0].start, 3600);

// ---- the device profile ----
const can = { hevc: true, vp9: true, av1: false, mkv: true };
const p = r.roomProfile(can, false, 8e6);
eq('profile: bitrate cap', [p.MaxStreamingBitrate, p.MaxStaticBitrate], [8e6, 8e6]);
eq('profile: HEVC stays in HLS', p.TranscodingProfiles[0].VideoCodec.split(',').indexOf('hevc') >= 0, true);
eq(
  'profile: after the browser refused HEVC, H.264 only',
  r.roomProfile(can, true).TranscodingProfiles[0].VideoCodec,
  'h264'
);

// ---- the volume boost's soft clipper: linear below 0.6, bounded by ±1, odd ----
{
  const c = r.clipCurve(1.5, 4097),
    at = x => c[Math.round(((x / 1.5 + 1) / 2) * 4096)]; // the curve at sound level x
  eq(
    'clip: linear below 0.6',
    [at(0), at(0.3), at(-0.5)].map(x => +x.toFixed(3)),
    [0, 0.3, -0.5]
  );
  eq(
    'clip: peaks rounded, never past 1',
    [at(1.5) < 1, at(1.5) > 0.95, at(1) < 1, at(1) > 0.85],
    [true, true, true, true]
  );
  eq('clip: symmetric', +(at(1.2) + at(-1.2)).toFixed(6), 0);
}

// ---- subtitle sync (subsync.py's answers) ----
{
  // Show A's file: an external subtitle numbered first, then eng + jpn sound (production numbering)
  const showB = {
    MediaStreams: [
      { Index: 0, Type: 'Subtitle', IsExternal: true },
      { Index: 1, Type: 'Video' },
      { Index: 2, Type: 'Audio', Language: 'eng' },
      { Index: 3, Type: 'Audio', Language: 'jpn' },
      { Index: 4, Type: 'Audio', Language: 'fre', IsExternal: true },
      { Index: 5, Type: 'Audio', Language: 'ger' }
    ]
  };
  eq(
    "sync: the track's place among the file's sound streams",
    [2, 3, 4, 5, 9].map(i => r.audioPos(showB, i)),
    [0, 1, -1, 2, -1]
  );
  // the sign: ffsubsync's file (moved by x) shows what the original shows with the room's offset
  const srt = '﻿1\r\n00:00:10,000 --> 00:00:12,000\r\nHello\r\n\r\n2\r\n00:01:00,500 --> 00:01:02,000\r\nThere\r\n';
  const orig = r.parseVtt(srt);
  eq("sync: ffsubsync's SRT (BOM, CRLF, index lines) parses", orig, [
    { start: 10, end: 12, text: 'Hello' },
    { start: 60.5, end: 62, text: 'There' }
  ]);
  for (const x of [-46.58, 2.5]) {
    const moved = orig.map(c => ({ start: c.start + x, end: c.end + x, text: c.text }));
    const ts = [0, 9, 11, 12.5, 56, 59, 61, 63.5].map(t => t + Math.max(0, x));
    eq(
      "sync: the room's offset for a move of " + x + ' s shows the same',
      ts.map(t => r.cuesAt(orig, t + r.toRoomOffset(x))),
      ts.map(t => r.cuesAt(moved, t))
    );
  }
  eq('sync: no -0', Object.is(r.toRoomOffset(0), 0), true);
  // what the timing row says
  const done = (offset, scale, key) => ({ state: 'done', offset, scale, key: key || 'k'.repeat(24), fmt: 'srt' });
  eq('sync view: nothing asked', r.syncView(null, 0, null, null), null);
  eq('sync view: checking', r.syncView({ state: 'running' }, 0, null, null).act, null);
  eq(
    'sync view: failed says why',
    r.syncView({ state: 'failed', error: 'sound' }, 0, null, null).text,
    "Couldn't check the subtitles against the sound (sound)."
  );
  eq("sync view: another episode's lines: nothing to apply", r.syncView({ state: 'failed', error: 'mismatch' }, 0), {
    text: "These subtitles don't match what's said: they may be another episode's. Try another track.",
    act: null,
    hint: true
  });
  eq('sync view: late by the sound', r.syncView(done(-2.34, 1), 0, null, null), {
    text: 'The subtitles are 2.3 s late for this sound.',
    act: 'apply',
    hint: true,
    short: 'Subtitles 2.3 s late'
  });
  eq(
    'sync view: counts the offset already set',
    r.syncView(done(-2.34, 1), 3, null, null).text,
    'The subtitles are 0.7 s early for this sound.'
  );
  eq('sync view: in step, nothing to do', r.syncView(done(-2.34, 1), 2.3, null, null), {
    text: 'In step with this sound.',
    act: null,
    hint: false
  });
  eq('sync view: in step after an Apply here: Undo', r.syncView(done(-2.34, 1), 2.34, null, 0).act, 'undo');
  eq('sync view: a drift wants the synced file', r.syncView(done(1.1, 1.0427), 0, null, null), {
    text: 'The subtitles drift against this sound (×1.043).',
    act: 'apply',
    hint: true,
    short: 'Subtitles drift from the sound'
  });
  eq('sync view: the synced file playing: Undo', r.syncView(done(1.1, 1.0427), 0, 'k'.repeat(24), null), {
    text: 'Synced to this sound (they ran ×1.043).',
    act: 'undo',
    hint: false
  });
}

// ---- will Jellyfin's offer sound here (production 2026-10-31: an E-AC3 MKV offered for direct play) ----
const eac3 = {
  MediaStreams: [
    { Index: 0, Type: 'Video', Codec: 'hevc' },
    { Index: 1, Type: 'Audio', Codec: 'eac3', IsDefault: true }
  ]
};
const twoA = {
  MediaStreams: [
    { Index: 1, Type: 'Audio', Codec: 'aac' },
    { Index: 2, Type: 'Audio', Codec: 'ac3', IsDefault: true },
    { Index: 3, Type: 'Audio', Codec: 'flac', IsExternal: true, IsDefault: true }
  ]
};
const aud = codec => ({ MediaStreams: [{ Index: 1, Type: 'Audio', Codec: codec }] });
[
  ['direct play of E-AC3 is silent', eac3, false],
  ["a file whose default track isn't its first: what it plays isn't known, so not direct", twoA, false],
  ['direct play of AAC', aud('AAC'), true],
  ['direct play of Opus', aud('opus'), true],
  ['direct play of no sound at all', { MediaStreams: [{ Index: 0, Type: 'Video', Codec: 'h264' }] }, true]
].forEach(([name, ms, want]) => eq('sound: ' + name, r.directSoundOk(ms, p), want));
const withUrl = (ms, u) => Object.assign({}, ms, { TranscodingUrl: u }),
  tu = q => withUrl(eac3, '/videos/x/master.m3u8?VideoCodec=h264&' + q + '&TranscodeReasons=AudioCodecNotSupported');
[
  ['a stream that makes AAC', tu('AudioCodec=aac&AudioStreamIndex=1'), true],
  ['a stream that would copy the E-AC3', tu('AudioCodec=eac3,aac&AudioStreamIndex=1'), false],
  ['a stream that would make E-AC3', tu('AudioCodec=eac3'), false],
  [
    'copies a listed decodable source (AAC track 1 of twoA)',
    withUrl(twoA, '/m.m3u8?AudioCodec=ac3%2Caac&AudioStreamIndex=1'),
    true
  ],
  ['no AudioCodec in the URL: Jellyfin decides', withUrl(eac3, '/m.m3u8?x=1'), true]
].forEach(([name, ms, want]) => eq('sound: ' + name, r.streamSoundOk(ms, p), want));
// ---- which track a direct-played file sounds like (production 2026-11-10: Show A S2 played Japanese under "English - Default") ----
{
  const v = { Index: 0, Type: 'Video', Codec: 'hevc' };
  const mixed = {
    MediaStreams: [
      v,
      { Index: 1, Type: 'Audio', Codec: 'opus', Language: 'jpn' },
      { Index: 2, Type: 'Audio', Codec: 'opus', Language: 'eng', IsDefault: true },
      { Index: 3, Type: 'Subtitle', Language: 'eng', IsDefault: true }
    ]
  };
  const agree = {
    MediaStreams: [
      v,
      { Index: 1, Type: 'Audio', Codec: 'aac', Language: 'eng', IsDefault: true },
      { Index: 2, Type: 'Audio', Codec: 'aac', Language: 'jpn' }
    ]
  };
  const none = {
    MediaStreams: [
      v,
      { Index: 1, Type: 'Audio', Codec: 'aac', Language: 'jpn' },
      { Index: 2, Type: 'Audio', Codec: 'aac', Language: 'eng' }
    ]
  };
  const one = {
    MediaStreams: [
      { Index: 0, Type: 'Subtitle', IsExternal: true },
      v,
      { Index: 2, Type: 'Audio', Codec: 'aac', Language: 'eng', IsDefault: true }
    ]
  };
  const ext = {
    MediaStreams: [
      v,
      { Index: 1, Type: 'Audio', Codec: 'aac', Language: 'jpn' },
      { Index: 2, Type: 'Audio', Codec: 'flac', IsExternal: true, IsDefault: true }
    ]
  };
  const idx = ms => {
    const t = r.directSound(ms);
    return t ? t.Index : null;
  };
  eq(
    'direct sound: first and default-flagged differ (MKV plays the first, MP4 the flagged): not known',
    idx(mixed),
    null
  );
  eq(
    'direct sound: they agree / none flagged / one track / an external one flagged',
    [idx(agree), idx(none), idx(one), idx(ext)],
    [1, 1, 2, 1]
  );
  eq('direct sound: no sound at all', [idx({ MediaStreams: [v] }), idx({})], [null, null]);
  eq("direct sound: the dual-audio file isn't played as is", r.directSoundOk(mixed, p), false);
  eq(
    "profile: Jellyfin streams a file's other sound tracks (jellyfin-web's rule)",
    p.CodecProfiles.filter(c => c.Type === 'VideoAudio').map(c =>
      c.Conditions.map(x => x.Property + ' ' + x.Condition + ' ' + x.Value)
    ),
    [['IsSecondaryAudio Equals false']]
  );
  // a show's sound, saved by language: Show A numbers its tracks differently by season
  const s1 = {
    MediaStreams: [
      v,
      { Index: 2, Type: 'Audio', Language: 'eng' },
      { Index: 3, Type: 'Audio', Language: 'jpn' },
      { Index: 1, Type: 'Subtitle' }
    ]
  };
  eq(
    'show sound: by language, per episode',
    [
      r.roomSoundPick(mixed, 'jpn'),
      r.roomSoundPick(s1, 'jpn'),
      r.roomSoundPick(mixed, 'eng'),
      r.roomSoundPick(s1, 'eng')
    ],
    [1, 3, 2, 2]
  );
  eq(
    "show sound: an old index counts only if it's a sound track here",
    [r.roomSoundPick(mixed, '1'), r.roomSoundPick(s1, '1'), r.roomSoundPick(s1, '3')],
    [1, null, 3]
  );
  eq(
    "show sound: nothing saved, or a language it hasn't",
    [
      r.roomSoundPick(mixed, ''),
      r.roomSoundPick(mixed, null),
      r.roomSoundPick(mixed, 'fra'),
      r.roomSoundPick(null, 'jpn')
    ],
    [null, null, null, null]
  );
  eq(
    'show sound: a pick saves its language, else its index',
    [
      r.roomSoundSave(mixed, 1),
      r.roomSoundSave(mixed, 2),
      r.roomSoundSave({ MediaStreams: [{ Index: 4, Type: 'Audio', Language: 'und' }] }, 4),
      r.roomSoundSave(null, 5)
    ],
    ['jpn', 'eng', '4', '5']
  );
  // a show's subtitles, saved as what the track is (a multi-part series: downloads first, own tracks after)
  const sub = (Index, Language, o) => Object.assign({ Index, Type: 'Subtitle', Language }, o);
  const dl = i => sub(i, 'eng', { IsExternal: true, IsHearingImpaired: true });
  const own = (i, l, c) => sub(i, l, { Title: l.slice(0, 2), Codec: c || 'subrip' });
  const e16 = { MediaStreams: [dl(0), dl(1), own(4, 'eng'), own(5, 'ger')] };
  const e17 = { MediaStreams: [dl(0), own(3, 'eng'), own(4, 'ger')] };
  const picked = r.roomSubSave(e16, 4);
  eq(
    "show subtitles: the file's own English, whatever its number",
    [r.roomSubPick(e17, picked), r.roomSubPick(e16, picked), r.roomSubPick(e17, r.roomSubSave(e16, 5))],
    [3, 4, 4]
  );
  eq('show subtitles: a downloaded track stays one', r.roomSubPick(e17, r.roomSubSave(e16, 1)), 0);
  eq(
    "show subtitles: the same language when it's the only one; none in it: the default",
    [
      r.roomSubPick({ MediaStreams: [dl(0)] }, picked),
      r.roomSubPick({ MediaStreams: [own(2, 'ger')] }, picked),
      r.roomSubPick(null, picked)
    ],
    [0, null, null]
  );
  eq(
    'show subtitles: off, nothing saved, an old index, one this file has no subtitle at',
    ['-1', '', null, '4', '9'].map(s => r.roomSubPick(e17, s)),
    [-1, null, null, 4, null]
  );
  eq('show subtitles: off and a track with no language save as they are', r.roomSubSave(e16, -1), '-1');
  const signs = sub(2, 'eng', { Title: 'Signs', IsForced: true });
  const epA = { MediaStreams: [signs, sub(3, 'eng', { Title: 'Full' })] };
  const epB = { MediaStreams: [sub(2, 'eng', { Title: 'Full' }), sub(3, 'eng', { Title: 'Signs', IsForced: true })] };
  eq(
    'show subtitles: full or signs',
    [2, 3].map(i => r.roomSubPick(epB, r.roomSubSave(epA, i))),
    [3, 2]
  );
  eq(
    "a track nobody picked: the file's own before a download (a multi-part episode: Jellyfin's default was 0)",
    [r.ownSub(e16, 0), r.ownSub(e16, 1), r.ownSub(e16, 5), r.ownSub(e16, -1), r.ownSub(e16, null), r.ownSub(null, 0)],
    [4, 4, 5, -1, null, 0]
  );
  eq(
    'a track nobody picked: the download stays when the own one is another language, pictures, or signs',
    [
      own(3, 'ger'),
      own(3, 'eng', 'PGSSUB'),
      own(3, 'eng', 'dvdsub'),
      sub(3, 'eng', { Codec: 'ass', Title: 'Signs & Songs' }),
      sub(3, 'eng', { Codec: 'subrip', IsForced: true })
    ].map(t => r.ownSub({ MediaStreams: [dl(0), t] }, 0)),
    [0, 0, 0, 0, 0]
  );
}
// ---- the Subtitles list ----
{
  const ms = {
    DefaultSubtitleStreamIndex: 0,
    MediaStreams: [
      { Index: 0, Type: 'Subtitle', Codec: 'subrip', Language: 'eng', DisplayTitle: 'English - SRT', IsExternal: true },
      { Index: 1, Type: 'Video', Codec: 'h264' },
      { Index: 2, Type: 'Audio', Codec: 'aac', DisplayTitle: 'English' },
      { Index: 3, Type: 'Subtitle', Codec: 'eia_608', DisplayTitle: 'Captions' },
      { Index: 4, Type: 'Subtitle', Codec: 'ass', Language: 'eng' },
      { Index: 5, Type: 'Subtitle', Codec: 'dvdsub' }
    ]
  };
  eq('subtitle choices: Off, then what this page can show, by name', r.subtitleChoices(ms, -1), {
    offered: [
      { index: -1, name: 'Off' },
      { index: 0, name: 'English - SRT' },
      { index: 4, name: 'eng' },
      { index: 5, name: 'Track 5 (burned in)' }
    ],
    chosen: -1
  });
  eq(
    "subtitle choices: the one picked; no pick, or one that isn't a subtitle here: the default (the file's own track)",
    [5, 0, null, undefined, 2, 9].map(pick => r.subtitleChoices(ms, pick).chosen),
    [5, 0, 4, 4, 4, 4]
  );
  const closed = { Index: 6, Type: 'Subtitle', Codec: 'eia_608' }; // (captions in the picture: this page draws none)
  const withClosed = { MediaStreams: [...ms.MediaStreams, closed], DefaultSubtitleStreamIndex: 6 };
  eq(
    "subtitle choices: a track that can't be shown is never chosen: the default's place is Off, a pick's the default",
    [
      r.subtitleChoices(withClosed, null).chosen,
      r.subtitleChoices(withClosed, 6).chosen,
      r.subtitleChoices({ ...withClosed, DefaultSubtitleStreamIndex: 4 }, 6).chosen
    ],
    [-1, -1, 4]
  );
  eq(
    'subtitle choices: no default, no source yet',
    [r.subtitleChoices({ MediaStreams: ms.MediaStreams }, null).chosen, r.subtitleChoices(undefined, 5)],
    [-1, { offered: [{ index: -1, name: 'Off' }], chosen: -1 }]
  );
}
// ---- the lists in the bar ----
{
  const ms = {
    DefaultAudioStreamIndex: 1,
    MediaStreams: [
      { Index: 1, Type: 'Audio', DisplayTitle: 'Japanese' },
      { Index: 2, Type: 'Audio', DisplayTitle: 'English' },
      { Index: 3, Type: 'Subtitle', Codec: 'subrip', DisplayTitle: 'Text' },
      { Index: 4, Type: 'Subtitle', Codec: 'ass', DisplayTitle: 'Styled' }
    ]
  };
  const on = { item: 'i1', loading: false, ms, sound: 2, audioPick: 1, subPick: 3 },
    was = r.tracksOf(on, r.NO_TRACKS);
  const look = t => [t.item, t.sounds.length, t.sound, t.subs.map(s => s.kind), t.sub, r.kindOn(t)];
  eq('lists: the sound that plays, not the one asked for, and the subtitle to start with', look(was), [
    'i1',
    2,
    2,
    [null, 'text', 'ass'],
    3,
    'text'
  ]);
  eq('lists: the subtitle that is on', look(r.tracksOf({ ...on, subNow: 4 }, was)).slice(4), [4, 'ass']);
  eq('lists: off', look(r.tracksOf({ ...on, subNow: -1 }, was)).slice(4), [-1, null]);
  eq('lists: nothing on', r.tracksOf(null, was), r.NO_TRACKS);
  const again = { item: 'i1', loading: true, audioPick: 1, subPick: 4 };
  eq('lists: the same item loaded again keeps them, and has what was picked at once', look(r.tracksOf(again, was)), [
    'i1',
    2,
    1,
    [null, 'text', 'ass'],
    4,
    'ass'
  ]);
  eq(
    'lists: loaded again without a pick, or with one of a track it has not: as it was',
    [
      { ...again, audioPick: null, subPick: undefined },
      { ...again, audioPick: -1, subPick: 9 }
    ].map(p => look(r.tracksOf(p, was)).filter((_, i) => i === 2 || i === 4)),
    [
      [2, 3],
      [2, 3]
    ]
  );
  eq(
    'lists: another item has none before it is known',
    look(r.tracksOf({ ...again, item: 'i2', ms, subPick: 3 }, was)),
    ['i2', 0, null, [], -1, null]
  );
}
// ---- what the page says to what it shows ----
{
  const { createShown, say } = require('../../web/src/room/shown.ts');
  const { bar } = createShown();
  let heard = 0;
  bar.subscribe(() => heard++);
  const next = { on: true, title: 'Next episode: Two' };
  say(bar, { going: true, next });
  say(bar, { going: true, next: { ...next }, tracks: { ...r.NO_TRACKS, sounds: [] } });
  eq('shown: said again, it is no change', [heard, bar.get().next === next], [1, true]);
  say(bar, { going: false, next: { ...next } });
  eq('shown: only what changed is new', [heard, bar.get().going, bar.get().next === next], [2, false, true]);
}
eq(
  'profile: subtitles as the room draws them',
  p.SubtitleProfiles.map(s => s.Format + ':' + s.Method),
  ['vtt:External', 'ass:External', 'ssa:External', 'pgssub:External', 'dvdsub:Encode', 'dvbsub:Encode']
);
eq('profile: no cap: above every level', r.roomProfile(can, false).MaxStreamingBitrate > r.LEVELS[0], true);
const fakeVideo = yes => ({ canPlayType: t => (yes.some(y => t.indexOf(y) !== -1) ? 'probably' : '') });
eq('probe: canPlayType', r.probeCan(fakeVideo(['hvc1', 'matroska'])), {
  hevc: true,
  vp9: false,
  av1: false,
  mkv: true
});

// ---- rooms and the page ----
const id = r.newRoomId(() => 0.5);
eq('room id: 10 unambiguous chars', [id.length, /^[a-km-np-z2-9]+$/.test(id)], [10, true]);
eq(
  'room id: from the path',
  [
    r.roomIdFrom('/room/k3x9q2m7pa'),
    r.roomIdFrom('/watchparty/room/k3x9q2m7pa/'),
    r.roomIdFrom('/room'),
    r.roomIdFrom('/room/AB'),
    r.roomIdFrom('/room/../x')
  ],
  ['k3x9q2m7pa', 'k3x9q2m7pa', null, null, null]
);
eq('time', [r.fmtTime(0), r.fmtTime(65.9), r.fmtTime(3725), r.fmtTime(-3)], ['0:00', '1:05', '1:02:05', '0:00']);
const tl = o =>
  Object.assign({ item: 'a'.repeat(32), pos: 754, phase: 'paused', by: 'bob', byNick: 'Bob', why: 'pause' }, o);
const wf = (...u) => u.map(x => ({ user: x, name: x === 'cara' ? 'Cara' : x }));
[
  ['someone paused', {}, 'Bob paused at 12:34'],
  ['you', {}, 'You paused at 12:34', 'bob'],
  ['buffering', { phase: 'waiting', why: 'buffering' }, 'Waiting for Bob (buffering)…'],
  ['my own buffering', { phase: 'waiting', why: 'buffering' }, 'Waiting for your player to catch up…', 'bob'],
  ['start gate', { phase: 'starting' }, 'Starting when everyone is ready…'],
  ['start gate names who', { phase: 'starting', waitingFor: wf('cara') }, 'Starting when Cara is ready…'],
  ['start gate, me', { phase: 'starting', waitingFor: wf('alice') }, 'Starting when your player is ready…'],
  [
    'start gate, me and two',
    { phase: 'starting', waitingFor: wf('bob', 'alice', 'cara') },
    'Starting when you, bob and Cara are ready…'
  ],
  ['loading names who', { phase: 'loading', waitingFor: wf('bob', 'cara') }, 'Loading… waiting for bob and Cara.'],
  ['loading, nobody listed', { phase: 'loading' }, 'Loading…'],
  ['moved', { why: 'seek', pos: 60 }, 'Bob moved to 1:00'],
  ['loaded paused', { why: 'load', by: 'alice' }, 'Paused at 12:34'],
  ['ended', { why: 'ended' }, 'Finished.'],
  ['playing says nothing', { phase: 'playing', why: 'play' }, ''],
  ['nothing loaded', { item: null, phase: 'idle' }, 'Nothing playing. Search above to start something.']
].forEach(([name, o, want, me = 'alice']) => eq('status: ' + name, r.statusLine(tl(o), me), want));

// ---- chat lines for the room's timeline ----
// (a note is plain text and the name of the Material icon its pop-up shows: never an emoji)
const n = (o, me, title) => r.timelineNote(tl(o), me || 'alice', title);
const ni = (o, me, title) => [n(o, me, title).icon, n(o, me, title).text];
[
  ['pause', { why: 'pause' }, 'pause', 'Bob paused at 12:34'],
  ['my own', { why: 'pause', by: 'alice', byNick: 'Ali' }, 'pause', 'You paused at 12:34'],
  ['seek', { why: 'seek', pos: 90 }, 'fast_forward', 'Bob jumped to 1:30'],
  ['play from the top', { why: 'play', pos: 0 }, 'play_arrow', 'Bob started it'],
  ['resume', { why: 'play' }, 'play_arrow', 'Bob resumed at 12:34'],
  ['buffering', { why: 'buffering' }, 'hourglass_empty', 'Waiting for Bob (buffering)'],
  ['my own buffering', { why: 'buffering', by: 'alice' }, 'hourglass_empty', 'Waiting for you (buffering)'],
  ['a load, its title in', { why: 'load' }, 'movie', 'Bob put on Airplane!', 'alice', 'Airplane!'],
  ['next', { why: 'next' }, 'movie', 'Next up: Show — S1E2 Two', 'alice', 'Show — S1E2 Two'],
  ['a returner behind lines up', { why: 'recon', pos: 90 }, 'wifi', 'Bob came back behind: lining up at 1:30'],
  ['a drop', { phase: 'waiting', why: 'dropped' }, 'wifi_off', 'Bob dropped'],
  ['my own drop', { phase: 'waiting', why: 'dropped' }, 'wifi_off', 'You dropped', 'bob'],
  ['nothing for resume', { why: 'resume' }, '', null]
].forEach(([name, o, icon, text, me, title]) => eq('note: ' + name, ni(o, me, title), [icon, text]));
eq('note: a load waits for its title', [n({ why: 'load' }).text, n({ why: 'load' }).needsTitle], [null, true]);
eq(
  'note: the gate around one action is one line (same key)',
  n({ why: 'play', phase: 'starting' }).key,
  n({ why: 'play', phase: 'playing' }).key
);
eq('note: nothing loaded', r.timelineNote({ item: null }, 'a').text, null);
eq(
  'title',
  [
    r.itemTitle({ Type: 'Episode', SeriesName: 'Show A', ParentIndexNumber: 2, IndexNumber: 1, Name: 'Pilot' }),
    r.itemTitle({ Type: 'Movie', Name: 'Airplane!' }),
    r.itemTitle(null)
  ],
  ['Show A — S2E1 Pilot', 'Airplane!', '']
);

// ---- the room's shows: what downloads ----
const ep = (id, s, e) => ({ Id: id, ParentIndexNumber: s, IndexNumber: e, Name: 'N' + id });
eq(
  "plan: every show's next episode first, then the seconds",
  r.downloadPlan([[ep('a1', 1, 1), ep('a2', 1, 2)], [ep('b1', 2, 4), ep('b2', 2, 5)], []], 2).map(x => x.Id),
  ['a1', 'b1', 'a2', 'b2']
);
eq(
  'plan: n per show, no repeats',
  r.downloadPlan([[ep('a1'), ep('a2'), ep('a3')], [ep('a1')]], 1).map(x => x.Id),
  ['a1']
);
eq('plan: none', r.downloadPlan([], 3), []);
eq('episode label', [r.epLabel(ep('x', 2, 4)), r.epLabel(null)], ['S2E4 Nx', '']);
eq(
  'badges',
  [
    { state: 'done' },
    { state: 'downloading', pct: 40 },
    { state: 'downloading', pct: null },
    { state: 'partial', pct: 12 },
    { state: 'stale' },
    { state: 'none' },
    null
  ].map(r.copyBadge),
  ['✓', '40%↓', '↓', '12%', '!', '·', '']
);

// ---- the stream's speed and the bar's download line ----
const smp = [
  { t: 5, bps: 9e6 },
  { t: 10, bps: 1e6, shared: true },
  { t: 20, bps: 4e6 },
  { t: 30, bps: 0.5e6, shared: true }
];
eq(
  'cleanBps: samples since t0, none loaded while a download shared the link',
  [r.cleanBps(smp, 8), r.cleanBps(smp, 0), r.cleanBps(smp, 25)],
  [[4e6], [9e6, 4e6], []]
);
eq('median', [[3, 1, 2], [], [5, 1]].map(r.median), [2, null, 5]);
eq(
  'download line',
  [
    r.dlText(null),
    r.dlText({ name: 'WP Show — S1E4 Four', pct: 37 }),
    r.dlText({ name: 'WP Show — S1E5', pct: null, share: true }),
    r.dlText({ name: 'Airplane!', pct: 3 })
  ],
  ['', '↓ S1E4 37%', '↓ S1E5 (alongside)', '↓ Airplane! 3%']
);

// ---- the homepage ----
eq(
  'ago',
  [r.ago(30), r.ago(600), r.ago(3 * 3600), r.ago(5 * 86400)],
  ['just now', '10 min ago', '3 h ago', '5 days ago']
);
const items = new Map([
    ['m1', { Type: 'Movie', Name: 'Airplane!' }],
    ['s1', { Type: 'Series', Name: 'Frasier' }],
    ['s2', { Type: 'Series', Name: 'Cheers' }],
    ['s3', { Type: 'Series', Name: 'Taxi' }]
  ]),
  room = (people, phase, active = 0, item = 'm1', shows) => ({ people, item, phase, active, shows });
[
  ["people and what's on", room(['alice', 'bob'], 'playing'), 100, 'alice, bob here · watching Airplane!'],
  ['paused', room(['alice'], 'paused'), 100, 'alice here · on Airplane!'],
  ['empty', room([], undefined, 1000, null), 8200, 'Nothing on yet · used 2 h ago'],
  ['empty, left at an item', room([], 'paused', 1000), 8200, 'Airplane! · used 2 h ago'],
  [
    'empty, its shows',
    room([], undefined, 1000, null, [{ series: 's1' }, { movie: 'm1' }]),
    8200,
    'Frasier, Airplane! · used 2 h ago'
  ],
  [
    'empty, many shows',
    room([], undefined, 1000, null, [{ series: 's1' }, { series: 's2' }, { series: 's3' }, { movie: 'm1' }]),
    1000,
    'Frasier, Cheers and 2 more · used just now'
  ],
  ["empty, its shows' names not in yet", room([], undefined, 1000, null, [{ series: 'x9' }]), 1000, 'used just now']
].forEach(([name, o, now, want]) => eq('card: ' + name, r.cardLine(o, items, now), want));
[
  ['two here, watching', room(['alice', 'bob'], 'playing'), 100, true, 'alice and bob are here', 'Watching Airplane!'],
  ['three here, paused', room(['a', 'b', 'c'], 'paused'), 100, true, 'a, b and c are here', 'Paused on Airplane!'],
  ['one here, paused', room(['alice'], 'paused'), 100, true, 'alice is here', 'Paused on Airplane!'],
  ['empty', room([], 'paused', 1000), 8200, false, 'No one here · last used 2 h ago', 'Left off at Airplane!'],
  ['waiting for someone', room(['a'], 'waiting'), 1, true, 'a is here', 'Starting Airplane!'],
  ['nothing on', room([], undefined, 1000, null), 1000, false, 'No one here · last used just now', 'Nothing on yet'],
  [
    'its shows',
    room([], undefined, 1000, null, [{ series: 's2' }]),
    1000,
    false,
    'No one here · last used just now',
    'Cheers'
  ]
].forEach(([name, o, now, live, who, on]) => eq('hero: ' + name, r.heroLines(o, items, now), { live, who, on }));

// ---- the room info view: pictures, facts, who's here (shapes from a real Jellyfin 10.11 item) ----
const sampleEp = {
  Id: 'e1',
  Type: 'Episode',
  Name: 'Chapter Three',
  ParentIndexNumber: 2,
  IndexNumber: 3,
  ProductionYear: 2017,
  OfficialRating: 'TV-MA',
  CommunityRating: 8.424,
  RunTimeTicks: 14520830000,
  Genres: ['Animation', 'Action', 'Adventure', 'Drama'],
  ImageTags: { Primary: 'p1' },
  BackdropImageTags: [],
  ParentLogoItemId: 's1',
  ParentLogoImageTag: 'lg',
  ParentBackdropItemId: 's1',
  ParentBackdropImageTags: ['bd'],
  ParentThumbItemId: 's1',
  ParentThumbImageTag: 'th'
};
eq("art: an episode takes its series' logo and backdrop", r.infoArt(sampleEp), {
  backdrop: { id: 's1', type: 'Backdrop', tag: 'bd', index: 0 },
  logo: { id: 's1', type: 'Logo', tag: 'lg', index: null },
  thumb: { id: 's1', type: 'Thumb', tag: 'th', index: null }
});
eq(
  "art: no backdrop anywhere: an episode's still",
  r.infoArt({ Id: 'e2', Type: 'Episode', ImageTags: { Primary: 'p' } }).backdrop,
  { id: 'e2', type: 'Primary', tag: 'p', index: null }
);
eq("art: a movie's poster is never its backdrop", r.infoArt({ Id: 'm', Type: 'Movie', ImageTags: { Primary: 'p' } }), {
  backdrop: null,
  logo: null,
  thumb: null
});
eq(
  'art: no thumb: the backdrop stands in',
  r.infoArt({ Id: 's', Type: 'Series', ImageTags: { Logo: 'l' }, BackdropImageTags: ['b'] }).thumb,
  { id: 's', type: 'Backdrop', tag: 'b', index: 0 }
);
eq('art: none for nothing', r.infoArt(null), { backdrop: null, logo: null, thumb: null });
eq(
  'image url',
  r.imageUrl('https://jf', { id: 's1', type: 'Backdrop', tag: 'bd', index: 0 }, 1920),
  'https://jf/Items/s1/Images/Backdrop/0?tag=bd&maxWidth=1920&quality=85'
);
eq(
  'image url: no index',
  r.imageUrl('https://jf', { id: 's1', type: 'Logo', tag: 'a b', index: null }, 800),
  'https://jf/Items/s1/Images/Logo?tag=a%20b&maxWidth=800&quality=85'
);
eq('image url: none', r.imageUrl('https://jf', null, 800), null);
eq(
  'runtime',
  [r.runtimeText(14520830000), r.runtimeText(67200000000), r.runtimeText(72000000000), r.runtimeText(0)],
  ['24 min', '1 h 52 min', '2 h', '']
);
const meta = o => r.infoMeta(o).map(x => x.k + ' ' + x.t),
  show = (y, o) => Object.assign({ Type: 'Series', ProductionYear: y }, o);
eq('meta: an episode', meta(sampleEp), [
  'year 2017',
  'rating TV-MA',
  'score ★ 8.4',
  'runtime 24 min',
  'genres Animation, Action, Adventure'
]);
eq(
  "meta: a show's run (ended, still going, one year; no runtime), a premiere date only",
  [
    meta(show(2013, { Status: 'Ended', EndDate: '2022-04-04T07:00:00Z', RunTimeTicks: 1e10 })),
    meta(show(2022, { Status: 'Continuing' })),
    meta(show(2019, { Status: 'Ended', EndDate: '2019-12-01' })),
    meta({ Type: 'Movie', PremiereDate: '1980-07-02T00:00:00Z' })
  ],
  [['year 2013–2022'], ['year 2022–'], ['year 2019'], ['year 1980']]
);
eq(
  'episode place',
  [
    r.episodePlace(sampleEp),
    r.episodePlace({ Type: 'Episode', ParentIndexNumber: 0, IndexNumber: 2 }),
    r.episodePlace({ Type: 'Movie' })
  ],
  ['Season 2, episode 3', 'Special 2', '']
);
[
  [['Alice'], 'Just you here so far'],
  [['Alice', 'Bob'], 'You and Bob are here'],
  [['Bob', 'Alice', 'Carol'], 'You, Bob and Carol are here'],
  [['Alice', 'Bob', 'Carol', 'Dan'], 'You, Bob, Carol and Dan are here'],
  [['Alice', 'Bob', 'Carol', 'Dan', 'Eve'], 'You, Bob, Carol and 2 others are here'],
  [[], 'Just you here so far']
].forEach(([names, want]) => eq('here: ' + names.length + ' names', r.hereLine(names, 'Alice'), want));
eq(
  'call line',
  [
    r.callLine([]),
    r.callLine(['Bob']),
    r.callLine(['Bob', 'Carol']),
    r.callLine(['Bob', 'Carol', 'Dan']),
    r.callLine(['Bob', 'Carol', 'Dan', 'Eve'])
  ],
  [
    '',
    'Bob is in a call',
    'Bob and Carol are in a call',
    'Bob, Carol and Dan are in a call',
    'Bob, Carol and 2 others are in a call'
  ]
);

// ---- room-sync.js as it is served, on a stub of the page: what the viewer's socket really carried ----
{
  const runSync = new Function('window', 'document', fs.readFileSync(path.join(WEB_DIST, 'room-sync.js'), 'utf8'));
  const noDocument = { hidden: false, addEventListener() {}, removeEventListener() {} };
  const load = over => {
    const sent = [];
    const R = Object.assign(
      {
        ...r,
        jf: () => Promise.resolve({}),
        item: () => Promise.resolve({}),
        msg() {},
        playerBack() {},
        sendCopyState() {},
        sNow: () => 100000,
        status() {},
        shown: createShown(),
        renderBar() {},
        ready() {},
        duckLease() {},
        up: true,
        send: f => {
          if (!R.up) return false;
          sent.push(f);
          return true;
        },
        sentReadyRev: -1,
        sentEndedRev: -1,
        sentNextRev: -1,
        waitOn: false,
        me: 'alice',
        HOLDERS: [],
        usualLoadMs: () => 0,
        infoState() {},
        aheadTick() {},
        dropAhead() {},
        infoShown: () => false,
        itemInfo: () => null,
        askItem() {},
        renderInfo() {},
        tel() {},
        dropFrame() {},
        feedCopies() {}
      },
      over
    );
    const window = { __wpRoomApp: R, addEventListener: (type, f) => type === 'focus' && (focused = f) };
    let focused;
    runSync(window, global.document ?? noDocument);
    return { R, sent, focus: () => focused() };
  };
  /** `does`, with the clock `ms` on. */
  const later = (ms, does) => {
    const now = Date.now;
    Date.now = () => now() + ms;
    try {
      does();
    } finally {
      Date.now = now;
    }
  };
  const stalled = () => ({ currentTime: 50, duration: 100, readyState: 2, paused: false, buffered: ranges([]) });
  const TL = { item: 'i', phase: 'playing', pos: 0, at: 1000, rev: 7 };

  // Played: the room moving on counts as watched only for a player that was watching
  {
    const moved = { item: 'j', phase: 'starting', pos: 0, at: 0, rev: 8, why: 'next', queue: [] };
    const live = load({ TL, P: { item: 'i', v: stalled(), meta: true }, loadItem() {}, stopItem() {} });
    const was = live.R.P;
    live.R.onTimeline(Object.assign({}, moved), false);
    eq('Played: a live frame marks the player that was on', was.done, true);
    const gave = load({ TL, P: { item: 'i', v: stalled(), meta: true }, failed: true, loadItem() {}, stopItem() {} });
    const had = gave.R.P;
    gave.R.onTimeline(Object.assign({}, moved), false);
    eq('Played: a player that gave up is not', !!had.done, false);
    const back = load({ TL, P: { item: 'i', v: stalled(), meta: true }, loadItem() {}, stopItem() {} });
    const old = back.R.P;
    back.R.onTimeline(Object.assign({}, moved), true);
    eq('Played: nor one that was away (a joined frame)', !!old.done, false);
  }

  // the status line, redrawn twice a second as the waits count: what it must not wipe, and who it names
  {
    const v = { currentTime: 50, duration: 900, readyState: 4, paused: false, buffered: ranges([[0, 200]]) };
    const realNow = Date.now;
    let at = 1e6,
      line = null;
    const told = [];
    Date.now = () => at;
    try {
      const { R } = load({
        TL,
        P: { item: 'i', v, meta: true, kind: 'file', hadPicture: true, t0: 0 },
        status: t => (line = t),
        sendCopyState: () => {
          told.push(R.sayHealth(false).state);
          R.sayHealth(true);
        }
      });
      const run = ms => {
        for (const end = at + ms; at < end;) {
          at += 250;
          R.tick();
        }
      };
      run(2000);
      eq('line: all well: nothing said, nothing sent', [line, told], ['', []]);
      R.HOLDERS = [{ user: 'bob', name: 'Bob', state: 'stalled', eta: 9 }];
      R.holdersAt = at;
      R.heardStates();
      run(1000);
      eq('line: a blink of theirs is not worth a line', line, '');
      run(1000);
      eq('line: ...a longer one is, its estimate run down', line, "Bob's video is loading… about 7 s");
      R.offline = true;
      run(1000);
      eq('line: a dropped socket stays said', line, 'Reconnecting…');
      R.rejoined();
      run(1000);
      eq('line: back: theirs is forgotten until they say it again', line, '');
      R.failed = true;
      run(1000);
      eq('line: a change of this player is told, once', told, ['failed']);
      R.failed = false;
      run(1000);
      eq('line: ...and so is its end', told, ['failed', 'ok']);
    } finally {
      Date.now = realNow;
    }
  }

  // a stream that keeps running dry loads more before it goes on, but the room doesn't wait for that for good
  {
    const realNow = Date.now;
    let at = 1e6;
    Date.now = () => at;
    try {
      const v = {
        currentTime: 50,
        duration: 900,
        readyState: 4,
        paused: false,
        buffered: ranges([
          [0, 53],
          [53.6, 90]
        ])
      };
      const x = load({
        TL: Object.assign({}, TL, { phase: 'waiting', why: 'buffering', by: 'alice', pos: 50 }),
        P: { item: 'i', v, meta: true, kind: 'hls', hadPicture: true, t0: 0 }
      });
      const over = ms => {
        for (const end = at + ms; at < end;) {
          at += 250;
          x.R.tick();
        }
        return !x.R.waitOn;
      };
      const dry = () => {
        x.R.waitOn = false;
        x.R.TL.phase = 'playing';
        v.readyState = 2;
        x.R.sayStalled(v);
        v.readyState = 4;
        x.R.TL.phase = 'waiting';
      };
      dry();
      eq('bank: the first stall is over with a second here', [x.sent.length > 0, over(500)], [true, true]);
      dry();
      eq('bank: the second waits for more, here short of a hole', over(20000), false);
      eq('bank: ...but not for good', over(12000), true);
    } finally {
      Date.now = realNow;
    }
  }

  // 2026-11-10 review: what could hold the room for good
  {
    // a start whose buffer begins 0.4 s in: Chrome is ready to play it, and now the room hears so
    const v = {
      currentTime: 0,
      duration: 100,
      readyState: 4,
      paused: true,
      seeking: false,
      buffered: ranges([[0.423, 24.4]]),
      pause() {}
    };
    const { R, sent } = load({
      TL: { item: 'i', phase: 'loading', pos: 0, at: 0, rev: 3 },
      P: { v, meta: true, duration: 100, kind: 'hls' }
    });
    R.tick();
    eq('start gap: tl-ready goes', sent, [{ type: 'tl-ready', rev: 3 }]);
  }
  {
    // 2026-12-15: a stall with 0.55 s of the episode left never cleared (it wanted 1 s ahead)
    const v = {
      currentTime: 1350.9,
      duration: 1351.45,
      readyState: 4,
      paused: true,
      buffered: ranges([[1300, 1351.45]])
    };
    const { R, sent } = load({
      TL: { item: 'i', phase: 'waiting', pos: 1350.9, at: 0, rev: 5 },
      P: { item: 'i', v, meta: true, duration: 1351.45, kind: 'hls' },
      waitOn: true
    });
    R.tick();
    eq('a stall at the very end clears', sent, [{ type: 'tl-wait', rev: 5, on: false }]);
  }
  {
    // the browser paused the player while the room plays: tick plays it again (apply() only runs on a frame)
    let plays = 0;
    const v = {
      currentTime: 99,
      duration: 1000,
      readyState: 4,
      paused: true,
      ended: false,
      seeking: false,
      buffered: ranges([[0, 500]]),
      play() {
        plays++;
        this.paused = false;
      }
    };
    const { R } = load({ TL, P: { v, meta: true, duration: 1000, kind: 'file' } });
    R.tick();
    R.tick();
    eq('paused by the browser: played again, once', plays, 1);
    const w = Object.assign({}, v, { paused: true, currentTime: 999.5 });
    let again = 0;
    w.play = () => {
      again++;
    };
    const end = load({ TL, P: { v: w, meta: true, duration: 1000, kind: 'file' } });
    end.R.tick();
    eq('paused at the end: left alone (play() there starts over)', again, 0);
    const g = Object.assign({}, v, { paused: true });
    let asked = 0;
    g.play = () => {
      asked++;
    };
    const held = load({ TL, P: { v: g, meta: true, duration: 1000, kind: 'file', needGesture: true } });
    held.R.tick();
    eq('waiting for a click: left alone', asked, 0);
  }
  {
    // a seek whose 'seeked' never came no longer holds tl-ready
    const v = {
      currentTime: 10,
      duration: 100,
      readyState: 4,
      paused: true,
      seeking: false,
      buffered: ranges([[40, 90]]),
      pause() {}
    };
    const { R, sent } = load({
      TL: { item: 'i', phase: 'starting', pos: 50, at: 0, rev: 4 },
      P: { v: { ...v }, meta: true, duration: 100, kind: 'file' }
    });
    R.apply(); // seeks to 50
    later(5000, R.tick);
    eq(
      'stuck seek flag: let go, and the start hears ready',
      [R.seeking, sent.filter(f => f.type === 'tl-ready').length],
      [false, 1]
    );
    const u = Object.assign({}, v, { seeking: true });
    const busy = load({
      TL: { item: 'i', phase: 'starting', pos: 50, at: 0, rev: 4 },
      P: { v: u, meta: true, duration: 100, kind: 'file' }
    });
    busy.R.apply();
    later(5000, busy.R.tick);
    eq('a seek the player is still in: the flag stays', [busy.R.seeking, busy.sent.length], [true, 0]);
  }
  // 2026-12-09: a paused jump from 4:24 back to 0:00 on a Jellyfin stream loads it again at 0:00, and
  // so does a short one back out of what's loaded (2026-12-15); one inside it, or a copy, stays a seek
  {
    // at: a load that hasn't jumped to its place yet, else one that stands in the film
    const mk = (P, target, at) => {
      const reloads = [];
      const v = {
        currentTime: 264.3,
        duration: 6000,
        readyState: 4,
        paused: true,
        seeking: false,
        buffered: ranges([[260.6, 600]]),
        pause() {},
        ...at
      };
      const { R } = load({
        TL: { item: 'i', phase: 'paused', pos: target, at: 0, rev: 9 },
        P: Object.assign({ v, meta: true, duration: 6000, placed: !at }, P),
        reloadAt: (t, why) => reloads.push([t, why])
      });
      R.apply();
      return [reloads, v.currentTime, !!R.seeking];
    };
    eq('far jump on a Jellyfin stream: loaded again there, no seek', mk({ kind: 'hls', jf: true, ptsShift: 0 }, 0), [
      [[0, 'far-seek']],
      264.3,
      false
    ]);
    eq('back 9.9 s, out of what is loaded: the same', mk({ kind: 'hls', jf: true, ptsShift: 0 }, 254.4), [
      [[254.4, 'far-seek']],
      264.3,
      false
    ]);
    eq('a jump inside what is loaded: a seek', mk({ kind: 'hls', jf: true, ptsShift: 0 }, 400), [[], 400, true]);
    eq('a movie in pieces: a seek', mk({ kind: 'hls', ptsShift: 0 }, 0), [[], 0, true]);
    // (Jellyfin's first piece may end short of the place: it was loaded again and again, 2026-12-24)
    const fresh = { currentTime: 0, buffered: ranges([[290, 297.2]]) };
    eq(
      "a load's first jump, to its own place: a seek, whatever is in",
      mk({ kind: 'hls', jf: true, ptsShift: 0, startAt: 300 }, 300, fresh),
      [[], 300, true]
    );
    eq('and far from there: loaded again', mk({ kind: 'hls', jf: true, ptsShift: 0, startAt: 300 }, 900, fresh), [
      [[900, 'far-seek']],
      0,
      false
    ]);
    // (0 is a place too, not only where a load's <video> begins)
    const v = { currentTime: 0, duration: 6000, readyState: 4, paused: true, buffered: ranges([[0, 8]]), pause() {} };
    const reloads = [];
    const { R } = load({
      TL: { item: 'i', phase: 'paused', pos: 5, at: 0, rev: 1 },
      P: { v, meta: true, duration: 6000, kind: 'hls', jf: true, ptsShift: 0, startAt: 5 },
      reloadAt: t => reloads.push(t)
    });
    for (const pos of [5, 0, 14.5]) {
      R.TL.pos = pos;
      R.apply();
    }
    eq('loaded for 5 s, back to 0, on to 14.5: loaded again there', [reloads, v.currentTime], [[14.5], 0]);
  }
  // 2026-12-09: a Jellyfin stream paused in a hole short of the start, 25 s looked at: loaded again where
  // the room is; a copy never
  {
    const mk = (P, ms) => {
      const reloads = [];
      const v = {
        currentTime: 0,
        duration: 6000,
        readyState: 1,
        paused: true,
        seeking: false,
        buffered: ranges([[3, 111]])
      };
      global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
      const { R } = load({
        TL: { item: 'i', phase: 'starting', pos: 0, at: 0, rev: 5 },
        P: Object.assign({ v, meta: true, duration: 6000, stuckFor: { ms, at: 0, rev: 5 } }, P),
        reloadAt: (t, why) => reloads.push([t, why])
      });
      R.tick();
      delete global.document;
      return reloads;
    };
    eq('stuck 25 s: loaded again at the start', mk({ kind: 'hls', jf: true }, 25000), [[0, 'not-ready']]);
    eq('stuck 10 s: not yet', mk({ kind: 'hls', jf: true }, 10000), []);
    eq('a movie in pieces: never', mk({ kind: 'hls' }, 99000), []);
  }
  // 2026-12-15: the room waiting for this player, which stands in a hole: loaded again there, once
  {
    const mk = (P, ms, o) => {
      const reloads = [];
      const v = Object.assign(
        {
          currentTime: 2938.1,
          duration: 6000,
          readyState: 1,
          paused: true,
          seeking: false,
          buffered: ranges([
            [2899.7, 2936.9],
            [2938.7, 3310]
          ])
        },
        o
      );
      global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
      const { R } = load({
        TL: { item: 'i', phase: 'waiting', pos: 2938.1, at: 0, rev: 5 },
        P: Object.assign({ v, item: 'i', meta: true, duration: 6000, holeFor: { ms, at: 0 } }, P),
        reloadAt: (t, why) => reloads.push(why)
      });
      R.tick();
      R.tick();
      delete global.document;
      return reloads;
    };
    const jf = { kind: 'hls', jf: true };
    eq('paused in a hole: loaded again, once for that place', mk(jf, 2000), ['hole']);
    eq('paused in a hole, just now: not yet', mk(jf, 1500), []);
    eq('playing: hls.js steps over it', mk(jf, 9000, { paused: false }), []);
    eq('paused where it can play: left', mk(jf, 9000, { currentTime: 2920, readyState: 4 }), []);
    eq('a movie in pieces: never', mk({ kind: 'hls' }, 9000), []);
  }
  // #26: a frame the socket never carried latches nothing
  {
    const { R, sent } = load({ TL, P: { v: stalled(), meta: true, duration: 100 }, up: false });
    R.sendEnded();
    eq('#26: tl-ended that was not sent stays unsaid', [R.sentEndedRev, sent.length], [-1, 0]);
    R.up = true;
    R.sendEnded();
    R.sendEnded();
    eq('#26: tl-ended goes once the socket is back, once', [R.sentEndedRev, sent.map(f => f.type)], [7, ['tl-ended']]);
  }
  {
    const v = stalled(),
      { R, sent } = load({ TL, P: { v, meta: true, duration: 100 }, up: false });
    R.sayStalled(v);
    eq('#26: tl-wait on that was not sent does not latch', [R.waitOn, sent.length], [false, 0]);
    R.up = true;
    R.sayStalled(v);
    R.sayStalled(v);
    eq(
      '#26: tl-wait on is sent once when it can be',
      [R.waitOn, sent],
      [true, [{ type: 'tl-wait', rev: 7, on: true }]]
    );
  }
  // #26: a new socket starts clean, and a viewer still stalled says so again
  {
    const v = stalled(),
      { R, sent } = load({ TL, P: { v, meta: true, duration: 100 }, waitOn: true, sentEndedRev: 7, sentReadyRev: 7 });
    R.rejoined();
    eq('#26: joined resets every latch', [R.waitOn, R.sentEndedRev, R.sentReadyRev], [false, -1, -1]);
    later(1000, R.tick);
    eq('#26: still stalled after the reset, tl-wait on again', sent, [{ type: 'tl-wait', rev: 7, on: true }]);
    R.tick();
    eq('#26: once', sent.length, 1);
  }
  {
    const v = Object.assign(stalled(), { readyState: 4 }),
      { R, sent } = load({ TL, P: { v, meta: true, duration: 100 }, waitOn: true });
    R.rejoined();
    later(1000, R.tick);
    eq('#26: recovered meanwhile, nothing to say', sent, []);
  }
  {
    const { R, sent } = load({ TL, P: null });
    R.rejoined();
    R.P = { v: stalled(), meta: true, duration: 100 };
    later(1000, R.tick);
    eq('#26: no player at the reconnect, nothing to check later', sent, []);
  }
  // a start waits for a page the browser won't let start sound yet (2026-11-09: a reloaded page said
  // ready, the room played on, and the viewer sat on "Click anywhere")
  {
    const ready = () => ({
      currentTime: 0,
      duration: 100,
      readyState: 4,
      paused: true,
      buffered: ranges([[0, 100]]),
      pause() {},
      play() {}
    });
    const START = { item: 'i', phase: 'starting', pos: 0, at: 0, rev: 9 };
    // (the browser's answer as a thenable that answers at once: the test stays in one turn)
    const answer = (ok, name) => () => ({
        then(yes, no) {
          if (ok) yes();
          else no(Object.assign(new Error('no'), { name }));
        }
      }),
      silent = () => ({ then() {} });
    // a page: who has clicked in it, and what its browser says to a sound started by itself
    const page = o => {
      const ls = {},
        said = [],
        marks = [];
      global.document = {
        hidden: !!o.hidden,
        addEventListener(n, f) {
          (ls[n] = ls[n] || []).push(f);
        },
        removeEventListener(n, f) {
          ls[n] = (ls[n] || []).filter(x => x !== f);
        }
      };
      Object.defineProperty(global, 'navigator', {
        value: { userActivation: { hasBeenActive: !!o.clicked } },
        configurable: true
      });
      global.Audio = function () {
        this.play = () => o.play();
        this.pause = () => {};
      };
      const t = load({
        TL: Object.assign({}, o.tl || START),
        P: { item: 'i', v: ready(), meta: true, kind: 'file', duration: 100 },
        msg: m => said.push(m),
        tel: op => marks.push(op)
      });
      return Object.assign(t, {
        said,
        marks,
        press: type => {
          let stopped = false;
          (ls[type] || []).slice().forEach(f =>
            f({
              type,
              stopPropagation() {
                stopped = true;
              }
            })
          );
          return stopped;
        },
        show: () => {
          global.document.hidden = false;
          (ls.visibilitychange || []).forEach(f => f());
        },
        listeners: () => (ls.click || []).length + (ls.keydown || []).length
      });
    };
    const realNavigator = global.navigator;
    const refuse = answer(false, 'NotAllowedError');
    const types = t => t.sent.map(f => f.type);
    try {
      let t = page({ clicked: true, play: refuse });
      t.R.tick();
      eq(
        'sound: a page that was clicked in is ready for a start at once',
        [types(t), t.said, t.listeners()],
        [['tl-ready'], [], 0]
      );

      t = page({ play: answer(true) });
      t.R.tick();
      eq('sound: nobody clicked, but the browser lets it play: ready', [types(t), t.said], [['tl-ready'], []]);

      t = page({ play: refuse });
      t.R.tick();
      t.R.tick();
      eq(
        'sound: refused: not ready, and the page says what it needs',
        [types(t), t.said, t.R.P.needGesture, t.marks],
        [[], ['Click anywhere to join. The room is waiting for you.'], true, ['needclick']]
      );
      t.R.tick();
      t.R.tick();
      eq('sound: said once', t.said.length, 1);
      const swallowed = t.press('click');
      eq(
        'sound: the click lets it in: ready, the message gone, and never also a room command',
        [types(t), t.said[t.said.length - 1], t.R.P.needGesture, swallowed, t.listeners()],
        [['tl-ready'], '', false, true, 0]
      );

      t = page({ play: refuse });
      t.R.tick();
      t.R.tick();
      t.press('keydown');
      eq('sound: a key does too', [types(t), t.R.P.needGesture], [['tl-ready'], false]);

      t = page({ play: refuse, tl: Object.assign({}, START, { phase: 'paused' }) });
      t.R.tick();
      eq(
        'sound: a click while nothing is starting is just a click',
        [t.press('click'), t.said, types(t)],
        [false, [], []]
      );
      t.R.TL = Object.assign({}, START, { rev: 10 });
      t.R.tick();
      eq('sound: ...and the start then finds it ready', [types(t), t.said], [['tl-ready'], []]);

      t = page({ play: refuse, tl: Object.assign({}, START, { phase: 'loading' }) });
      t.R.tick();
      t.R.tick();
      eq('sound: a paused load needs no sound: ready', [types(t), t.said], [['tl-ready'], []]);

      t = page({ play: refuse });
      t.R.tick();
      t.R.tick();
      t.R.TL = Object.assign({}, START, { phase: 'paused', rev: 10 });
      t.R.tick();
      eq(
        'sound: the start called off: the message goes, the page is free again',
        [t.said[t.said.length - 1], t.R.P.needGesture, types(t)],
        ['', false, []]
      );
      t.R.TL = Object.assign({}, START, { rev: 11 });
      t.R.tick();
      eq(
        'sound: the next start asks for the click again',
        [t.said.length, t.said[t.said.length - 1] !== '', t.R.P.needGesture],
        [3, true, true]
      );

      t = page({ play: silent, hidden: true }); // (a hidden tab that never played: no answer)
      t.R.tick();
      t.R.tick();
      eq('sound: no answer in a hidden tab: not ready yet, nothing said', [types(t), t.said], [[], []]);

      const realNow = Date.now;
      t = page({ play: silent });
      t.R.tick();
      t.R.tick();
      eq('sound: no answer yet in front: waits a moment', types(t), []);
      Date.now = () => realNow() + 3500;
      try {
        t.R.tick();
      } finally {
        Date.now = realNow;
      }
      eq('sound: no answer at all: as before, ready', types(t), ['tl-ready']);

      t = page({ play: answer(false, 'NotSupportedError') });
      t.R.tick();
      t.R.tick();
      eq('sound: any failure but a refusal: ready', [types(t), t.said], [['tl-ready'], []]);
    } finally {
      delete global.document;
      Object.defineProperty(global, 'navigator', { value: realNavigator, configurable: true });
      delete global.Audio;
    }
  }
  // up next: what the socket really carried
  {
    const v = () => ({
      currentTime: 90,
      duration: 100,
      readyState: 4,
      paused: false,
      buffered: ranges([[0, 100]]),
      pause() {},
      play() {}
    });
    const end = { Items: [{ Type: 'Outro', StartTicks: 85e7, EndTicks: 100e7 }] };
    const at90 = {
      item: 'i',
      phase: 'playing',
      pos: 90,
      at: 100000,
      rev: 7,
      posRev: 7,
      queue: ['n'],
      nextAt: null,
      stay: '',
      why: 'load'
    };
    const tlv = o => Object.assign({}, at90, o);
    const open = async (tl, over) => {
      const x = load(
        Object.assign(
          { TL: tl, P: { item: 'i', v: v(), meta: true, duration: 100 }, jf: () => Promise.resolve(end) },
          over
        )
      );
      x.R.loadItem = () => {};
      x.R.onTimeline(tl, true);
      await new Promise(res => setImmediate(res));
      return x;
    };
    const armFrame = { type: 'tl-next', op: 'arm', item: 'i', rev: 7, pos: 100 };

    (async () => {
      {
        const { R, sent } = await open(tlv(), { up: false });
        R.tick();
        eq(
          'up next: an arm that was not sent does not latch',
          [R.sentNextRev, sent.filter(f => f.type === 'tl-next').length],
          [-1, 0]
        );
        R.up = true;
        R.tick();
        R.tick();
        eq(
          'up next: it goes when it can, once per rev',
          [R.sentNextRev, sent.filter(f => f.type === 'tl-next')],
          [7, [armFrame]]
        );
        R.rejoined();
        R.tick();
        eq('up next: a new socket arms again', sent.filter(f => f.op === 'arm').length, 2);
      }
      {
        let answer;
        const { R, sent } = await open(tlv(), {
          jf: () =>
            new Promise(res => {
              answer = res;
            })
        });
        R.tick();
        eq(
          'up next: not armed before the segments are in',
          sent.filter(f => f.type === 'tl-next'),
          []
        );
        answer(end);
        await new Promise(res => setImmediate(res));
        R.tick();
        eq(
          'up next: armed with what they say',
          sent.filter(f => f.type === 'tl-next'),
          [armFrame]
        );
      }
      {
        let calls = 0;
        const { R, sent } = await open(tlv(), {
          jf: () => {
            calls++;
            return Promise.reject(new Error('404'));
          }
        });
        R.tick();
        R.onTimeline(tlv({ pos: 91 }), false);
        eq(
          'up next: a failed fetch is no segments, asked once per item',
          [calls, sent.filter(f => f.op === 'arm').map(f => f.pos)],
          [1, [100]]
        );
      }
      {
        const { R, sent } = await open(tlv({ nextAt: 95, pos: 96 }));
        const P = R.P;
        R.tick();
        R.tick();
        eq(
          'up next: auto at zero, once a second',
          sent.filter(f => f.op === 'auto'),
          [{ type: 'tl-next', op: 'auto', item: 'i', rev: 7 }]
        );
        R.playNext();
        R.failed = true;
        R.TL.rev = 8;
        R.tick();
        eq(
          'up next: a failed page says nothing',
          sent.filter(f => f.rev === 8),
          []
        );
        eq('up next: Play now', sent.filter(f => f.op === 'go').length, 1);
        R.failed = false;
        eq('up next: the player stays not done till the room moves', P.done, undefined);
        R.onTimeline(tlv({ item: 'n', why: 'next', pos: 0, queue: [] }), false);
        eq('Played: the room moving on marks the leaving player done', P.done, true);
      }
      {
        const p = { item: 'i', v: v(), meta: true, duration: 100 };
        const { R } = await open(tlv(), { P: p });
        R.onTimeline(tlv({ item: 'n', why: 'load', pos: 0 }), false);
        eq('Played: another load is not that', p.done, undefined);
      }
      {
        const { R, sent } = await open(tlv({ nextAt: 95, pos: 96, why: 'dropped', phase: 'waiting' }));
        R.tick();
        eq(
          'up next: no auto past a viewer who dropped',
          sent.filter(f => f.op === 'auto'),
          []
        );
      }
      {
        const { R, sent } = await open(tlv({ nextAt: 100, pos: 96 }));
        R.TL.pos = 99.9;
        R.tick();
        eq(
          'up next: a deadline at the end leaves it to tl-ended',
          sent.filter(f => f.op === 'auto'),
          []
        );
      }
      {
        const { R, sent } = await open(tlv({ pos: 70, nextAt: null }));
        R.pressSkip();
        R.skipKey();
        eq(
          'Skip: nothing to press outside a span',
          sent.filter(f => f.type !== 'tl-ready'),
          []
        );
        R.TL.pos = 90;
        R.pressSkip();
        eq('Skip Credits: the tail moves the room on', sent.filter(f => f.op === 'go').length, 1);
        R.TL.stay = 'Bob';
        R.pressSkip();
        eq(
          'Skip Credits: after a Cancel it plays out, no go',
          [sent.filter(f => f.op === 'go').length, sent[sent.length - 1].op, sent[sent.length - 1].pos],
          [1, 'seek', 99]
        );
      }
      {
        const { R, sent } = await open(tlv({ nextAt: 95, pos: 90 }));
        R.skipKey();
        eq("s: the panel's Play now first", sent.filter(f => f.op === 'go').length, 1);
        R.cancelNext();
        eq('c: Cancel', sent.filter(f => f.op === 'stay').length, 1);
        const ended = await open(tlv({ phase: 'paused', why: 'ended', pos: 100 }));
        ended.R.cancelNext();
        eq(
          'c: nothing to cancel at the end',
          ended.sent.filter(f => f.op === 'stay'),
          []
        );
        const title = await open(tlv({ nextAt: 95, pos: 90 }), { infoShown: () => true });
        title.R.skipKey();
        eq(
          's: not under a title card',
          title.sent.filter(f => f.op === 'go'),
          []
        );
      }
      finish();
    })().catch(e => {
      console.error(e);
      process.exit(1);
    });
  }
  // Keep watching: ▶ / the button release a drop's hold; a buffering wait still pauses
  {
    const held = { item: 'i', phase: 'waiting', why: 'dropped', pos: 5, rev: 3, by: 'bob', byNick: 'Bob' };
    const { R, sent } = load({ TL: held, P: null });
    R.togglePlay();
    eq('togglePlay: a dropped hold sends play', sent, [{ type: 'tl-cmd', op: 'play', via: 'button' }]);
    const b = load({ TL: Object.assign({}, held, { why: 'buffering' }), P: null });
    b.R.togglePlay();
    eq('togglePlay: buffering still pauses', b.sent, [{ type: 'tl-cmd', op: 'pause', via: 'button' }]);
  }
  // ▶ on a finished item: the next one when something is queued (2026-11-26), else from the top
  {
    const done = { item: 'i', phase: 'paused', why: 'ended', pos: 100, rev: 9, queue: ['n'] };
    const q = load({ TL: done, P: null });
    q.R.togglePlay();
    eq('togglePlay: finished with a queue plays the next one', q.sent, [
      { type: 'tl-next', op: 'go', item: 'i', rev: 9, pos: undefined }
    ]);
    const e = load({ TL: Object.assign({}, done, { queue: [] }), P: null });
    e.R.togglePlay();
    eq('togglePlay: finished with nothing queued plays it again', e.sent, [
      { type: 'tl-cmd', op: 'seek', pos: 0, rev: 9 },
      { type: 'tl-cmd', op: 'play', via: 'button' }
    ]);
    const a = load({ TL: done, P: null });
    a.R.playAgain();
    eq('playAgain: from the top, even with a queue', a.sent, [
      { type: 'tl-cmd', op: 'seek', pos: 0, rev: 9 },
      { type: 'tl-cmd', op: 'play', via: 'button' }
    ]);
    const m = load({ TL: Object.assign({}, done, { why: 'pause', pos: 40 }), P: null });
    m.R.togglePlay();
    eq('togglePlay: paused mid-way just plays', m.sent, [{ type: 'tl-cmd', op: 'play', via: 'button' }]);
    // a media key says which: play never pauses (2026-12-15: both were the toggle)
    const media = (phase, op, why) => {
      const x = load({ TL: Object.assign({}, TL, { phase, why }), P: { item: 'i', v: stalled(), meta: true } });
      x.R.mediaKey(op);
      return x.sent.map(f => f.op + ' ' + f.via).join();
    };
    eq(
      'mediaKey: does what it says, or nothing',
      [
        media('playing', 'play'),
        media('playing', 'pause'),
        media('paused', 'play'),
        media('paused', 'pause'),
        media('waiting', 'pause', 'buffering'),
        media('waiting', 'play', 'dropped')
      ],
      ['', 'pause media', 'play media', '', 'pause media', 'play media']
    );
    const clicked = focuses => {
      const x = load({ TL, P: { item: 'i', v: stalled(), meta: true } });
      if (focuses) x.focus();
      x.R.togglePlay({ currentTarget: { tagName: 'VIDEO' } });
      return x.sent[0].via;
    };
    eq(
      'togglePlay: says a click that also focused the window',
      [clicked(false), clicked(true)],
      ['picture', 'refocus']
    );
  }
}
{
  eq(
    '#23: host.pause covers a buffering wait',
    [
      r.hostPauses({ phase: 'playing' }),
      r.hostPauses({ phase: 'starting' }),
      r.hostPauses({ phase: 'waiting' }),
      r.hostPauses({ phase: 'paused' }),
      r.hostPauses({ phase: 'loading' }),
      r.hostPauses(null)
    ],
    [true, true, true, false, false, false]
  );
}

// ---- room settings (party.py's defaults, on the page) ----
{
  eq(
    'dropPauseOn: absent means on, stored only as false',
    [{}, null, { dropPause: true }, { dropPause: false }].map(m => r.dropPauseOn(m)),
    [true, true, true, false]
  );
  const dk = (on, db) => ({ on, db }),
    D = dk(true, 12);
  [
    ['absent means on at 12 dB', {}, D],
    ['absent: null', null, D],
    ['absent: undefined', undefined, D],
    ['stored', { duck: { on: false, db: 20 } }, { on: false, db: 20 }],
    ['clamped to 3', { duck: { on: true, db: 1 } }, { on: true, db: 3 }],
    ['clamped to 30', { duck: { on: true, db: 99 } }, { on: true, db: 30 }],
    ['junk', { duck: 'x' }, D],
    ['junk db', { duck: { db: 'x' } }, D],
    ['junk on and db', { duck: { on: 0, db: NaN } }, D],
    ['junk db, on', { duck: { on: true, db: 'x' } }, D]
  ].forEach(([name, m, want]) => eq('duckSetting: ' + name, r.duckSetting(m), want));
  // a page left open while its server changes hears settings it doesn't know, or of another kind
  eq(
    'readRoomMeta: what is not of its kind is as if nobody had set it',
    r.readRoomMeta({
      name: 5,
      created: 'x',
      allowed: ['bob', 7, null],
      dropPause: 'no',
      duck: { on: 1, db: '20' },
      emoteSets: 'abc',
      gifFilter: null,
      subStyle: { font: 3, size: '120', color: 'red', bg: '#123456', opacity: null },
      theme: { accent: 'url(x)', bg: '#101014' }
    }),
    { allowed: ['bob'], duck: {}, subStyle: { bg: '#123456' }, theme: { bg: '#101014' } }
  );
  eq(
    "readRoomMeta: what this page doesn't know stays: a newer server's setting, access or filter",
    r.readRoomMeta({ access: 'friends', gifFilter: 'pg-13', lights: { on: true }, duck: { db: 9, curve: 'log' } }),
    { access: 'friends', gifFilter: 'pg-13', lights: { on: true }, duck: { db: 9, curve: 'log' } }
  );
  eq('readRoomMeta: no settings at all', [null, undefined, 'x', []].map(r.readRoomMeta), [{}, {}, {}, {}]);
  // the subtitles' look: party.py stores only what differs, so the two sides' defaults have to agree
  const py = require('fs').readFileSync(require('path').join(__dirname, '../../watchparty/room/party.py'), 'utf8');
  const num = k => +new RegExp('"' + k + '": \\((\\d+), ').exec(py)[1],
    hex = k => new RegExp('"' + k + '": "(#[0-9a-f]{6})"').exec(py)[1];
  eq("subStyle: party.py's defaults", r.subStyle({}), {
    font: 'sans',
    size: num('size'),
    color: hex('color'),
    bg: hex('bg'),
    opacity: num('opacity'),
    pos: num('pos')
  });
  eq(
    "subStyle: party.py's fonts",
    Object.keys(r.SUB_FONTS),
    /SUB_FONTS = \((.*)\)/
      .exec(py)[1]
      .split(', ')
      .map(x => x.replace(/"/g, ''))
  );
  eq(
    "gifFilter: party.py's, and its default",
    [r.GIF_FILTERS.map(f => f[0]), [{}, null, { gifFilter: 'off' }].map(m => r.gifFilter(m))],
    [
      /GIF_FILTERS, GIF_FILTER = \(("[a-z", ]+)\), "medium"/.exec(py)[1].split(', ').map(JSON.parse),
      ['medium', 'medium', 'off']
    ]
  );
  eq('subStyle: no meta', r.subStyle(null), r.SUB_STYLE);
  eq(
    'subStyle: what is stored over the defaults, junk and unknown fonts left out',
    r.subStyle({ subStyle: { size: 150, color: 7, font: 'constructor', pos: 20 } }),
    Object.assign({}, r.SUB_STYLE, { size: 150, pos: 20 })
  );
  eq('subStyleVars: the defaults are the old look', r.subStyleVars(r.SUB_STYLE), {
    font: '',
    weight: '',
    size: 1,
    pos: '6%',
    color: '#ffffff',
    edge: '#000',
    bg: 'rgba(0, 0, 0, 0)'
  });
  const styled = r.subStyleVars(Object.assign({}, r.SUB_STYLE, { color: '#101010', bg: '#ffe27a', opacity: 75 }));
  eq(
    'subStyleVars: a box, and a light edge round dark text',
    [styled.bg, styled.edge],
    ['rgba(255, 226, 122, 0.75)', '#fff']
  );
  eq(
    'parseEmoteSets: ids and 7tv links, spaces or commas, no repeats',
    r.parseEmoteSets(
      ' https://7tv.app/emote-sets/01HKQT8EWR000ESSWF3625XCS4, global\n01HKQT8EWR000ESSWF3625XCS4 bad/id ../x '
    ),
    ['01HKQT8EWR000ESSWF3625XCS4', 'global']
  );
  eq(
    'parseEmoteSets: at most 5, empty is none',
    [r.parseEmoteSets('a b c d e f g').length, r.parseEmoteSets(''), r.parseEmoteSets(null)],
    [5, [], []]
  );
}

// ---- the Jellyfin key on a URL: Jellyfin's only ----
{
  const JF = 'https://jf.example';
  [
    ["a path is Jellyfin's", '/Videos/i/Subtitles/2/Stream.vtt', JF + '/Videos/i/Subtitles/2/Stream.vtt?ApiKey=tok'],
    ["Jellyfin's own URL, with a query", JF + '/Videos/i/x.vtt?a=1', JF + '/Videos/i/x.vtt?a=1&ApiKey=tok'],
    ['a key already on it', JF + '/x?api_key=old', JF + '/x?api_key=old'],
    ['another host gets no key', 'https://subs.example/x.vtt', 'https://subs.example/x.vtt'],
    ['a look-alike host gets no key', 'https://jf.example.evil/x.vtt', 'https://jf.example.evil/x.vtt']
  ].forEach(([name, u, want]) => eq('keyedUrl: ' + name, r.keyedUrl(u, JF, 'tok'), want));
}

// ---- a Jellyfin below the oldest that works ----
[
  ['10.8.13', true],
  ['9.99.0', true],
  ['10.9.11', true],
  ['10.10.0', false],
  ['12.4.0', false],
  ['', false],
  [undefined, false]
].forEach(([v, want]) => eq('tooOld: ' + v, r.tooOld(v, '10.10'), want));
eq('tooOld: no minimum known', r.tooOld('10.8.13', undefined), false);

// ---- a viewer who dropped ----
{
  const held = { item: 'i', phase: 'waiting', why: 'dropped', by: 'bob', byNick: 'Bob', pos: 61 };
  eq(
    'dropHeld',
    [
      r.dropHeld(held),
      r.dropHeld(Object.assign({}, held, { why: 'buffering' })),
      r.dropHeld(Object.assign({}, held, { phase: 'starting' })),
      r.dropHeld(null)
    ],
    [true, false, false, false]
  );
  eq('statusLine: who the room waits for', r.statusLine(held, 'alice'), 'Waiting for Bob to come back…');
  eq(
    'statusLine: no nick',
    r.statusLine(Object.assign({}, held, { byNick: '' }), 'alice'),
    'Waiting for bob to come back…'
  );
}

// ---- the duck: how far down, and the room's setting ----
const rnd4 = x => Math.round(x * 1e4) / 1e4;
eq('duckGain: no depth is the movie as it was', r.duckGain(0, 12), 1);
eq('duckGain: all the way down is the amount', [rnd4(r.duckGain(1, 12)), rnd4(r.duckGain(1, 20))], [0.2512, 0.1]);
eq('duckGain: linear in dB', rnd4(r.duckGain(0.5, 12)), rnd4(Math.pow(10, -6 / 20)));
eq('duckGain: NaN gives 1', [r.duckGain(NaN, 12), r.duckGain(1, NaN), r.duckGain(undefined, undefined)], [1, 1, 1]);
eq('duckGain: never above 1', [r.duckGain(-1, 12), r.duckGain(1, -12), r.duckGain(-1, -12)], [1, 1, 1]);
eq('duckGain: a depth past 1 is 1', r.duckGain(5, 12), r.duckGain(1, 12));

// ---- what goes on the room's download list ----
{
  const ep = i => ({ Id: 'e' + i, Type: 'Episode' }),
    mv = { Id: 'm1', Type: 'Movie', pos: 0 };
  // the show's own list starts at the episode on now, so 2 from it is one ahead; the queue is what's truly next
  const season = [2, 3, 4, 5, 6, 7].map(ep),
    own = [ep(1), ep(2)];
  eq(
    'feed: the queue, then the show (each once), and only n of the queue',
    r.copyFeed([], season, own, 2).map(x => x.Id),
    ['e2', 'e3', 'e1']
  );
  eq(
    'feed: an item not on the list downloads',
    r.copyFeed([], [ep(9)], [], 2).map(x => x.Id),
    ['e9']
  );
  eq(
    'feed: movies first in the list (roomTick decides the order)',
    r.copyFeed([mv], [ep(2)], [ep(1)], 2).map(x => x.Id),
    ['m1', 'e2', 'e1']
  );
  eq(
    'feed: a listed movie queued too stays one entry, with its place',
    r.copyFeed([mv], [{ Id: 'm1', Type: 'Movie' }], [], 2),
    [mv]
  );
  eq('feed: nothing', r.copyFeed([], [], [], 2), []);
}

// ---- why a load asks for no copy, and what the row says it played ----
{
  [
    ['asks', {}, true, ''],
    ['local-copy.js not here yet', {}, false, 'not-ready'],
    ['a burned-in subtitle', { burn: 3 }, true, 'burned-subs'],
    ['subtitle 0 is a burn too', { burn: 0 }, true, 'burned-subs'],
    ['a reload that says no copy keeps its why', { noCopy: true, why: 'copy-failed', burn: 2 }, true, 'copy-failed'],
    ['and never reads as a hit', { noCopy: true }, true, 'error']
  ].forEach(([name, o, lcIn, want]) => eq('gate: ' + name, r.copyGate(o, lcIn), want));
  eq(
    "pieces: the roll's own track, or none asked for",
    [r.piecesSound(null, 1), r.piecesSound(-1, 1), r.piecesSound(1, 1), r.piecesSound(2, 1)],
    [true, true, true, false]
  );
  eq(
    "pieces: a roll that doesn't say its track: only no pick",
    [r.piecesSound(null, null), r.piecesSound(1, null)],
    [true, false]
  );
  const kind = p => r.srcKindOf(p);
  eq(
    'srcKind',
    [
      kind({ copy: true, kind: 'file', method: 'DirectPlay' }),
      kind({ copy: true, kind: 'hls', method: 'DirectPlay' }),
      kind({ kind: 'file', method: 'DirectPlay' }),
      kind({ kind: 'hls', method: 'DirectStream' }),
      kind({ kind: 'hls', method: 'Transcode' }),
      kind({ kind: 'hls' })
    ],
    ['copy', 'pieces', 'direct', 'remux', 'transcode', '']
  );
  const p = {
    item: 'abc',
    info: { Name: 'Heat', Type: 'Movie' },
    startAt: 12.345,
    kind: 'hls',
    method: 'Transcode',
    why: 'downloading',
    trigger: 'item',
    t0: 1000
  };
  eq('row', r.playRow(p, 'ok', { ts: 'T', now: 2500, user: 'a', deviceId: 'd', ahead: 3.6, pct: 40, call: 1 }), {
    type: 'play',
    ts: 'T',
    user: 'a',
    deviceId: 'd',
    item: 'Heat',
    itemId: 'abc',
    pos: 12.35,
    srcKind: 'transcode',
    reason: 'downloading',
    ahead: 4,
    pct: 40,
    trigger: 'item',
    durationMs: 1500,
    action: 'ok',
    call: true,
    hidden: false,
    startHidden: false
  });
  eq(
    'row: a background tab says so',
    [
      r.playRow(Object.assign({}, p, { hidden0: true }), 'timeout', { now: 1000, hidden: true }).hidden,
      r.playRow(Object.assign({}, p, { hidden0: true }), 'timeout', { now: 1000 }).startHidden
    ],
    [true, true]
  );
  const hit = r.playRow(Object.assign({}, p, { why: '', info: null }), 'stopped', { now: 1000 });
  eq(
    'row: a hit has no reason, a load stopped early no title yet',
    [hit.reason, hit.item, hit.durationMs, hit.call],
    [undefined, '', 0, false]
  );
  const ms = {
    MediaStreams: [
      { Type: 'Audio', Index: 1, Language: 'jpn' },
      { Type: 'Audio', Index: 2, Language: 'eng' },
      { Type: 'Subtitle', Index: 4, Language: 'eng' }
    ]
  };
  const snd = r.playRow(Object.assign({}, p, { ms, audioPick: 2, sound: 1, subNow: 4 }), 'ok', { now: 1000 });
  eq(
    'row: the sound asked for and heard, the subtitle',
    [snd.audioPick, snd.sound, snd.soundLang, snd.sub],
    [2, 1, 'jpn', 4]
  );
  const none = r.playRow(Object.assign({}, p, { ms, audioPick: null, sound: null, subNow: -1 }), 'ok', { now: 1000 });
  eq(
    'row: none asked for, none known, subtitles off',
    [none.audioPick, none.sound, none.soundLang, none.sub],
    [undefined, undefined, undefined, -1]
  );
}

// ---- healNext: a show's next Jellyfin marked played after the room set it moves on (11-12: Show B S2E19) ----
{
  const ep = (id, played, last) => ({ Id: id, UserData: { Played: played, LastPlayedDate: last } });
  const T = '2026-11-11T06:09:12.1234567Z',
    ms = Date.parse('2026-11-11T06:09:12.123Z');
  eq(
    "playedSince: Jellyfin's 7-digit fraction",
    [r.playedSince(ep('a', true, T), ms - 1), r.playedSince(ep('a', true, T), ms)],
    [true, false]
  );
  eq('playedSince: Played without a LastPlayedDate', r.playedSince(ep('a', true, null), 0), false);
  const eps = [ep('e19', true, T), ep('s3e1', false, null), ep('s3e2', false, null)],
    av = o => Object.assign({ series: 'av', next: 'e19' }, o),
    pl = (...ids) => ids.map(id => ep(id, true, T));
  [
    ['played, no stamp (from before 11-12): the next one', eps, av(), 'showB8', { id: 's3e1' }],
    ['played before it was picked (a rewatch): stays', eps, av({ nextAt: ms + 5000 }), null, null],
    ['played after it was set', eps, av({ nextAt: ms - 60000 }), null, { id: 's3e1' }],
    ['the room is on it now', eps, av(), 'e19', null],
    ['not played', [ep('e8', false, null)], { series: 'showB', next: 'e8' }, null, null],
    ['two played: past both', pl('a', 'b').concat(ep('c', false, null)), { next: 'a' }, null, { id: 'c' }],
    ['every one fetched played: the one after the last', pl('a', 'b'), { next: 'a' }, null, { after: 'b' }],
    ['a list from an older next', eps, av({ next: 'zz' }), null, null]
  ].forEach(([name, list, show, on, want]) => eq('healNext: ' + name, r.healNext(list, show, on), want));
  const tl = { item: 'e8', pos: 512.6, phase: 'paused' };
  eq(
    "resumeAt: the room's item: the room's place",
    r.resumeAt({ Id: 'e8', UserData: { PlaybackPositionTicks: 0 } }, tl, 0),
    512
  );
  eq(
    "resumeAt: another: this viewer's Jellyfin place",
    r.resumeAt({ Id: 'e9', UserData: { PlaybackPositionTicks: 3e9 } }, tl, 0),
    300
  );
  eq(
    'resumeAt: played, or not started',
    [
      r.resumeAt({ Id: 'e9', UserData: { Played: true, PlaybackPositionTicks: 3e9 } }, tl, 0),
      r.resumeAt({ Id: 'e9' }, null, 0)
    ],
    [0, 0]
  );
  eq(
    'epWhere: playing now / paused / another',
    [
      r.epWhere({ Id: 'e8' }, Object.assign({}, tl, { phase: 'playing', at: 0 }), 1000),
      r.epWhere({ Id: 'e8' }, tl, 0),
      r.epWhere({ Id: 'e1' }, tl, 0)
    ],
    [' · on now', ' · at 8:32', '']
  );
}

// ---- leftShow: a show moves on past an episode left at its watched line (2026-11-10 Show B S2E19) ----
{
  const left = { item: 'e19', series: 'showA', pos: 2697, dur: 2797 };
  const show = { series: 'showA', next: 'e19' },
    showB = { Id: 'showB4', SeriesId: 'showB', Type: 'Episode' };
  const at = o => Object.assign({}, left, o);
  [
    ['96% then another show', left, showB, show, true],
    ['96% then a movie', left, { Id: 'm', Type: 'Movie' }, show, true],
    ['96% then nothing on', left, null, show, true],
    ['the same show next (that load moves it)', left, { Id: 'e20', SeriesId: 'showA' }, show, false],
    ['short of the line', at({ pos: 2500 }), showB, show, false],
    ['exactly at it', at({ pos: 2797 * 0.9 }), showB, show, true],
    ['a rewatch of an older one', left, showB, { series: 'showA', next: 'e21' }, false],
    ['not a listed show', left, showB, null, false],
    ['no length', at({ dur: 0 }), showB, show, false]
  ].forEach(([name, l, now, s, want]) => eq('leftShow: ' + name, r.leftShow(l, now, s), want));
}

// ---- room-player.js as it is served, with a stub page: which source a load picks, its row, the fallbacks ----
function playerPage() {
  const vm = require('vm');
  const videos = [],
    rows = [],
    failed = [],
    timers = [],
    sent = [],
    pi = [];
  const mkEl = () => ({
    style: {},
    classList: { toggle() {}, add() {}, remove() {} },
    hidden: false,
    textContent: '',
    innerHTML: '',
    value: '',
    options: [],
    firstChild: {},
    children: [],
    appendChild(c) {
      this.children.push(c);
      c.parentNode = this;
      return c;
    },
    remove() {},
    addEventListener() {},
    setAttribute() {}
  });
  const els = new Map();
  const $ = id => {
    if (!els.has(id)) els.set(id, roomElement(id));
    return els.get(id);
  };
  const mkVideo = () => {
    const l = {},
      v = Object.assign(mkEl(), {
        canPlayType: () => '',
        addEventListener(t, f) {
          (l[t] = l[t] || []).push(f);
        },
        fire(t) {
          (l[t] || []).forEach(f => f());
        },
        removeAttribute(n) {
          if (n === 'src') this.src = '';
        },
        load() {},
        dispatchEvent(e) {
          this.fire(e.type);
        },
        play() {
          return Promise.resolve();
        },
        buffered: { length: 0 },
        currentTime: 0,
        duration: 1000,
        volume: 1
      });
    videos.push(v);
    return v;
  };
  const page = {
    item: { Id: 'i1', Type: 'Episode', Name: 'Pilot', SeriesId: 's1', SeriesName: 'Show', RunTimeTicks: 6e10 },
    ms: { Id: 'm1', SupportsDirectPlay: true, DefaultAudioStreamIndex: 1, MediaStreams: [], Container: 'mp4' },
    prefs: {},
    hls: null,
    kept: [], // what setPref was given
    gone: [], // scripts that don't load
    scripts: [], // those asked for
    msgs: [],
    fetch: () => Promise.resolve({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)) })
  };
  const R = Object.assign({}, r, {
    $,
    shown: createShown(),
    BASE: '',
    JF: 'http://jf',
    abs: x => x,
    authHeader: () => 'a',
    deviceId: () => 'dev',
    A: { user: 'u', token: 't', name: 'alice' },
    loadScriptOnce(file) {
      page.scripts.push(file);
      return page.gone.includes(file) ? Promise.reject(new Error(file)) : Promise.resolve();
    },
    msg: text => page.msgs.push(text),
    notice() {},
    pref: (k, d) => (k in page.prefs ? page.prefs[k] : d),
    setPref: (k, v) => page.kept.push([k, v]),
    sNow: () => 0,
    tel() {},
    send: x => sent.push(x),
    playerFailed: t => failed.push(t),
    withKey: u => u,
    infoShown: () => false,
    infoPlayed() {},
    curPos: () => 42,
    itemEnd: () => 100,
    nextStart: () => 90,
    checkReady() {},
    apply() {},
    sendEnded() {},
    togglePlay() {},
    ready() {},
    nearEnd: () => false,
    suboffsets: {},
    subfiles: {},
    subsyncOn: false,
    bitrate: 8e6,
    link: () => ({ usual: 9e6, now: 0, n: 3, fits: 6e6, auto: 5e6 }),
    linkSample() {},
    qualityMenu() {},
    itemInfo: () => null,
    TL: { rev: 1, phase: 'playing', at: 0, item: 'i1' },
    jf: (path, o) => {
      const rep = /\/Sessions\/Playing(?:\/(\w+))?$/.exec(path);
      if (rep && page.said && rep[1] !== 'Progress') {
        page.said.push((rep[1] || 'Playing') + ' ' + o.body.ItemId);
        return rep[1] ? page.stopped() : Promise.resolve(null);
      }
      if (/PlaybackInfo$/.test(path)) {
        pi.push(o.body);
        // (not for ever: a player that never gives up ends too)
        if (page.late && pi.length < 9) return Promise.reject(Object.assign(new Error('late'), { code: 'timeout' }));
        return Promise.resolve({ MediaSources: [JSON.parse(JSON.stringify(page.ms))], PlaySessionId: 'ps' });
      }
      if (/\/Items\//.test(path)) return Promise.resolve(page.item);
      return Promise.resolve({});
    },
    // room.js's R.item: the same answer (it shares one request between callers)
    item: id => R.jf('/Users/u/Items/' + id)
  });
  const win = { __wpRoomApp: R };
  class Option {
    constructor(t, v, d, s) {
      this.t = t;
      this.value = v;
      this.selected = !!s;
    }
  }
  const Hls = function (config) {
    page.hls = this;
    this.config = config;
    this.h = {};
  };
  Hls.isSupported = () => !page.noMse;
  Hls.Events = { ERROR: 'e', FRAG_LOADED: 'l', FRAG_BUFFERED: 'b', INIT_PTS_FOUND: 'p' };
  Hls.ErrorTypes = { NETWORK_ERROR: 'n', MEDIA_ERROR: 'm' };
  Hls.DefaultConfig = { loader: function () {} };
  Hls.prototype = {
    on(t, f) {
      this.h[t] = f;
    },
    loadSource() {},
    attachMedia() {},
    destroy() {},
    startLoad() {},
    recoverMediaError() {}
  };
  win.Hls = Hls;
  const heard = new EventTarget();
  vm.runInNewContext(fs.readFileSync(path.join(WEB_DIST, 'room-player.js'), 'utf8'), {
    ...DOM,
    AudioContext: function () {
      return page.audio;
    },
    MediaError: { MEDIA_ERR_DECODE: 3 },
    window: win,
    console,
    Promise,
    Option,
    Event: function (type) {
      this.type = type;
    },
    JSON,
    Math,
    Date,
    parseInt,
    isFinite,
    document: {
      getElementById: $,
      createElement: t => (t === 'video' ? mkVideo() : mkEl()),
      addEventListener: heard.addEventListener.bind(heard),
      // (Node 22 looks for `capture` in the object alone: a plain `true` removes nothing there)
      removeEventListener: (type, fn, capture) => heard.removeEventListener(type, fn, { capture: !!capture })
    },
    navigator: {
      sendBeacon: (u, b) => {
        rows.push(JSON.parse(b));
        return true;
      }
    },
    location: { origin: 'http://x' },
    performance: { now: () => 0 },
    fetch: url => page.fetch(url),
    setTimeout: (f, ms) => {
      timers.push({ f, ms });
      return timers.length;
    },
    clearTimeout: id => {
      if (timers[id - 1]) timers[id - 1].f = null;
    },
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame() {}
  });
  const settle = async () => {
    for (let i = 0; i < 30; i++) await new Promise(d => setImmediate(d));
  };
  const press = async (type = 'pointerdown') => {
    heard.dispatchEvent(new Event(type));
    await settle();
  };
  return { R, page, win, videos, rows, failed, timers, sent, pi, settle, press, last: () => videos[videos.length - 1] };
}
// local-copy.js, as much of it as the player asks (copies/app.ts)
const hasCopy = extra => ({
  copyFor: () => Promise.resolve({ url: 'blob:copy', why: '', pct: 100 }),
  copyBad(id) {
    this.bad = id;
  },
  status: () => null,
  makeWay() {},
  roll: () => Promise.resolve(null),
  rollWhy: () => '',
  rollSound: () => Promise.resolve(null),
  rollStatus: () => null,
  ...extra
});
const noCopyHere = (why, extra) => hasCopy({ copyFor: () => Promise.resolve({ url: null, why, pct: null }), ...extra });

(async () => {
  {
    const t = playerPage();
    t.win.__wpLocalCopy = hasCopy();
    t.R.loadItem('i1', { start: 10, trigger: 'item' });
    await t.settle();
    eq('copy: plays from disk', [t.last().src, t.R.P.copy, t.rows.length], ['blob:copy', true, 0]);
    t.last().fire('canplay');
    eq(
      'copy: the row at the first canplay',
      [
        t.rows.length,
        t.rows[0].srcKind,
        t.rows[0].action,
        t.rows[0].trigger,
        t.rows[0].pos,
        t.rows[0].itemId,
        t.rows[0].user,
        t.rows[0].deviceId,
        t.rows[0].item
      ],
      [1, 'copy', 'ok', 'item', 10, 'i1', 'alice', 'dev', r.itemTitle(t.page.item)]
    );
    t.last().fire('canplay');
    t.R.stopItem();
    eq('copy: one row per load', t.rows.length, 1);
  }
  // a converted stream loads from a little before its place: in the half second after a piece begins there may be no
  // sound (Jellyfin 12.0 to 12.4), and hls.js would ask for the piece before out of another encode
  {
    const from = async start => {
      const t = playerPage();
      Object.assign(t.page.ms, { SupportsDirectPlay: false, TranscodingUrl: '/videos/i1/master.m3u8' });
      t.R.loadItem('i1', { start, trigger: 'far-seek' });
      await t.settle();
      return t.page.hls.config.startPosition;
    };
    const at = await from(90.2);
    eq(
      'a converted stream: loads from before the half second, not from far before',
      [at < 89.5, at > 85],
      [true, true]
    );
    eq('a converted stream: never from before 0', await from(0.2), 0);
  }
  // an item left while it was still asking its questions: it has no <video> yet to take away
  {
    const t = playerPage();
    t.R.loadItem('i1', { trigger: 'item' });
    t.R.loadItem('i2', { trigger: 'item' });
    await t.settle();
    eq('stopped before its video: the next one loads', [t.R.P?.item, t.R.P?.loading, t.failed], ['i2', false, []]);
  }
  // a load whose questions time out: asked once more, then it gives up
  {
    const t = playerPage();
    t.page.late = true;
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq('late twice: the player gives up', [t.pi.length, t.failed], [2, ["This didn't load in time."]]);
  }
  // another player has said nothing to the room yet
  {
    const t = playerPage();
    Object.assign(t.R, { sentReadyRev: 1, sentEndedRev: 1, sentNextRev: 1, waitOn: true });
    t.R.loadItem('i1', { trigger: 'item' });
    eq(
      'a load: the room may be told it all again, and is no longer held by the player before',
      [t.R.sentReadyRev, t.R.sentEndedRev, t.R.sentNextRev, t.R.waitOn, t.sent.filter(m => m.type === 'tl-wait')],
      [-1, -1, -1, false, [{ type: 'tl-wait', rev: 1, on: false }]]
    );
  }
  // volume past 100% goes through an AudioContext: one that stopped (a phone's sleep) is asked again at every press
  {
    const t = playerPage(),
      node = () => ({ connect() {}, disconnect() {}, gain: {} });
    let refuse = true;
    const audio = (t.page.audio = {
      state: 'suspended',
      asked: 0,
      resume() {
        this.asked++;
        if (refuse) return Promise.reject(new Error('interrupted'));
        this.state = 'running';
        return Promise.resolve();
      },
      createMediaElementSource: node,
      createGain: node,
      createWaveShaper: node
    });
    t.page.prefs.wp_room_vol = '1.5';
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    await t.press();
    const first = audio.asked;
    await t.press();
    eq('boost: a press refused, the next one is heard too', [audio.asked - first, !!t.R.P.boost], [1, false]);
    refuse = false;
    await t.press();
    eq('boost: it runs', [audio.state, !!t.R.P.boost], ['running', true]);
    const all = audio.asked;
    await t.press();
    eq('boost: once it runs, a press is only a press', audio.asked, all);
    // a finger is a click to the browser only once it's lifted: the sound comes with that tap, not the one after
    audio.state = 'suspended';
    refuse = true;
    t.R.applyVolume();
    await t.press();
    refuse = false;
    await t.press('pointerup');
    eq("boost: a finger's first tap brings it back", audio.state, 'running');
  }
  // the room's subtitle timing changed while an ASS file still loads
  {
    const t = playerPage(),
      made = [];
    t.win.SubtitlesOctopus = function (o) {
      made.push(o.timeOffset);
    };
    t.page.ms.MediaStreams = [{ Index: 3, Type: 'Subtitle', Codec: 'ass', DeliveryUrl: '/s.ass' }];
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    t.R.setSub(3);
    t.R.suboffsets = { i1: 1.5 };
    await t.settle();
    eq('subtitles: drawn with the timing there is once they are in', made, [1.5]);
    t.R.setSub(3);
    t.R.setSub(3);
    await t.settle();
    eq('subtitles: put on twice while they load, one is drawn', made.length, 2);
  }
  // the CC button: there when the item has a subtitle, whatever the list says by then; back on: the one last on
  {
    const t = playerPage(),
      tracks = () => t.R.shown.bar.get().tracks,
      now = () => [tracks().subs.length < 2, t.R.P.subNow, tracks().sub]; // (without one, the bar has no CC)
    t.page.ms.MediaStreams = [
      { Index: 3, Type: 'Subtitle', Codec: 'subrip', Language: 'eng', DeliveryUrl: '/a.vtt' },
      { Index: 4, Type: 'Subtitle', Codec: 'subrip', Language: 'ger', DeliveryUrl: '/b.vtt' }
    ];
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    t.last().fire('loadedmetadata');
    eq('CC: there, and off', now(), [false, -1, -1]);
    t.R.toggleCc();
    eq('CC: on, the first one, and the list says so', now(), [false, 3, 3]);
    t.R.pickSub(4);
    t.R.toggleCc();
    eq('CC: off', now(), [false, -1, -1]);
    t.R.toggleCc();
    eq('CC: on again, the one last on', now(), [false, 4, 4]);
    t.page.ms.MediaStreams = [];
    t.R.loadItem('i2', { trigger: 'item' });
    await t.settle();
    t.last().fire('loadedmetadata');
    eq('CC: an item without subtitles has none', now(), [true, -1, -1]);
  }
  // loaded again (another sound, a fallback): the lists and CC stay in use meanwhile; the player gone, so are they
  {
    const t = playerPage(),
      tracks = () => t.R.shown.bar.get().tracks,
      lists = () => [tracks().sounds.length, tracks().sound, tracks().subs.length, tracks().sub],
      { kept } = t.page;
    t.page.ms.MediaStreams = [
      { Index: 1, Type: 'Audio', Codec: 'aac', Language: 'jpn' },
      { Index: 2, Type: 'Audio', Codec: 'aac', Language: 'eng' },
      { Index: 3, Type: 'Subtitle', Codec: 'subrip', DeliveryUrl: '/a.vtt' },
      { Index: 4, Type: 'Subtitle', Codec: 'subrip', DeliveryUrl: '/b.vtt' }
    ];
    t.R.loadItem('i1', { trigger: 'item' });
    eq('lists: a first load has none yet', lists(), [0, null, 0, -1]);
    await t.settle();
    t.last().fire('loadedmetadata');
    t.R.pickSub(3);
    eq('lists: loaded', lists(), [2, 1, 3, 3]);
    kept.length = 0;
    t.R.pickSound(2);
    eq('lists: another sound, still loading: said at once', [t.R.P.loading, lists()], [true, [2, 2, 3, 3]]);
    eq('lists: kept for the show', kept[0], ['wp_room_audio_s1', 'eng']);
    t.R.toggleCc();
    eq(
      'lists: CC pressed meanwhile',
      [lists(), kept.at(-1)],
      [
        [2, 2, 3, -1],
        ['wp_room_sub_s1', '-1']
      ]
    );
    t.R.pickSub(4);
    await t.settle();
    t.last().fire('loadedmetadata');
    eq('lists: a subtitle picked while it loaded is the one on then', [t.R.P.subNow, lists()], [4, [2, 2, 3, 4]]);
    t.R.stopItem();
    eq('lists: the player stopped: none, without a tick', lists(), [0, null, 0, -1]);
    t.R.pickSound(2);
    t.R.pickSub(3);
    t.R.toggleCc();
    eq('lists: and nothing to pick', t.R.P, null);
  }
  // how the subtitles look: a control under a hand is this page's alone, let go of it is everyone's
  {
    const t = playerPage(),
      look = () => t.R.shown.bar.get().look,
      box = t.R.$('wp-subbox'),
      set = [];
    box.style.setProperty = (k, v) => set.push(k + ' ' + v);
    t.R.roomMeta = { subStyle: { size: 120 } };
    t.R.renderSubStyle();
    eq("style: the room's", [look().size, look().opacity], [120, 0]);
    t.R.trySubStyle({ size: 150 });
    t.R.renderSubStyle(); // (a frame from the room)
    eq(
      'style: moved, it shows here at once and the room pulls nothing away',
      [look().size, set.at(-4), t.sent],
      [150, '--wp-sub-pos 6%', []]
    );
    eq('style: on the subtitles too', set.includes('--wp-sub-size 1.5'), true);
    t.R.dropSubStyle();
    eq("style: let go of where it was: the room's again", look().size, 120);
    t.R.trySubStyle({ bg: '#102030' });
    eq(
      'style: a background picked while there is none is one that shows',
      [look().bg, look().opacity],
      ['#102030', 75]
    );
    t.R.setSubStyle({ bg: '#112233' });
    t.R.setSubStyle({ opacity: 0 });
    eq(
      'style: let go of, it goes to the room',
      t.sent.map(m => [m.type, m.subStyle.size, m.subStyle.bg, m.subStyle.opacity]),
      [
        ['room-meta', 120, '#112233', 75],
        ['room-meta', 120, '#112233', 0]
      ]
    );
    t.R.dropSubStyle(); // (the focus leaves the slider before the server answered)
    eq('style: and stays until the room has it', look().bg, '#112233');
    t.R.resetSubStyle();
    eq('style: reset', t.sent.at(-1), { type: 'room-meta', subStyle: null });
  }
  // the bar says the timing there is; what draws the subtitles hears of it from whoever changed it
  {
    const t = playerPage();
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    t.R.P.octo = { timeOffset: 0, dispose() {} };
    t.R.P.pgs = { timeOffset: 0, dispose() {} };
    const now = () => [t.R.shown.bar.get().offset, t.R.P.octo.timeOffset, t.R.P.pgs.timeOffset];
    t.R.suboffsets = { i1: 1.5 };
    t.R.renderBar();
    eq('subtitle timing: drawing the bar only draws', now(), [1.5, 0, 0]);
    t.R.suboffsets = { i1: -2 };
    t.R.applyOffset();
    eq('subtitle timing: changed, it is said and used at once', now(), [-2, -2, -2]);
    t.R.shiftSubs(0.1);
    eq('subtitle timing: a step goes to the room', t.sent.at(-1), { type: 'suboffset', item: 'i1', s: -1.9 });
  }
  // what draws them doesn't load (there is no libpgs.js to import here), or the file itself
  {
    const t = playerPage(),
      FAILED = 'These subtitles failed to load.',
      last = () => t.page.msgs.at(-1);
    t.page.gone = ['subtitles-octopus.js'];
    t.page.fetch = () => Promise.reject(new Error('offline'));
    t.page.ms.MediaStreams = [
      { Index: 3, Type: 'Subtitle', Codec: 'ass', DeliveryUrl: '/s.ass' },
      { Index: 4, Type: 'Subtitle', Codec: 'PGSSUB', DeliveryUrl: '/s.sup' },
      { Index: 5, Type: 'Subtitle', Codec: 'subrip', DeliveryUrl: '/s.vtt' }
    ];
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    for (const index of [3, 4, 5]) {
      t.page.msgs.length = 0;
      t.R.setSub(index);
      t.R.setSub(-1);
      await t.settle();
      eq('subtitles ' + index + ' fail to load once they are off: nothing said', last(), undefined);
      t.R.setSub(index);
      await t.settle();
      eq('subtitles ' + index + ' fail to load: said', last(), FAILED);
    }
  }
  // a text subtitle put on again, as the room's synced file for it came: the one asked for last is shown, whichever
  // comes first
  {
    const t = playerPage(),
      asked = [];
    t.page.fetch = url => new Promise(done => asked.push({ url, done }));
    t.page.ms.MediaStreams = [{ Index: 3, Type: 'Subtitle', Codec: 'subrip', DeliveryUrl: '/s.vtt' }];
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    asked.length = 0; // (the link's measure)
    t.R.setSub(3);
    t.R.subfiles = { i1: { sub: 3, fmt: 'srt', key: 'k' } };
    t.R.setSub(3);
    const come = ({ done }, text) => done({ ok: true, text: async () => 'WEBVTT\n\n00:01.000 --> 00:02.000\n' + text });
    come(asked[1], 'synced');
    await t.settle();
    come(asked[0], 'as it was');
    await t.settle();
    eq(
      'subtitles: the older file coming in late changes nothing',
      [asked.map(a => a.url), t.R.P.cues.map(c => c.text)],
      [['/s.vtt', 'http://x/subsync/file/k.srt'], ['synced']]
    );
  }
  // the item loaded again: what each of the ways to it keeps of the load before, and what it starts over
  {
    const BURNED = { Index: 2, Type: 'Subtitle', Codec: 'dvdsub' },
      TEXT = { Index: 3, Type: 'Subtitle', Codec: 'subrip', DeliveryUrl: '/s.vtt' },
      HEVC = { fatal: true, type: 'm', details: 'bufferAppendError' },
      BROKEN = { fatal: true, type: 'other', details: 'x' };
    const pieces = {
      loaders: () => ({}),
      sound: () => null,
      url: 'u',
      at() {},
      info: () => ({ aheadS: 300 }),
      done: () => false,
      front: () => 1000,
      frontLead: 30,
      close() {},
      toStream() {}
    };
    // a player as it can stand by then: every option of its load is one a load without any wouldn't have
    const begin = async (o, lc, ms = { SupportsDirectPlay: false, TranscodingUrl: '/hls/main.m3u8' }) => {
      const t = playerPage();
      t.win.__wpLocalCopy = lc ?? noCopyHere('not-listed');
      Object.assign(t.page.ms, { MediaStreams: [BURNED, TEXT] }, ms);
      if (lc) t.page.item = { ...t.page.item, Type: 'Movie' };
      t.R.loadItem('i1', { audio: 1, sub: 2, start: 10, h264: true, tries: 1, trigger: 'item', ...o });
      await t.settle();
      return t;
    };
    const STREAM = { burn: 2, noDirect: true, noCopy: true, why: 'copy-failed' };
    const took = ({ R: { P: p } }) => {
      const { audioPick: audio, subPick: sub, startAt: start, h264, burn, noDirect, noCopy, why, trigger, tries } = p;
      return { audio, sub, start, h264, burn, noDirect, noCopy, why, trigger, tries };
    };
    const loadsAgain = (name, t, want) => {
      const all = { audio: 1, sub: 2, start: 42, h264: true, ...want },
        got = took(t);
      const differ = Object.keys(got).filter(k => (got[k] ?? null) !== (all[k] ?? null));
      eq(
        'loaded again, ' + name,
        differ.map(k => [k, got[k]]),
        []
      );
    };
    const file = () => Promise.resolve({ url: 'blob:copy', why: '', pct: 100 });

    let t = await begin(STREAM);
    t.R.reloadAt(77, 'far-seek');
    loadsAgain('a far jump', t, { ...STREAM, start: 77, trigger: 'far-seek', tries: 1 });
    t = await begin({ ...STREAM, tries: 0 });
    t.R.reloadAt(77, 'not-ready');
    loadsAgain('never ready', t, { ...STREAM, start: 77, trigger: 'not-ready', tries: 1 });

    t = await begin({ ...STREAM, tries: 0 });
    t.page.hls.h.e(null, BROKEN);
    t.timers.find(x => x.ms === 5000 && x.f).f();
    loadsAgain('a stream given up on', t, { ...STREAM, trigger: 'retry', tries: 1 });

    t = playerPage();
    t.page.late = true;
    t.R.loadItem('i1', { audio: 1, sub: 2, h264: true, trigger: 'item', ...STREAM });
    await t.settle();
    loadsAgain('a load that is late', t, { ...STREAM, trigger: 'retry', tries: 1 });

    t = await begin({ ...STREAM, h264: false });
    t.page.hls.h.e(null, HEVC);
    loadsAgain('HEVC refused', t, { ...STREAM, trigger: 'fallback', tries: 0 });

    const over = { noDirect: false, noCopy: false, why: '', trigger: 'track', tries: 0 };
    t = await begin(STREAM);
    t.R.setSub(3);
    loadsAgain('no burned-in subtitle any more', t, { ...over, sub: 3 });
    t = await begin({ ...STREAM, burn: null });
    t.R.setSub(2);
    loadsAgain('a burned-in subtitle', t, { ...over, burn: 2 });

    const noFile = { SupportsDirectPlay: true, TranscodingUrl: '/hls/main.m3u8' };
    t = await begin({ noCopy: true, why: 'copy-failed' }, null, noFile);
    t.last().error = { code: 4 };
    t.last().fire('error');
    loadsAgain('its file refused', t, {
      noDirect: true,
      noCopy: true,
      why: 'copy-failed',
      trigger: 'fallback',
      tries: 0
    });

    t = await begin({ noDirect: true }, hasCopy({ copyFor: file }));
    t.last().error = { code: 4 };
    t.last().fire('error');
    loadsAgain('a copy refused', t, {
      noDirect: true,
      noCopy: true,
      why: 'copy-failed',
      trigger: 'fallback',
      tries: 1
    });
    t = await begin({ noDirect: true }, hasCopy({ copyFor: file, status: () => ({ state: 'none' }) }));
    t.R.copyCheck();
    loadsAgain('a copy deleted', t, {
      noDirect: true,
      noCopy: false,
      why: 'copy-gone',
      trigger: 'fallback',
      tries: 0
    });

    const rolls = noCopyHere('queued', { roll: async () => pieces, rollSound: async () => 1 });
    const streamed = { noDirect: true, noCopy: true, trigger: 'fallback', tries: 0 };
    t = await begin({ noDirect: true }, rolls);
    t.R.curPos = () => 990;
    t.last().fire('seeking');
    loadsAgain('past the pieces', t, { ...streamed, start: 990, why: 'past-converted' });
    t = await begin({ noDirect: true }, rolls);
    t.page.hls.h.e(null, BROKEN);
    loadsAgain('its pieces refused', t, { ...streamed, why: 'pieces-failed' });

    // (without the subtitle, the fallback's <video> found it missing and loaded a third time)
    t = await begin({ burn: 2, h264: false, tries: 0 });
    const asked = t.pi.length;
    t.page.hls.h.e(null, HEVC);
    await t.settle();
    t.last().fire('loadedmetadata');
    await t.settle();
    eq(
      'HEVC refused with a burned-in subtitle on: one load, with the subtitle',
      [t.pi.slice(asked).map(b => b.SubtitleStreamIndex), t.R.P.subNow, t.R.P.h264],
      [[2], 2, true]
    );

    t = await begin({ h264: false, tries: 0 }, null, noFile);
    t.last().error = { code: 4 };
    t.last().fire('error');
    await t.settle();
    t.page.hls.h.e(null, HEVC);
    await t.settle();
    eq(
      'its file refused, then HEVC: the stream as H.264, not that file once more',
      [t.pi.length, t.R.P.method === 'DirectPlay', t.R.P.h264],
      [3, false, true]
    );
  }
  // the next item made ready while this one ends (aheadTick), and what its load takes of it
  {
    const start = async (lc, over) => {
      const t = playerPage();
      t.win.__wpLocalCopy = lc;
      Object.assign(t.page.ms, { Bitrate: 2e6 }, over && over.ms);
      t.R.TL = { rev: 1, phase: 'playing', at: 0, item: 'i1', queue: ['i2'], audio: null, sub: null };
      if (over && over.link) t.R.link = () => over.link;
      t.R.loadItem('i1', { trigger: 'item' });
      await t.settle();
      t.last().buffered = { length: 1, start: () => 0, end: () => 60 };
      t.last().fire('loadedmetadata');
      t.last().fire('canplay');
      t.on = t.last();
      t.tick = async () => {
        t.R.aheadTick();
        await t.settle();
      };
      t.go = async o => {
        t.R.TL = Object.assign({}, t.R.TL, { item: 'i2', queue: ['i3'], rev: 2 }, o);
        t.R.loadItem('i2', Object.assign({ audio: t.R.TL.audio, sub: t.R.TL.sub, start: 0, trigger: 'item' }, o));
        await t.settle();
      };
      return t;
    };
    // a file from Jellyfin
    const t = await start(noCopyHere('not-listed'), { link: { usual: 60e6, now: 0 } });
    const asked = t.pi.length;
    t.R.curPos = () => 20;
    await t.tick();
    eq('ahead: not yet', t.pi.length, asked);
    t.R.curPos = () => 42;
    await t.tick();
    await t.tick();
    const v = t.last();
    eq(
      'ahead: asked once, its file loading off the page, nothing said to Jellyfin',
      [t.pi.length - asked, /Videos\/i2\/stream/.test(v.src), v.parentNode, t.R.P.item, t.R.P.v === t.on],
      [1, true, undefined, 'i1', true]
    );
    v.readyState = 4;
    const src = v.src,
      rows = t.rows.length;
    await t.go();
    eq(
      'ahead: the load takes it as it is, with no more questions',
      [t.R.P.v === v, v.src === src, t.pi.length - asked, t.R.P.meta, t.R.P.method],
      [true, true, 1, true, 'DirectPlay']
    );
    eq('ahead: its row says so', [t.rows[rows].action, t.rows[rows].itemId, t.rows[rows].early], ['ok', 'i2', 'media']);

    // its load ends before it took what is ready: stopped at once, or the room went on to another
    for (const end of ['stopItem', 'loadItem']) {
      const s = await start(noCopyHere('not-listed'), { link: { usual: 60e6, now: 0 } });
      await s.tick();
      await s.tick();
      const early = s.last(),
        loading = /i2/.test(early.src);
      s.R.TL = { ...s.R.TL, item: 'i2', queue: [], rev: 2 };
      s.R.loadItem('i2', { audio: null, sub: null, start: 0, trigger: 'item' });
      s.R[end]('i3');
      eq('ahead, then ' + end + ' at once: its file stops loading', [loading, early.src], [true, '']);
    }

    const copyOfEach = hasCopy({ copyFor: id => Promise.resolve({ url: 'blob:' + id, why: '' }) });
    // a copy: no link needed, and not yet on screen for the copies
    const calls = [];
    const c = await start(
      hasCopy({
        copyFor: (id, ms, a, early) => (calls.push([id, !!early]), Promise.resolve({ url: 'blob:' + id, why: '' }))
      }),
      { link: { usual: 0, now: 0 } }
    );
    await c.tick();
    await c.tick();
    const cv = c.last();
    eq('ahead: a copy is ready', [cv === c.on, cv.src], [false, 'blob:i2']);
    await c.go();
    eq(
      'ahead: asked again as the load, then used',
      [c.R.P.v === cv, c.R.P.copy, calls],
      [
        true,
        true,
        [
          ['i1', false],
          ['i2', true],
          ['i2', false]
        ]
      ]
    );

    // what the load wants has changed: never the wrong file
    const other = await start(copyOfEach);
    await other.tick();
    await other.tick();
    const ov = other.last();
    other.win.__wpLocalCopy = noCopyHere('deleted-here');
    await other.go();
    eq(
      'ahead: its copy went: streamed, from a clean player',
      [/stream\?static/.test(ov.src), other.R.P.early],
      [true, 'info']
    );
    const pick = await start(noCopyHere('not-listed'), { link: { usual: 60e6, now: 0 } });
    await pick.tick();
    await pick.tick();
    const pv = pick.last();
    await pick.go({ sub: 3 });
    eq(
      'ahead: other tracks: let go, loaded as ever',
      [pv.src, pick.R.P.v === pv, pick.R.P.early],
      ['', false, undefined]
    );

    // a slow link, then a conversion: its answers only
    const slow = await start(noCopyHere('not-listed'), { link: { usual: 4e6, now: 0 } });
    slow.on.buffered = { length: 1, start: () => 0, end: () => 50 };
    await slow.tick();
    await slow.tick();
    eq('ahead: a link with nothing to spare starts no file', slow.last() === slow.on || !slow.last().src, true);
    const conv = await start(noCopyHere('not-listed'), {
      link: { usual: 60e6, now: 0 },
      ms: { SupportsDirectPlay: false, TranscodingUrl: '/videos/x/master.m3u8' }
    });
    const before = conv.page.hls;
    await conv.tick();
    await conv.tick();
    eq('ahead: no conversion is started early', [conv.page.hls === before, !!conv.last().src], [true, false]);
    const n = conv.pi.length;
    await conv.go();
    eq(
      'ahead: but its answers are in',
      [conv.pi.length - n, conv.R.P.early, conv.page.hls !== before],
      [0, 'info', true]
    );

    // Jellyfin hears the last one stopped before it hears this one play, however quick it is
    const said = [];
    let answer;
    const ord = await start(copyOfEach);
    ord.R.P.reported = true;
    Object.assign(ord.page, { said, stopped: () => new Promise(d => (answer = d)) });
    await ord.tick();
    await ord.tick();
    ord.last().readyState = 4;
    await ord.go();
    eq('ahead: Playing waits for the last Stopped', said, ['Stopped i1']);
    answer();
    await ord.settle();
    eq('ahead: then it goes', said, ['Stopped i1', 'Playing i2']);

    // the room goes back, or the queue changes: let go
    const back = await start(copyOfEach);
    await back.tick();
    await back.tick();
    const bv = back.last();
    back.R.curPos = () => 5;
    await back.tick();
    eq('ahead: a jump back lets it go', bv.src, '');
    back.R.curPos = () => 42;
    await back.tick();
    await back.tick();
    back.R.TL.queue = ['i9'];
    await back.tick();
    await back.tick();
    eq('ahead: another item next: that one', back.last().src, 'blob:i9');
  }
  // 2026-11-25: the whole copy the player had ready was deleted by hand: it loads again (its pieces, or
  // a stream) where the room is, before the <video> fails on it; a copy still here is left alone
  {
    const t = playerPage();
    let state = 'done',
      asked = 0;
    t.win.__wpLocalCopy = hasCopy({
      status: () => ({ state }),
      copyFor() {
        asked++;
        return state === 'done'
          ? Promise.resolve({ url: 'blob:copy', why: '', pct: 100 })
          : Promise.resolve({ url: null, why: 'not-listed', pct: null });
      }
    });
    t.R.loadItem('i1', { start: 10, trigger: 'item' });
    await t.settle();
    const was = t.last();
    t.R.copyCheck();
    await t.settle();
    eq('copy still here: nothing', [t.last() === was, asked], [true, 1]);
    state = 'none';
    t.R.copyCheck();
    await t.settle();
    eq(
      'copy deleted: loaded again, asking for a copy (or its pieces) once more, at the room',
      [t.last() !== was, asked, t.R.P.noCopy, t.R.P.startAt, t.R.P.trigger],
      [true, 2, false, 42, 'fallback']
    );
    eq("copy deleted: the copy load's row says it failed", t.rows.map(x => [x.srcKind, x.action]).slice(0, 1), [
      ['copy', 'failed']
    ]);
    // and the <video>'s own error on a copy that's gone asks again too, not for a stream only
    const u = playerPage();
    let st2 = 'done';
    u.win.__wpLocalCopy = hasCopy({ status: () => ({ state: st2 }) });
    u.R.loadItem('i1', { start: 10, trigger: 'item' });
    await u.settle();
    st2 = 'none';
    u.last().error = { code: 4 };
    u.last().fire('error');
    await u.settle();
    eq('copy gone, the video errs: not noCopy', u.R.P.noCopy, false);
  }
  // 2026-11-25: a stream whose loads all failed while Jellyfin restarted its encode: hls.js is given a
  // moment between tries, then the item loads once more from scratch, and only after that the Retry message
  {
    const t = playerPage();
    t.win.__wpLocalCopy = noCopyHere('not-listed');
    t.page.ms = {
      Id: 'm1',
      SupportsDirectPlay: false,
      SupportsDirectStream: false,
      TranscodingUrl: '/videos/i1/master.m3u8?AudioStreamIndex=1',
      DefaultAudioStreamIndex: 1,
      MediaStreams: [],
      Container: 'mkv'
    };
    t.R.loadItem('i1', { start: 10, trigger: 'item' });
    await t.settle();
    const first = t.page.hls,
      err = { fatal: true, type: 'n', details: 'fragLoadError', response: { code: 500 }, frag: { sn: 'initSegment' } };
    const waits = [];
    for (let i = 0; i < 5; i++) {
      const n = t.timers.length;
      first.h.e(null, err);
      waits.push(t.timers.length > n ? t.timers[t.timers.length - 1].ms : null);
    }
    eq('stream: each try after a wait, longer each time', waits, [1000, 2000, 4000, 8000, 8000]);
    first.h.e(null, err);
    await t.settle();
    const later = t.timers.filter(x => x.ms === 5000 && x.f);
    eq('stream: out of tries, a fresh load after a moment', [later.length, t.page.hls === first], [1, true]);
    later[0].f();
    await t.settle();
    eq(
      'stream: out of tries, it loads again from scratch (no message yet)',
      [t.failed, t.page.hls !== first, t.R.P.trigger, t.R.P.tries],
      [[], true, 'retry', 1]
    );
    eq(
      "stream: the failed load's row says what stopped it",
      t.rows.map(x => [x.action, x.detail]),
      [['failed', 'fragLoadError 500 init']]
    );
    for (let i = 0; i < 6; i++) t.page.hls.h.e(null, err);
    await t.settle();
    eq(
      'stream: failing again: the Retry message, no third load',
      [t.failed.length, t.timers.filter(x => x.ms === 5000 && x.f).length],
      [1, 1]
    );
    // the playlist itself didn't come: no tries that can't fetch it again, a fresh load at once
    const u = playerPage();
    u.win.__wpLocalCopy = noCopyHere('not-listed');
    u.page.ms = t.page.ms;
    u.R.loadItem('i1', { start: 10, trigger: 'item' });
    await u.settle();
    const h0 = u.page.hls;
    h0.h.e(null, { fatal: true, type: 'n', details: 'manifestLoadError', response: { code: 500 } });
    await u.settle();
    u.timers.filter(x => x.ms === 5000 && x.f)[0].f();
    await u.settle();
    eq(
      'stream: no playlist: loaded again, no tries first',
      [u.page.hls !== h0, u.R.P.trigger, u.rows.map(x => x.detail)],
      [true, 'retry', ['manifestLoadError 500']]
    );
  }
  // hls.js itself doesn't load (a dropped request, a deploy): as any other stream that failed
  {
    const t = playerPage();
    t.win.__wpLocalCopy = noCopyHere('not-listed');
    Object.assign(t.page.ms, { SupportsDirectPlay: false, TranscodingUrl: '/hls/main.m3u8' });
    t.page.gone = ['hls.min.js'];
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    const again = () => t.timers.filter(x => x.ms === 5000 && x.f);
    eq(
      'no hls.js: said, and loaded again after a moment',
      [t.page.msgs.at(-1), again().length, t.failed, t.rows.map(x => [x.action, x.detail])],
      ['Reconnecting to the stream…', 1, [], [['failed', 'hls.min.js']]]
    );
    again()[0]?.f();
    await t.settle();
    eq(
      'no hls.js twice: the Retry message',
      [t.page.scripts.length, t.failed],
      [2, ["Part of the player didn't load."]]
    );
    t.page.gone = [];
    t.R.loadItem('i1', { trigger: 'retry' });
    await t.settle();
    eq('no hls.js, then there it is: it plays', [t.page.scripts.length, !!t.R.P.hls], [3, true]);
  }
  // a browser without MediaSource: hls.js would say nothing at all
  {
    const t = playerPage();
    t.win.__wpLocalCopy = noCopyHere('not-listed');
    Object.assign(t.page.ms, { SupportsDirectPlay: false, TranscodingUrl: '/hls/main.m3u8' });
    t.page.noMse = true;
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq(
      'no MediaSource: said at once, and no second try',
      [t.failed, t.page.hls, t.timers.filter(x => x.ms === 5000 && x.f).length, t.rows.map(x => [x.action, x.detail])],
      [["This browser can't play a video the server has to convert."], null, 0, [['failed', 'no MediaSource']]]
    );
  }
  // #25: a whole copy that won't play streams from the same place, it doesn't dead-end
  for (const code of [3, 2, 4]) {
    const t = playerPage();
    t.win.__wpLocalCopy = hasCopy();
    t.R.loadItem('i1', { start: 10, trigger: 'item' });
    await t.settle();
    const bad = t.last();
    bad.error = { code };
    bad.fire('error');
    await t.settle();
    eq('copy failed (' + code + '): no dead end', t.failed, []);
    eq(
      'copy failed (' + code + '): streams, at the room',
      [t.R.P.copy, t.R.P.method, /stream\?static/.test(t.last().src), t.last() !== bad],
      [undefined, 'DirectPlay', true, true]
    );
    eq(
      'copy failed (' + code + '): marked only on a decode error',
      t.win.__wpLocalCopy.bad,
      code === 3 ? 'i1' : undefined
    );
    t.last().fire('canplay');
    eq(
      'copy failed (' + code + '): rows',
      t.rows.map(x => [x.srcKind, x.action, x.trigger, x.reason]),
      [
        ['copy', 'failed', 'item', undefined],
        ['direct', 'ok', 'fallback', 'copy-failed']
      ]
    );
    bad.fire('canplay');
    eq('copy failed (' + code + '): the old <video> says nothing more', t.rows.length, 2);
  }
  // the stream after it fails too: Retry's page, with one row for it
  {
    const t = playerPage();
    t.win.__wpLocalCopy = hasCopy();
    t.page.ms.SupportsDirectPlay = false;
    t.page.ms.TranscodingUrl = '/hls/main.m3u8';
    t.R.loadItem('i1', { noCopy: true, why: 'copy-failed', trigger: 'fallback' });
    await t.settle();
    t.page.hls.h.e(null, { fatal: true, type: 'other', details: 'x' });
    await t.settle();
    t.timers.filter(x => x.ms === 5000 && x.f)[0].f();
    await t.settle();
    eq(
      'a failed stream: once more from scratch, still not the copy that failed',
      [t.failed.length, t.R.P.noCopy, t.R.P.trigger],
      [0, true, 'retry']
    );
    t.page.hls.h.e(null, { fatal: true, type: 'other', details: 'x' });
    eq("a failed stream: then the page's Retry", t.failed.length, 1);
    eq(
      'a failed stream: the rows',
      t.rows.map(x => [x.srcKind, x.action, x.reason, x.detail]),
      [
        ['transcode', 'failed', 'copy-failed', 'x'],
        ['transcode', 'failed', 'copy-failed', 'x']
      ]
    );
  }
  // no outcome yet: stopped, or the 60 s timeout, and nothing after
  {
    const t = playerPage();
    t.win.__wpLocalCopy = noCopyHere('queued');
    t.page.ms.TranscodingUrl = '/hls/main.m3u8';
    t.R.loadItem('i1', { trigger: 'join' });
    await t.settle();
    const first = t.last();
    t.R.loadItem('i1', { audio: 2, trigger: 'track' });
    await t.settle();
    first.fire('canplay');
    eq(
      'a reload: the old load stopped',
      t.rows.map(x => [x.srcKind, x.action, x.trigger, x.reason]),
      [['direct', 'stopped', 'join', 'queued']]
    );
    const slow = t.timers.filter(x => x.ms === 60000 && x.f);
    eq('one timeout running', slow.length, 1);
    slow[0].f();
    t.last().fire('canplay');
    eq(
      'timeout: its row, and a late canplay adds none',
      t.rows.slice(1).map(x => [x.action, x.trigger]),
      [['timeout', 'track']]
    );
    t.R.stopItem();
    eq('timeout: stopping adds none', t.rows.length, 2);
  }
  // the reason of a stream, and reloads keeping it
  {
    const t = playerPage();
    t.win.__wpLocalCopy = noCopyHere('downloading', {
      copyFor(id, ms, audio) {
        this.asked = [id, ms.Id, audio];
        return Promise.resolve({ url: null, why: 'downloading', pct: 40 });
      }
    });
    t.page.ms.TranscodingUrl = '/hls/main.m3u8';
    t.R.loadItem('i1', { audio: 2, trigger: 'item' });
    await t.settle();
    eq('copyFor: told the source and the sound', t.win.__wpLocalCopy.asked, ['i1', 'm1', 2]);
    t.last().fire('canplay');
    eq('a stream: why, and how much of the copy is here', [t.rows[0].reason, t.rows[0].pct], ['downloading', 40]);
  }
  {
    const t = playerPage();
    t.win.__wpLocalCopy = hasCopy();
    t.R.loadItem('i1', { burn: 2, trigger: 'track' });
    await t.settle();
    eq('burned subtitles: no copy asked for', [t.R.P.why, t.R.P.copy], ['burned-subs', undefined]);
    delete t.win.__wpLocalCopy;
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq('local-copy.js not here', t.R.P.why, 'not-ready');
  }
  // a direct file that won't load: once more as a stream, keeping why it isn't a copy
  {
    const t = playerPage();
    t.win.__wpLocalCopy = hasCopy();
    t.page.ms.TranscodingUrl = '/hls/main.m3u8';
    t.R.loadItem('i1', { noCopy: true, why: 'pieces-failed', trigger: 'fallback' });
    await t.settle();
    const v = t.last();
    v.error = { code: 4 };
    v.fire('error');
    await t.settle();
    eq(
      'noDirect: keeps why, still no copy',
      [t.R.P.why, t.R.P.noDirect, t.R.P.method === 'DirectPlay'],
      ['pieces-failed', true, false]
    );
    eq(
      "noDirect: the failed load's row",
      t.rows.map(x => [x.action, x.reason]),
      [['failed', 'pieces-failed']]
    );
  }
  // movies: in pieces, or why not
  {
    const sess = o =>
      Object.assign(
        {
          loaders: () => ({}),
          sound: () => null,
          url: 'u',
          at() {},
          info: () => ({ aheadS: 300, held: 50 }),
          done: () => false,
          front: () => 1000,
          frontLead: 30,
          close() {
            this.closed = true;
          },
          toStream() {
            this.streamed = true;
          }
        },
        o
      );
    const movie = { Id: 'i1', Type: 'Movie', Name: 'Heat', RunTimeTicks: 6e10 };
    let t = playerPage();
    t.page.item = movie;
    const s1 = sess();
    t.win.__wpLocalCopy = noCopyHere('not-listed', {
      roll(id, o) {
        this.opened = o.pos;
        return Promise.resolve(s1);
      },
      rollStatus: () => ({ held: 50, size: 200 })
    });
    t.R.loadItem('i1', { start: 7, trigger: 'item' });
    await t.settle();
    t.last().fire('canplay');
    eq('pieces: opened where the room is', t.win.__wpLocalCopy.opened, 7);
    eq(
      'pieces: the row',
      [t.rows[0].srcKind, t.rows[0].reason, t.rows[0].ahead, t.rows[0].pct],
      ['pieces', undefined, 300, 25]
    );
    // past what the server has converted: the rest streams
    t.R.curPos = () => 990;
    t.last().fire('seeking');
    await t.settle();
    eq('past-converted', [s1.streamed, t.R.P.why, t.R.P.copy, t.pi.length], [true, 'past-converted', undefined, 2]);
    // the copy refused by the player
    t = playerPage();
    t.page.item = movie;
    const s2 = sess();
    t.win.__wpLocalCopy = noCopyHere('queued', { roll: () => Promise.resolve(s2), rollStatus: () => null });
    t.R.loadItem('i1', { start: 0, trigger: 'item' });
    await t.settle();
    t.page.hls.h.e(null, { fatal: true, type: 'other', details: 'x' });
    await t.settle();
    eq(
      'pieces-failed: streams, the failure on the row',
      [t.R.P.why, t.rows.map(x => [x.srcKind, x.action])],
      ['pieces-failed', [['pieces', 'failed']]]
    );
    // hls.js didn't load, or this browser can't run it: the pieces are let go of, and the movie streams (its file
    // may play as it is)
    for (const without of [{ gone: ['hls.min.js'] }, { noMse: true }]) {
      t = playerPage();
      Object.assign(t.page, { item: movie }, without);
      const s3 = sess();
      t.win.__wpLocalCopy = noCopyHere('queued', { roll: () => Promise.resolve(s3), rollStatus: () => null });
      t.R.loadItem('i1', { trigger: 'item' });
      await t.settle();
      eq(
        'pieces, ' + Object.keys(without) + ': closed, and streamed',
        [s3.closed, t.R.P.why, t.R.P.method, t.rows.map(x => [x.srcKind, x.action])],
        [true, 'pieces-failed', 'DirectPlay', [['pieces', 'failed']]]
      );
    }
    // why roll() said no is the reason, not the whole copy's
    t = playerPage();
    t.page.item = movie;
    t.win.__wpLocalCopy = noCopyHere('queued', { roll: () => Promise.resolve(null), rollWhy: () => 'slot-busy' });
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq('roll null: its reason', t.R.P.why, 'slot-busy');
    t = playerPage();
    t.page.item = movie;
    t.win.__wpLocalCopy = noCopyHere('queued', { roll: () => Promise.resolve(null), rollWhy: () => '' });
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq("roll null with nothing said: the copy's reason stands", t.R.P.why, 'queued');
    // a sound its pieces don't hold streams, as before; asked or not, it never opens
    t = playerPage();
    t.page.item = movie;
    t.win.__wpLocalCopy = noCopyHere('queued', {
      roll() {
        this.opened = true;
        return Promise.resolve(null);
      }
    });
    t.R.loadItem('i1', { audio: 3, trigger: 'item' });
    await t.settle();
    eq('pieces, another sound: streams', [t.win.__wpLocalCopy.opened, t.R.P.why], [undefined, 'other-audio']);
    // the roll says it carries the track picked: it opens, and the menu says that track
    t = playerPage();
    t.page.item = movie;
    t.win.__wpLocalCopy = noCopyHere('queued', {
      rollSound: () => Promise.resolve(3),
      roll() {
        this.opened = true;
        return Promise.resolve(sess({ sound: () => 3 }));
      }
    });
    t.R.loadItem('i1', { audio: 3, trigger: 'item' });
    await t.settle();
    eq(
      "pieces, the roll's own sound picked: opens",
      [t.win.__wpLocalCopy.opened, t.R.P.copy, t.R.P.sound],
      [true, true, 3]
    );
    t = playerPage();
    t.page.item = movie;
    t.win.__wpLocalCopy = noCopyHere('queued', {
      rollSound: () => Promise.resolve(2),
      roll() {
        this.opened = true;
        return Promise.resolve(sess());
      }
    });
    t.R.loadItem('i1', { audio: 3, trigger: 'item' });
    await t.settle();
    eq(
      'pieces, the roll carries another: never opens, streams',
      [t.win.__wpLocalCopy.opened, t.R.P.why],
      [undefined, 'other-audio']
    );
  }
  // ---- the sound picked is the sound heard (production 2026-11-10, Show A S2 in the room "Show A / Show B") ----
  // A Jellyfin as 10.11 measured: the pick counts only with MediaSourceId (else the account's
  // remembered track comes back), and with the room's profile only the first track plays as is.
  {
    const v = { Index: 0, Type: 'Video', Codec: 'hevc' };
    const mixed = {
      Id: 'm1',
      Container: 'mkv',
      MediaStreams: [
        v,
        { Index: 1, Type: 'Audio', Codec: 'opus', Language: 'jpn', DisplayTitle: 'Japanese' },
        { Index: 2, Type: 'Audio', Codec: 'opus', Language: 'eng', IsDefault: true, DisplayTitle: 'English - Default' },
        { Index: 3, Type: 'Subtitle', Codec: 'ass', Language: 'eng' }
      ]
    };
    const s1 = {
      Id: 'm1',
      Container: 'mkv',
      MediaStreams: [
        v,
        { Index: 1, Type: 'Subtitle', Codec: 'ass' },
        { Index: 2, Type: 'Audio', Codec: 'aac', Language: 'eng', IsDefault: true },
        { Index: 3, Type: 'Audio', Codec: 'aac', Language: 'jpn' }
      ]
    };
    const jellyfin = (t, src, remembered) => {
      t.page.item = Object.assign({}, t.page.item, { MediaSources: [src] });
      Object.defineProperty(t.page, 'ms', {
        configurable: true,
        get() {
          const b = t.pi[t.pi.length - 1] || {},
            ms = JSON.parse(JSON.stringify(src));
          const a = b.MediaSourceId === src.Id && b.AudioStreamIndex != null ? b.AudioStreamIndex : remembered;
          const first = ms.MediaStreams.filter(s => s.Type === 'Audio')[0].Index;
          return Object.assign(ms, {
            DefaultAudioStreamIndex: a,
            SupportsDirectPlay: b.EnableDirectPlay !== false && a === first,
            SupportsDirectStream: true,
            TranscodingUrl: '/videos/i1/master.m3u8?AudioCodec=aac&AudioStreamIndex=' + a
          });
        }
      });
    };
    const menu = t => {
      const { sounds, sound } = t.R.shown.bar.get().tracks;
      return sounds.map(s => s.index).filter(index => index === sound);
    };
    const heard = t => [
      t.R.P.method === 'DirectPlay' ? 'file' : /AudioStreamIndex=(\d+)/.exec(t.R.P.ms.TranscodingUrl)[1] | 0,
      t.R.P.sound,
      menu(t)
    ];
    let t = playerPage();
    jellyfin(t, mixed, 2);
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq('sound: the request names the source (so Jellyfin applies a pick)', t.pi[0].MediaSourceId, 'm1');
    eq(
      "sound: none picked, the account's English (flagged, not first): streamed English, the menu says English",
      heard(t),
      [2, 2, [2]]
    );
    for (const pick of [1, 2, 1]) {
      t.R.loadItem('i1', { audio: pick, trigger: 'track' });
      await t.settle();
      eq(
        'sound: pick ' + pick + ' plays ' + pick + ' (it played the one before)',
        [t.pi[t.pi.length - 1].AudioStreamIndex, heard(t)],
        [pick, [pick, pick, [pick]]]
      );
    }
    // the first track asked for: Jellyfin would let it play as is, but an MKV whose flagged track is
    // another isn't known to sound like it (an MP4 plays the flagged one): streamed
    eq('sound: Japanese (first) on the dual-audio MKV is streamed, not direct', t.R.P.method !== 'DirectPlay', true);
    t = playerPage();
    jellyfin(t, s1, 2);
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq('sound: first track flagged and wanted: plays as is, the menu says it', heard(t), ['file', 2, [2]]);
    // the show's sound, saved by language, finds each episode's track; an old index that isn't a sound track here is dropped
    t = playerPage();
    jellyfin(t, s1, 2);
    t.page.prefs['wp_room_audio_s1'] = 'jpn';
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq("sound: the show's Japanese is track 3 in S1", [t.pi[0].AudioStreamIndex, heard(t)], [3, [3, 3, [3]]]);
    t = playerPage();
    jellyfin(t, s1, 2);
    t.page.prefs['wp_room_audio_s1'] = '1';
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq(
      "sound: an old saved index that's a subtitle here asks for nothing",
      [t.pi[0].AudioStreamIndex, heard(t)],
      [undefined, ['file', 2, [2]]]
    );
    t = playerPage();
    jellyfin(t, s1, 2);
    t.R.loadItem('i1', { audio: 1, trigger: 'join' });
    await t.settle();
    eq(
      "sound: the timeline's track that isn't a sound track here is dropped",
      [t.pi[0].AudioStreamIndex, t.R.P.audioPick],
      [undefined, null]
    );
    // a copy: the menu says the copy's own track
    t = playerPage();
    jellyfin(t, mixed, 2);
    t.win.__wpLocalCopy = hasCopy({
      copyFor: () => Promise.resolve({ url: 'blob:copy', why: '', pct: 100, sound: 1 })
    });
    t.R.loadItem('i1', { trigger: 'item' });
    await t.settle();
    eq('sound: a copy shows the track it plays', [t.R.P.copy, t.R.P.sound, menu(t)], [true, 1, [1]]);
  }
  // the real room-shows.js and room-sync.js: the queue reaches the download list, and a load says what asked for it
  {
    const vm = require('vm');
    const items = {
      q1: { Id: 'q1', Type: 'Episode', Name: 'One' },
      q2: { Id: 'q2', Type: 'Movie', Name: 'Two' },
      q3: { Id: 'q3', Type: 'Episode', Name: 'Three' }
    };
    const fed = [],
      asked = [],
      loads = [];
    const lcStub = {
      ahead: () => 2,
      setRoomList: l => fed.push(l),
      getItem: id => {
        asked.push(id);
        return id === 'q9' ? Promise.reject(new Error('no')) : Promise.resolve(items[id]);
      }
    };
    const el = () => ({ style: {}, classList: { toggle() {} }, appendChild() {} });
    const R = Object.assign({}, r, {
      $: el,
      shown: createShown(),
      BASE: '',
      jf: () => Promise.resolve({}),
      item: () => Promise.resolve({}),
      msg() {},
      send() {},
      status() {},
      pref: (k, d) => d,
      showInfo: {},
      SHOWS: [],
      ready() {},
      renderInfo() {},
      renderBar() {},
      err: Error,
      sNow: () => 0,
      curPos: () => 0,
      loadItem: (id, o) => loads.push([id, o.trigger]),
      me: 'a',
      stopItem() {},
      dropAhead() {},
      dropFrame() {},
      infoState() {},
      HOLDERS: [],
      infoShown: () => false,
      itemInfo: () => null,
      askItem() {}
    });
    const ctx = {
      window: { __wpRoomApp: R, __wpLocalCopy: lcStub, addEventListener() {} },
      console,
      Promise,
      document: {},
      setTimeout: () => 0,
      clearTimeout() {},
      JSON,
      Math,
      Date
    };
    vm.runInNewContext(fs.readFileSync(path.join(WEB_DIST, 'room-sync.js'), 'utf8'), ctx);
    // (React is there on the page, and nothing is drawn here)
    ctx.window.__wpUiBase = new Proxy({}, { get: () => new Proxy({}, { get: () => function () {} }) });
    vm.runInNewContext(fs.readFileSync(path.join(WEB_DIST, 'room-shows.js'), 'utf8'), ctx);
    const settle = async () => {
      for (let i = 0; i < 10; i++) await new Promise(d => setImmediate(d));
    };
    const ids = () => fed[fed.length - 1].map(x => x.Id + ':' + x.Type);
    R.onTimeline({ item: 'now', pos: 0, phase: 'paused', at: 0, rev: 1, queue: ['q1', 'q2', 'q3'] }, true);
    eq("onTimeline: coming in on what's on is a join", loads, [['now', 'join']]);
    eq('feed: asked at once, nothing guessed before the answer', [ids(), asked], [[], ['q1', 'q2']]);
    await settle();
    eq('feed: the first n queued, each with its type (a movie must come in pieces)', ids(), ['q1:Episode', 'q2:Movie']);
    R.onTimeline({ item: 'q1', pos: 0, phase: 'paused', at: 0, rev: 2, queue: ['q2', 'q3'] }, false);
    eq('onTimeline: the room moving on is an item start', loads[1], ['q1', 'item']);
    await settle();
    eq('feed: each looked up once', asked, ['q1', 'q2', 'q3']);
    eq('feed: it moves with the room', ids(), ['q2:Movie', 'q3:Episode']);
    R.onTimeline({ item: 'q1', pos: 0, phase: 'paused', at: 0, rev: 3, queue: ['q9'] }, false);
    await settle();
    eq('feed: a lookup that failed leaves it off', ids(), []);
    R.onTimeline({ item: 'q1', pos: 0, phase: 'paused', at: 0, rev: 4, queue: ['q9'] }, false);
    await settle();
    eq('feed: and is asked again', asked.filter(x => x === 'q9').length, 2);
    R.onTimeline(null, false);
    eq('feed: nothing on', ids(), []);
  }
  finish();
})().catch(e => {
  console.error(e);
  process.exit(1);
});
// ---- skip and up next ----
{
  const T = 1e7,
    seg = (Type, a, b) => ({ Type, StartTicks: a * T, EndTicks: b * T }),
    END = 1452;
  const sample = [seg('Preview', 1420, 1452), seg('Intro', 0, 90), seg('Outro', 1330, 1419)];
  const brief = l => l.map(x => [x.type, x.label, x.start, x.end].join(' '));
  const segs = r.parseSegments(sample, END);
  eq('segments: sorted, Outro + Preview one span', brief(segs), [
    'Intro Skip Intro 0 90',
    'Outro Skip Credits 1330 1452'
  ]);
  const gap = s => [seg('Outro', 100, 200), seg('Preview', 200 + s, 260)];
  [
    [
      'the kinds kept',
      [seg('Commercial', 10, 40), seg('Unknown', 50, 60), seg('Recap', 100, 140), seg('constructor', 1, 9), null],
      END,
      ['Recap Skip Recap 100 140']
    ],
    [
      'inverted and short go',
      [seg('Intro', 90, 0), seg('Recap', 100, 101.9), seg('Preview', 200, 202)],
      END,
      ['Preview Skip Preview 200 202']
    ],
    ['clamped to the end', [seg('Outro', 1400, 1500)], END, ['Outro Skip Credits 1400 1452']],
    ['clamped under 2 s goes', [seg('Outro', 1451, 1500)], END, []],
    ['bad ticks go', [{ Type: 'Intro' }, { Type: 'Intro', StartTicks: 'x', EndTicks: 50 }], END, []],
    ['end unknown: nothing to clamp to', [seg('Intro', 0, 90)], 0, ['Intro Skip Intro 0 90']],
    ['nothing there', null, END, []],
    ['an empty list', [], END, []],
    ['merge: a 1 s gap', gap(1), 300, ['Outro Skip Credits 100 260']],
    ['merge: exactly 2 s', gap(2), 300, ['Outro Skip Credits 100 260']],
    ['merge: a 3 s gap', gap(3), 300, ['Outro Skip Credits 100 200', 'Preview Skip Preview 203 260']]
  ].forEach(([name, l, end, want]) =>
    eq('segments: ' + name, brief(r.parseSegments(r.readSegments({ Items: l })?.Items, end)), want)
  );

  const early = r.parseSegments([seg('Outro', 1300, 1400)], END),
    longIntro = r.parseSegments([seg('Intro', 1400, 1452)], END),
    sk = (label, act, to) => ({ label, act, to });
  [
    ['at the start of the intro', segs, 0, END, true, sk('Skip Intro', 'seek', 90)],
    ['at 89.9', segs, 89.9, END, true, sk('Skip Intro', 'seek', 90)],
    ['at 90 it has gone (half-open)', segs, 90, END, true, null],
    ['between the spans', segs, 700, END, true, null],
    ['the tail, next queued, moves on', segs, 1400, END, true, sk('Skip Credits', 'next', END)],
    ['the tail, nothing queued, goes to the end', segs, 1400, END, false, sk('Skip Credits', 'seek', END)],
    ['with 2 s of the item left', segs, 1450, END, true, sk('Skip Credits', 'next', END)],
    ['under 2 s of the item left', segs, 1450.1, END, true, null],
    ['an Outro with an epilogue after it seeks past it', early, 1350, END, true, sk('Skip Credits', 'seek', 1400)],
    ['an Intro never moves the room on', longIntro, 1410, END, true, sk('Skip Intro', 'seek', 1452)],
    ['end unknown', segs, 10, 0, true, null]
  ].forEach(([name, l, pos, end, queued, want]) => eq('button: ' + name, r.skipAction(l, pos, end, queued), want));

  eq('countdown: starts at the tail', r.upNextStart(segs, END), 1330);
  eq('countdown: deadline 15 s on', r.upNextDeadline(1330, END), 1345);
  eq('countdown: no segments: 15 s before the end', r.upNextStart([], END), 1437);
  eq('countdown: deadline capped at the end', r.upNextDeadline(1437, END), END);
  eq('countdown: an Outro well before the end starts nothing early', r.upNextStart(early, END), 1437);
  eq(
    'countdown: a short tail starts where it starts',
    r.upNextStart(r.parseSegments([seg('Preview', 1445, 1452)], END), END),
    1445
  );
  eq('countdown: an item shorter than the count', r.upNextStart([], 10), 0);
  eq('countdown: end unknown', r.upNextStart([], 0), null);

  const tl = o =>
    Object.assign(
      { item: 'i', phase: 'playing', pos: 1330, at: 0, why: 'load', queue: ['n'], nextAt: null, stay: '' },
      o
    );
  const at = s => (s - 1330) * 1000; // server time the playing tl above is at position s
  eq('arm: before the start', r.upNextArm(tl({ pos: 1329 }), at(1329.9), segs, END), null);
  eq('arm: at the start', r.upNextArm(tl(), at(1330), segs, END), 1345);
  eq('arm: inside the count', r.upNextArm(tl(), at(1344), segs, END), 1345);
  eq('arm: a seek past the deadline arms nothing', r.upNextArm(tl(), at(1345), segs, END), null);
  eq(
    'arm: not armed twice, not after a Cancel, not paused, nothing queued',
    [
      r.upNextArm(tl({ nextAt: 1345 }), at(1340), segs, END),
      r.upNextArm(tl({ stay: 'Bob' }), at(1340), segs, END),
      r.upNextArm(tl({ phase: 'paused', pos: 1340 }), 0, segs, END),
      r.upNextArm(tl({ queue: [] }), at(1340), segs, END)
    ],
    [null, null, null, null]
  );

  const next = { Type: 'Episode', ParentIndexNumber: 1, IndexNumber: 2, Name: 'Two' };
  const armed = tl({ nextAt: 1345 }),
    A = o => tl(Object.assign({ nextAt: 1345 }, o)),
    paused = A({ phase: 'paused', pos: 1338.2, why: 'pause' }),
    ended = o => tl(Object.assign({ phase: 'paused', why: 'ended' }, o)),
    view = (text, go, cancel) => ({ text, title: 'S1E2 Two', go, cancel, auto: false });
  // [name, timeline, server time, the field looked at (null: all of it), want, the next item]
  [
    ['counts down', armed, at(1332.5), null, view('Up next in 13', 'Play now', true)],
    ['a movie goes by its name', armed, at(1332.5), 'title', 'Film', { Type: 'Movie', Name: 'Film' }],
    ['the title not in yet', armed, at(1332.5), 'title', '', null],
    ['not armed', tl(), at(1335), null, null],
    ['nothing queued', A({ queue: [] }), at(1335), null, null],
    ['frozen while paused', paused, 1e6, 'text', 'Up next in 7'],
    ['frozen while paused, later on', paused, 9e9, 'text', 'Up next in 7'],
    ['frozen while buffering', A({ phase: 'waiting', pos: 1338.2, why: 'buffering' }), 9e9, 'text', 'Up next in 7'],
    ['at zero says so', armed, at(1345), 'text', 'Up next'],
    ['at zero: auto', armed, at(1345), 'auto', true],
    ['not a moment early', armed, at(1344.9), 'auto', false],
    ['auto while waiting (stuck there)', A({ phase: 'waiting', pos: 1345, why: 'buffering' }), 0, 'auto', true],
    ['never past a viewer who dropped', A({ phase: 'waiting', pos: 1345, why: 'dropped' }), 0, 'auto', false],
    ['paused at zero: no auto', A({ phase: 'paused', pos: 1345 }), 0, 'auto', false],
    ['a deadline within 1 s of the end leaves it to tl-ended', tl({ nextAt: 1451.5 }), at(1451.6), 'auto', false],
    ['exactly 1 s from it does not', tl({ nextAt: 1451 }), at(1451), 'auto', true],
    ['the room stopped: Play next, no Cancel', ended({ pos: END }), 0, null, view('Up next', 'Play next', false)],
    ['stopped with nothing queued', ended({ queue: [] }), 0, null, null]
  ].forEach(([name, t, now, key, want, item = next]) => {
    const v = r.upNextView(t, now, END, item);
    eq('view: ' + name, v && key ? v[key] : v, want);
  });
  eq(
    'statusLine: who cancelled',
    r.statusLine(tl({ stay: 'Bob' }), 'alice'),
    'Stopping after this one (Bob cancelled).'
  );
  eq(
    'statusLine: a next one playing says nothing over the picture',
    r.statusLine(tl({ why: 'next', by: 'bob', byNick: 'Bob' }), 'alice'),
    ''
  );
}

// ---- the wheel over a volume slider ----
{
  const run = (f, evs) => {
    let acc = 0;
    return evs.map(([dy, mode]) => {
      const w = f(acc, dy, mode);
      acc = w.acc;
      return w.steps;
    });
  };
  const evs = [
    [-100, 0],
    [100, 0],
    [-3, 1],
    [10, 0],
    [10, 0],
    [10, 0],
    [10, 0],
    [-10, 0],
    [-10, 0],
    [20, 0],
    [0, 0],
    [1, 2]
  ];
  eq(
    'wheel: a notch is one step, up is louder; small deltas add up; turning resets',
    run(r.wheelSteps, evs),
    [1, -1, 1, 0, 0, 0, -1, 0, 0, 0, 0, -1]
  );
}

// ---- the homepage's name and color editor ----
{
  const { parseColor } = from('overlay', 'words');
  eq(
    "you: each color offered is a name the chat's /color takes, once",
    [r.colorSwatches().filter(c => parseColor(c.name) !== c.hex), new Set(r.colorSwatches().map(c => c.hex)).size],
    [[], 15]
  );
  const pid = '0123456789abcdef'.repeat(2);
  const ids = [pid, '', null, undefined, pid + '0', '../config.json', pid.toUpperCase(), 'javascript:alert(1)'];
  eq('you: only a picture id has an address', ids.map(r.picPath), [
    '/pictures/' + pid + '.jpg',
    '',
    '',
    '',
    '',
    '',
    '',
    ''
  ]);
  const who = [{ user: 'alice', name: 'Ally', pic: pid }];
  eq('whoOf: the server says whose each name is', r.whoOf(who, ['Ally']), who);
  eq('whoOf: names alone', r.whoOf(undefined, ['Ally']), [{ user: 'Ally', name: 'Ally', pic: '' }]);
  eq('whoOf: a list of another kind', r.whoOf({}, ['Ally']), [{ user: 'Ally', name: 'Ally', pic: '' }]);
  eq('whoOf: nobody', r.whoOf(undefined, undefined), []);
  const sq = (...a) => {
    const s = r.cropSquare(...a);
    return [s.x, s.y, s.side, s.cx, s.cy];
  };
  eq('cropSquare: the middle of a wide one', sq(400, 200, 1, 200, 100), [100, 0, 200, 200, 100]);
  eq('cropSquare: the middle of a tall one', sq(200, 400, 1, 100, 200), [0, 100, 200, 100, 200]);
  eq('cropSquare: never past an edge', sq(400, 200, 1, 9999, -50), [200, 0, 200, 300, 100]);
  eq('cropSquare: zoomed in, around the point', sq(400, 200, 4, 300, 150), [275, 125, 50, 300, 150]);
  eq('cropSquare: zoomed in, into the corner', sq(400, 200, 4, 0, 0), [0, 0, 50, 25, 25]);
  eq('cropSquare: never wider than the picture', sq(400, 200, 0.2, 200, 100), [100, 0, 200, 200, 100]);
  eq(
    'you: no color picked is a hue from the account name',
    /^hsl\(\d+, 70%, 66%\)$/.test(r.colorForUser('alice')),
    true
  );
}
// ---- quality levels and the connection to the server (2026-12-11) ----
{
  eq(
    'levelFor: the highest level 70% of the connection carries; the lowest when none fits; 0 unknown',
    [r.levelFor(84e6), r.levelFor(9.3e6), r.levelFor(4.5e6), r.levelFor(1.2e6), r.levelFor(0)],
    [40e6, 6e6, 3e6, 2e6, 0]
  );
  eq('levelFor with a ceiling (copies Auto)', [r.levelFor(84e6, 5e6), r.levelFor(4.5e6, 5e6)], [5e6, 3e6]);
  const t = 1.8e12;
  let l = r.linkAdd([], { t, bps: 9e6, src: 'copy' });
  l = r.linkAdd(l, { t: t + 60000, bps: 8e6, src: 'copy' }); // same source within 5 min: the latest
  l = r.linkAdd(l, { t: t + 61000, bps: 4e6, src: 'pieces' });
  eq(
    'linkAdd: one sample per source per 5 min, the latest',
    l.map(x => [x.src, x.bps]),
    [
      ['copy', 8e6],
      ['pieces', 4e6]
    ]
  );
  l = r.linkAdd(l, { t: t + 6 * 60000, bps: 10e6, src: 'copy' });
  eq('linkAdd: past 5 min, another sample', l.length, 3);
  let many = [];
  for (let i = 0; i < 40; i++) many = r.linkAdd(many, { t: t + i * 6 * 60000, bps: 1e6 + i, src: 'copy' });
  eq('linkAdd: 30 kept, the newest', [many.length, many[0].bps], [30, 1e6 + 10]);
  eq(
    'linkAdd: none older than 30 days, nothing unmeasured',
    r.linkAdd([{ t: t - 31 * 86400000, bps: 5e6, src: 'test' }], { t, bps: 0, src: 'test' }),
    []
  );
  const sum = r.linkSummary(l, t + 6 * 60000 + 1000);
  eq(
    'linkSummary: usual = the median, now = the last 3 minutes, Auto at most 5 Mbps',
    [sum.usual, sum.now, sum.n, sum.fits, sum.auto],
    [8e6, 10e6, 3, 5e6, 5e6]
  );
  const slowLink = r.linkSummary([{ t, bps: 2.5e6, src: 'pieces' }], t + 3600e3);
  eq('linkSummary: a slow link, nothing right now', [slowLink.usual, slowLink.now, slowLink.auto], [2.5e6, 0, 2e6]);
  eq('linkSummary: nothing measured -> Auto 5 Mbps', r.linkSummary([], t).auto, 5e6);
  // linkStandIn: a stream's cap without the speed test, from a connection measured lately
  const day = 86400000;
  eq('linkStandIn: one just now: that one', r.linkStandIn(l, t + 6 * 60000 + 1000), 10e6);
  eq('linkStandIn: nothing just now, 3 lately: their median', r.linkStandIn(l, t + day), 8e6);
  eq('linkStandIn: the samples over 3 days old: test', r.linkStandIn(l, t + 6 * 60000 + 3 * day), 0);
  eq(
    'linkStandIn: a single recent measurement: test',
    r.linkStandIn([{ t, bps: 2.5e6, src: 'pieces' }], t + 3600e3),
    0
  );
  eq('linkStandIn: nothing measured: test', r.linkStandIn([], t), 0);
  // a laptop measured fast at home for weeks, then twice slow on another network yesterday
  const home = [];
  for (let i = 0; i < 28; i++) home.push({ t: t - (20 - i * 0.5) * day, bps: 50e6, src: 'copy' });
  const away = home.concat([
    { t: t - day, bps: 3e6, src: 'test' },
    { t: t - day + 600000, bps: 3.2e6, src: 'test' }
  ]);
  eq("linkStandIn: the usual is another network's: the recent, lower", r.linkStandIn(away, t), 3.2e6);
  eq('fmtMbps', [r.fmtMbps(5e6), r.fmtMbps(2.4e6), r.fmtMbps(800e3)], ['5 Mbps', '2.4 Mbps', '800 kbps']);
  // the slow-night pop-up: 2026-11-20's two play stalls 17 s apart, within 3 minutes
  eq('slowDue: two stalls within 3 min', r.slowDue([t, t + 17000], t + 20000), true);
  eq(
    'slowDue: one, or two far apart',
    [r.slowDue([t], t), r.slowDue([t, t + 4 * 60000], t + 4 * 60000)],
    [false, false]
  );
  eq(
    'slowText: a stream, both known',
    r.slowText({ kind: 'stream', now: 2e6, need: 5e6 }),
    'Slow connection to the server right now (about 2 Mbps; this plays at 5 Mbps). A lower Quality on the room bar keeps it going: 2 Mbps fits now.'
  );
  eq(
    'slowText: no numbers from a measurement over the need; a copy points to its own Quality',
    [/Mbps/.test(r.slowText({ kind: 'stream', now: 50e6, need: 5e6 })), /copies/.test(r.slowText({ kind: 'copy' }))],
    [false, true]
  );
}
