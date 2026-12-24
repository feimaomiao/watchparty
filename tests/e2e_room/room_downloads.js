// End-to-end: a room created on the homepage downloads its movies (in parts, or whole), and each room
// keeps its own settings. REAL watchparty (:8799, its copy cache on) and the REAL throwaway Jellyfin
// 10.11 (throwaway_jellyfin.sh, :18096). Movie C is an mkv with AC3 first (a conversion, so it comes in
// pieces: 73 MB, 4 MiB parts here), movie A an mp4 that plays as it is (no pieces: it comes whole).
//   1. A creates a room on the homepage: C as Whole movie, A as it comes. Episodes ahead is Off in it,
//      and both still come down; C's pieces become a whole copy, A's original is one
//   2. nothing about Whole movie goes to the server; B, in the same room, has C in parts
//   3. C plays from A's disk with the server's copies cut off
//   4. a second room: its settings are the defaults, whatever the first one's are, and the other way; the
//      storage is one for the browser, and what it can use and has used is logged (telemetry storage)
//   4b. the whole copy the player has ready deleted by hand: it loads again by itself
//   5. partial: C in parts stays within a small storage; Whole movie in it says it doesn't fit; more
//      storage and all of it comes, the parts already here kept
//   6. Download now starts a movie with no quiet wait; a movie deleted here doesn't come back by itself
//   10. a stream whose first loads fail (Jellyfin restarting its encode) recovers with no Retry
//   9. resumed mid-way before the conversion got there (2026-11-25): it streams, the conversion goes on for the download
//   8. Whole movie at Smaller, a room's default quality: a re-encode, coming in as it converts
//   7. Whole movie while it plays: nothing behind the room is dropped, and leaving it makes it a whole copy
// Not in run-tests.sh: .github/workflows/e2e.yml runs it. By hand, with Docker:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh
//   node tests/e2e_room/room_downloads.js;   afterwards: bash tests/e2e_jellyfin/throwaway_jellyfin.sh down
// HEADED=1 shows the browsers; SHOTS=dir saves screenshots.
const { chromium } = require('../toolchain').playwright;
const { spawn } = require('child_process');
const { flaky } = require('../e2e_sim/flaky');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { PY, CHROME, portsFree } = require('../toolchain');
const JF = 'http://127.0.0.1:18096',
  WP = 'http://127.0.0.1:8799';
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test'; // the throwaway's own test accounts
const AUTH = 'MediaBrowser Client="wp-e2e", Device="approver", DeviceId="wp-e2e-approver", Version="1.0"';
const PART = 4 * 1048576;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's', ...a);
const fails = [];
const ck = (n, c, info) => {
  log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails.push(n);
};
async function until(fn, ms, step) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try {
      v = await fn();
    } catch (e) {
      v = null;
    }
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step || 250);
  }
}
async function jf(pathq, token, opt) {
  const r = await fetch(
    JF + pathq,
    Object.assign(
      {
        headers: { Authorization: AUTH + (token ? ', Token="' + token + '"' : ''), 'Content-Type': 'application/json' }
      },
      opt || {}
    )
  );
  if (!r.ok) throw new Error(pathq + ' ' + r.status);
  return r.status === 204 ? null : r.json();
}
const login = u =>
  jf('/Users/AuthenticateByName', null, { method: 'POST', body: JSON.stringify({ Username: u, Pw: PW }) }).then(
    r => r.AccessToken
  );
async function itemId(token, term) {
  const r = await jf('/Items?Recursive=true&IncludeItemTypes=Movie&searchTerm=' + encodeURIComponent(term), token);
  return r.Items[0] && r.Items[0].Id;
}
async function signIn(page, token, url) {
  await page.goto(url);
  const code = await until(
    () =>
      page.evaluate(() => {
        const c = document.getElementById('wp-code').textContent;
        return /^\d{6}$/.test(c) ? c : null;
      }),
    20000
  );
  if (!code) throw new Error('no Quick Connect code');
  await jf('/QuickConnect/Authorize?code=' + code, token, { method: 'POST' });
  await page.waitForFunction(() => document.getElementById('wp-signin').hidden, null, { timeout: 15000 });
}
// the test's own knobs (the browser's, not a room's): small parts, a short quiet wait
const knobs = (ctx, quiet) =>
  ctx.addInitScript(
    ([part, q]) => {
      localStorage.setItem('wp_lc_partsize', String(part));
      if (localStorage.getItem('wp_lc_room_quiet_ms') === null) localStorage.setItem('wp_lc_room_quiet_ms', String(q));
    },
    [PART, quiet || 2000]
  );
// a room made on the homepage (New room, the room editor in its dialog): movies [[title, whole]]
async function create(page, name, movies, wp) {
  await page.goto((wp || WP) + '/');
  await page.click('#wp-newroom', { timeout: 15000 });
  await page.waitForSelector('#wp-editor .wp-ed-find input', { timeout: 15000 });
  await page.fill('#wp-editor .wp-ed-name', name);
  for (const [title, whole] of movies) {
    await page.fill('#wp-editor .wp-ed-find input', title);
    await page.waitForSelector('#wp-editor .wp-ed-res button');
    await page.click('#wp-editor .wp-ed-res button');
    const row = page.locator('#wp-editor .wp-ed-movie').last();
    await row.waitFor();
    if (whole) await row.locator('select').selectOption('whole');
  }
  if (process.env.SHOTS)
    await page.screenshot({ path: path.join(process.env.SHOTS, 'create-' + name.replace(/\W/g, '') + '.png') });
  await page.click('#wp-editor .wp-primary');
  await page.waitForURL(/\/room\/[a-z0-9]+/);
  await joined(page);
  return (/\/room\/([a-z0-9]+)/.exec(page.url()) || [])[1];
}
// in the room, its copies part up; the movies here are ~1 Mbps: the original quality, so C is a remux
const joined = page =>
  page.waitForFunction(
    () => window.__wpLocalCopy && window.__wpLocalCopy.enabled() && window.__wpHost.streamOnly() !== undefined,
    null,
    { timeout: 20000 }
  );
const set = (page, k, v) => page.evaluate(([a, b]) => window.__wpHost.setPref(a, b), [k, v]);
// Settings at Shows, over the page (Play in it closes it)
const openPanel = page => page.evaluate(() => window.__wpHost.openSettings('shows'));
const line = (page, i) =>
  page.evaluate(n => {
    const x = document.querySelectorAll('#wp-showlist .wp-show')[n];
    return x ? x.querySelector('.wp-show-n').textContent : '';
  }, i);
const player = p => p.evaluate(() => window.__wpRoom._debug.player());
const seekTo = (p, s) =>
  p.evaluate(t => {
    const e = document.getElementById('wp-seek');
    e.value = String(Math.round((1000 * t) / 600));
    e.dispatchEvent(new Event('change'));
  }, s);
const status = (page, id) =>
  page.evaluate(m => ({ copy: window.__wpLocalCopy.status(m), roll: window.__wpLocalCopy.rollStatus(m) }), id);
// what's in this browser's private storage: {folder: [files]}
const disk = p =>
  p.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('watchparty-copies'),
      out = {};
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory') continue;
      out[name] = [];
      for await (const [f] of h.entries()) out[name].push(f);
    }
    return out;
  });
// this browser's download settings: Settings at its Downloads (room-home.js; local-copy-dialog.js draws
// them), opened, read or changed, and closed again (the sheet would lie over the room)
// (or left up at Shows, if it was)
const withDownloads = async (p, fn, arg) => {
  const shows = await p.evaluate(() => !!document.querySelector('.wp-settings-open #wp-set-shows.wp-set-on'));
  await p.evaluate(() => window.__wpHost.openSettings('downloads'));
  await p.waitForSelector('#wp-dlsettings [name="wp-lc-ahead"]', { timeout: 15000 });
  const r = await p.evaluate(fn, arg);
  if (shows) await openPanel(p);
  else await p.evaluate(() => document.getElementById('wp-settings-close').click());
  return r;
};
const controls = p =>
  withDownloads(p, () => {
    const q = n => document.querySelector('#wp-dlsettings [name="' + n + '"]');
    return {
      ahead: q('wp-lc-ahead').value,
      share: q('wp-lc-stream-share').checked,
      budget: q('wp-lc-budget').value,
      quality: document.getElementById('wp-quality').value
    };
  });
// {name: value} for Settings' controls (a tick: true/false), each found again (a change draws them again)
const setDownloads = (p, vals) =>
  withDownloads(
    p,
    v => {
      for (const n of Object.keys(v)) {
        const e = document.querySelector('#wp-dlsettings [name="' + n + '"]');
        if (e.type === 'checkbox') e.checked = v[n];
        else e.value = v[n];
        e.dispatchEvent(new Event('change', { bubbles: true }));
      }
    },
    vals
  );
const shot = async (p, n) => {
  if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, n + '.png') });
};

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-dl-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ jellyfinPublicUrl: JF, jellyfinServerUrl: JF, ffmpeg: '', emotePollMin: 1440 })
  );
  await portsFree(8799);
  const srv = spawn(
    PY,
    [path.join(ROOT, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', '8799'],
    {
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  const srvLog = [],
    stop = [];
  const telRows = () => {
    try {
      return fs
        .readFileSync(path.join(dir, 'telemetry.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l));
    } catch (e) {
      return [];
    }
  };
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: !process.env.HEADED,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio']
  });
  try {
    await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000);
    const ta = await login('wp-alice'),
      tb = await login('wp-bob');
    const movieC = await itemId(ta, 'WP Test C'),
      movieA = await itemId(ta, 'WP Test A');
    ck('fixtures', !!movieC && !!movieA, { movieC, movieA });
    const me = await jf('/Users/Me', ta);
    for (const m of [movieC, movieA])
      await jf('/UserItems/' + m + '/UserData?userId=' + me.Id, ta, {
        method: 'POST',
        body: JSON.stringify({ PlaybackPositionTicks: 0, Played: false })
      });
    const page = async (n, quiet) => {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      await knobs(ctx, quiet);
      const p = await ctx.newPage();
      p.on('pageerror', e => {
        log('pageerror ' + n, String(e).slice(0, 300));
        fails.push('pageerror ' + n);
      });
      p.on('console', m => {
        if (m.type() === 'error' && !/Failed to load resource/.test(m.text()))
          log('console ' + n, m.text().slice(0, 300));
      });
      return p;
    };
    const A = await page('A', 6000); // (time to set the room's quality before it starts)

    // 1. create a room: C whole, A as it comes
    let posted = null;
    A.on('request', q => {
      if (q.method() === 'POST' && /\/rooms$/.test(q.url())) posted = q.postData();
    });
    await signIn(A, ta, WP + '/');
    const room1 = await create(A, 'Movie night', [
      ['WP Test C', true],
      ['WP Test A', false]
    ]);
    await set(A, 'wp_lc_quality', 'full');
    await set(A, 'wp_lc_ahead', '0');
    await openPanel(A);
    const shows = await until(
      () =>
        A.evaluate(() => {
          const s = window.__wpRoom._debug.shows();
          return s && s.length === 2 ? s : null;
        }),
      10000
    );
    ck('1 the room lists both movies', !!shows, shows);
    ck(
      '1 Whole movie was kept for C, not for A',
      JSON.stringify(await A.evaluate(ids => ids.map(i => window.__wpLocalCopy.whole(i)), [movieC, movieA])) ===
        '[true,false]'
    );
    const c1 = await until(
      async () => {
        const s = await status(A, movieC);
        return s.copy.state === 'done' ? s : null;
      },
      90000,
      1000
    );
    ck(
      '1 C: the whole movie came down and is a whole copy (Episodes ahead Off)',
      !!c1,
      c1 || [await status(A, movieC), await line(A, 0)]
    );
    const a1 = await until(
      async () => {
        const s = await status(A, movieA);
        return s.copy.state === 'done' ? s : null;
      },
      90000,
      1000
    );
    ck('1 A (plays as it is): its original came down, whole', !!a1, a1 || [await status(A, movieA), await line(A, 1)]);
    const d1 = await disk(A);
    log('  disk', JSON.stringify(Object.keys(d1).map(k => [k, d1[k].length])));
    const dc = Object.keys(d1).filter(k => /in pieces/.test(k));
    ck(
      '1 C is here once: one folder, its parts and nothing else',
      dc.length === 1 && d1[dc[0]].length === 18 && d1[dc[0]].every(f => /^p\d+$/.test(f)),
      dc.map(k => d1[k])
    );
    ck(
      '1 the panel says so',
      /whole movie is downloaded/.test(await line(A, 0)) && /whole movie is downloaded/.test(await line(A, 1)),
      [await line(A, 0), await line(A, 1)]
    );
    await shot(A, 'panel-whole');

    // 2. whole is this browser's, not the room's
    ck('2 nothing of it was sent to the server', posted && !/whole/i.test(posted), posted);
    const B = await page('B', 600000);
    await signIn(B, tb, WP + '/room/' + room1);
    await joined(B);
    ck(
      '2 B, in the same room, has C in parts',
      (await B.evaluate(i => window.__wpLocalCopy.whole(i), movieC)) === false
    );
    const b2 = await controls(B);
    ck("2 B's settings are B's: the defaults", b2.ahead === '2' && b2.budget === '10' && b2.share === true, b2);
    await B.close();

    // 3. it plays from the disk, the server's copies cut off
    await A.route(/\/copies\//, r => r.abort());
    await A.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
    const p3 = await until(
      async () => {
        const x = await player(A);
        return x && x.item === movieC && x.rs >= 3 ? x : null;
      },
      30000,
      500
    );
    ck(
      "3 C plays from this browser's whole copy, with no server",
      p3 && p3.kind === 'file' && p3.method === 'DirectPlay' && !p3.roll,
      p3 || (await player(A))
    );
    ck(
      '3 the title says your copy',
      /· your copy$/.test(await A.evaluate(() => document.getElementById('wp-title').textContent))
    );
    await seekTo(A, 400);
    const p3b = await until(
      async () => {
        const x = await player(A);
        return x && x.t >= 399 && x.rs >= 3 ? x : null;
      },
      15000,
      300
    );
    ck('3 a seek in it plays', !!p3b, p3b || (await player(A)));
    await A.unroute(/\/copies\//);

    // 4. a second room has its own settings
    await setDownloads(A, { 'wp-lc-ahead': '5', 'wp-lc-budget': '40', 'wp-lc-stream-share': false });
    await A.evaluate(() => {
      const e = document.getElementById('wp-quality');
      e.value = '4000000';
      e.dispatchEvent(new Event('change'));
    });
    const set1 = await controls(A);
    await A.reload();
    await joined(A);
    ck(
      "4 a reload keeps the room's settings",
      JSON.stringify(await controls(A)) === JSON.stringify(set1) &&
        set1.ahead === '5' &&
        set1.budget === '40' &&
        set1.share === false,
      [set1, await controls(A)]
    );
    const room2 = await create(A, 'Another night', [['WP Test C', false]]);
    const s4 = await controls(A);
    ck(
      '4 another room starts with the defaults',
      room2 !== room1 && s4.ahead === '2' && s4.share === true && s4.quality === '0',
      s4
    );
    ck('4 ... and C in parts there', (await A.evaluate(i => window.__wpLocalCopy.whole(i), movieC)) === false);
    const used4 = await until(
      () =>
        A.evaluate(() => {
          const n = window.__wpLocalCopy.usedBytes();
          return n > 100e6 ? n : null;
        }),
      10000
    ); // (once the index is read)
    ck(
      "4 the storage is the browser's: the same limit, and the first room's copies in it",
      s4.budget === '40' && !!used4,
      [s4.budget, used4]
    );
    await openPanel(A);
    await setDownloads(A, { 'wp-lc-budget': '20', 'wp-lc-ahead': '3' });
    await A.goto(WP + '/room/' + room1);
    await joined(A);
    ck(
      '4 the first room is as it was, but for the storage',
      JSON.stringify(await controls(A)) === JSON.stringify(Object.assign({}, set1, { budget: '20' })),
      await controls(A)
    );
    const used1 = await until(
      () =>
        A.evaluate(() => {
          const n = window.__wpLocalCopy.usedBytes();
          return n > 0 ? n : null;
        }),
      10000
    ); // (once the index is read)
    ck('4 ... its copies counted in the storage', used1 > 100e6, used1);
    const stor = await until(() => {
      const l = srvLog
        .join('')
        .split('\n')
        .filter(x => /telemetry storage user=wp-alice /.test(x));
      return l.length ? l : null;
    }, 15000);
    // 4b. 2026-11-25: the whole copy the player has ready, deleted by hand: it loads again (pieces or a stream), no failure
    const p4b = await until(
      async () => {
        const x = await player(A);
        return x && x.item === movieC && x.kind === 'file' && x.rs >= 3 ? x : null;
      },
      30000,
      500
    );
    ck("4b the room's player has the whole copy ready", !!p4b, p4b || (await player(A)));
    await A.evaluate(m => window.__wpLocalCopyApp.removeMany([m]), movieC);
    const g4b = await until(
      async () => {
        const x = await player(A);
        return x && x.item === movieC && x.kind !== 'file' && x.rs >= 3 ? x : null;
      },
      45000,
      500
    );
    ck(
      '4b deleted under it: the player loads again by itself, from pieces or a stream',
      !!g4b && !(await A.evaluate(() => window.__wpRoom._debug.sent().failed)),
      g4b || (await player(A))
    );
    ck(
      '4b ... as a fallback, from its pieces',
      telRows().some(r => r.type === 'play' && r.srcKind === 'pieces' && r.trigger === 'fallback' && r.action === 'ok'),
      telRows()
        .filter(r => r.type === 'play')
        .slice(-3)
        .map(r => [r.srcKind, r.reason, r.action])
    );
    ck(
      '4 the server logged what the browser can use and has used',
      stor &&
        stor.some(l => /can=\d+MB used=\d+MB free=\d+MB copies=1\d\dMB limit=\d+MB left=\d+MB.* reason=start/.test(l)),
      stor && stor.slice(-2)
    );
    await A.close();

    // 5. in parts, in a small storage; then whole
    const C = await page('C', 5000);
    await signIn(C, ta, WP + '/');
    await create(C, 'Small disk', [['WP Test C', false]]);
    await set(C, 'wp_lc_quality', 'full');
    await set(C, 'wp_lc_budget_gb', '0.03'); // 32 MB
    await openPanel(C);
    const p5 = await until(
      async () => {
        const s = await status(C, movieC);
        return s.roll && !s.roll.open && s.roll.held > 4 * PART ? s : null;
      },
      60000,
      1000
    );
    ck(
      '5 in parts: a window, within the storage',
      p5 && p5.roll.held <= 0.03 * 1073741824 + PART && p5.copy.state === 'none',
      p5 || (await status(C, movieC))
    );
    await shot(C, 'panel-parts');
    await C.locator('#wp-showlist .wp-whole').selectOption('whole');
    const no5 = await until(
      async () => {
        const l = await line(C, 0);
        return /needs .* more than Storage/.test(l) ? l : null;
      },
      40000,
      1000
    );
    ck(
      "5 Whole movie that doesn't fit: the panel says what it needs",
      !!no5,
      no5 || [await line(C, 0), await status(C, movieC)]
    );
    const w5 = await status(C, movieC);
    ck(
      '5 ... and it stays in parts',
      w5.roll && w5.roll.held <= 0.03 * 1073741824 + PART && w5.copy.state === 'none',
      w5
    );
    let fetched = [];
    C.on('request', q => {
      const m = /\/copies\/file\?.*&from=(\d+)&to=/.exec(q.url());
      if (m) fetched.push(+m[1]);
    });
    await setDownloads(C, { 'wp-lc-budget': '10' });
    const f5 = await until(
      async () => {
        const s = await status(C, movieC);
        return s.copy.state === 'done' ? s : null;
      },
      60000,
      1000
    );
    ck('5 more storage: all of it, a whole copy', !!f5, f5 || [await line(C, 0), await status(C, movieC)]);
    ck(
      "5 the parts already here weren't fetched again",
      f5 && fetched.length > 5 && Math.min.apply(null, fetched) >= 7 * PART,
      fetched.slice(0, 5)
    );

    // 6. deleted here: not by itself again; Download now brings it
    await C.evaluate(m => window.__wpLocalCopyApp.removeMany([m]), movieC);
    await sleep(12000);
    const g6 = await status(C, movieC);
    ck("6 deleted here: it doesn't come back by itself", g6.copy.state === 'none' && !g6.roll, g6);
    await C.evaluate(() => localStorage.setItem('wp_lc_room_quiet_ms', '600000'));
    const n6 = await C.evaluate(() => ({
      dis: document.getElementById('wp-dlnow').disabled,
      now: window.__wpLocalCopy.nowState()
    }));
    ck('6 Download now can', !n6.dis && n6.now.can, n6);
    await C.click('#wp-dlnow');
    const f6 = await until(
      async () => {
        const s = await status(C, movieC);
        return s.copy.state === 'done' ? s : null;
      },
      60000,
      1000
    );
    ck('6 ... and it all comes, with no quiet wait', !!f6, f6 || [await line(C, 0), await status(C, movieC)]);
    await C.close();

    // 7. whole, while it plays: parts behind stay; leaving it, it's a whole copy
    const D = await page('D', 600000);
    await signIn(D, tb, WP + '/');
    await create(D, 'Right now', [['WP Test C', true]]);
    await set(D, 'wp_lc_quality', 'full');
    await openPanel(D);
    await D.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
    const p7 = await until(
      async () => {
        const x = await player(D);
        return x && x.roll && x.rs >= 3 ? x : null;
      },
      45000,
      500
    );
    ck('7 it plays at once, in pieces', !!p7, p7 || (await player(D)));
    await seekTo(D, 420);
    const all7 = await until(
      async () => {
        const x = await player(D);
        return x && x.roll && x.roll.done && x.roll.win && !x.roll.win.want.length && !x.roll.fetching ? x : null;
      },
      60000,
      500
    );
    ck("7 all of it came, what's behind the room too", all7 && all7.roll.held > 73e6, all7 || (await player(D)));
    await openPanel(D);
    ck(
      '7 ... the panel says so',
      /Whole movie · .* all of it/.test(
        await until(async () => {
          const l = await line(D, 0);
          return /all of it/.test(l) ? l : '';
        }, 8000)
      ),
      await line(D, 0)
    );
    const d7 = await player(D);
    ck('7 ... and it plays on', d7 && d7.t > 419, d7);
    await D.reload();
    await joined(D);
    const f7 = await until(
      async () => {
        const x = await player(D);
        return x && x.kind === 'file' && x.rs >= 3 ? x : null;
      },
      15000,
      500
    );
    ck(
      '7 reloaded with the room on it: a whole copy now, where the room was',
      f7 && f7.method === 'DirectPlay' && !f7.roll && f7.t > 419,
      f7 || (await player(D))
    );
    const g7 = await status(D, movieC);
    ck('7 ... saved as one, nothing left in pieces', g7.copy.state === 'done' && !g7.roll, g7);
    await D.close(); // (its player goes on telling Jellyfin that wp-bob is at 7:00, and step 9 has him at 8:20)
    // and the other way out: let go of by the room moving on, with no reload
    const E = await page('E', 600000);
    await signIn(E, ta, WP + '/');
    await create(E, 'Moves on', [['WP Test C', true]]);
    await set(E, 'wp_lc_quality', 'full');
    await openPanel(E);
    await E.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
    const e7 = await until(
      async () => {
        const x = await player(E);
        return x &&
          x.roll &&
          x.roll.done &&
          x.roll.win &&
          !x.roll.win.want.length &&
          !x.roll.fetching &&
          x.roll.held > 73e6
          ? x
          : null;
      },
      60000,
      500
    );
    ck('7 E: all of it came while it was on', !!e7, e7 || (await player(E)));
    await E.fill('#wp-search', 'WP Test A');
    await E.waitForSelector('#wp-results .wp-res button');
    await E.click('#wp-results .wp-res button');
    const h7 = await until(
      async () => {
        const s = await status(E, movieC);
        return s.copy.state === 'done' ? s : null;
      },
      20000,
      500
    );
    ck('7 the room on another movie: C is a whole copy', !!h7, h7 || (await status(E, movieC)));

    // 8. Smaller (a room's default quality, a re-encode: ~7x real time in production), whole, the storage
    // only just over its estimate: it comes while it converts, nothing dropped on the way
    const F = await page('F', 4000);
    await F.addInitScript(() => localStorage.setItem('wp_lc_cap', '600000'));
    await signIn(F, ta, WP + '/');
    await create(F, 'Smaller', [['WP Test C', true]]);
    const est = await F.evaluate(
      m => window.__wpLocalCopyApp.getPlan(m).then(p => ({ how: p.how, cap: p.cap, estimate: p.estimate })),
      movieC
    );
    ck('8 it is a re-encode, with an estimate', est.how === 'convert' && est.cap && est.estimate > 0, est);
    await set(F, 'wp_lc_budget_gb', String((est.estimate * 1.02) / 1073741824));
    await openPanel(F);
    let most = 0,
      dropped = 0,
      conv = 0;
    const f8 = await until(
      async () => {
        const s = await status(F, movieC);
        if (s.roll) {
          if (s.roll.held < most) dropped++;
          most = Math.max(most, s.roll.held);
          if (s.roll.open && !s.roll.size) conv++;
        }
        return s.copy.state === 'done' ? s : null;
      },
      240000,
      500
    );
    log('  Smaller:', JSON.stringify({ estimate: est.estimate, most, dropped, whileConverting: conv }));
    ck('8 parts came and none were dropped', most > 0 && dropped === 0, { most, dropped });
    const l8 = await line(F, 0),
      w8 = await status(F, movieC);
    ck(
      '8 whole, or (the conversion outgrew the storage) the panel says what it needs',
      !!f8 || /needs .* more than Storage/.test(l8),
      [l8, w8]
    );
    if (!f8) {
      // the storage raised: the rest comes
      await setDownloads(F, { 'wp-lc-budget': '10' });
      ck(
        '8 more storage: the rest comes',
        !!(await until(async () => (await status(F, movieC)).copy.state === 'done', 90000, 1000)),
        await status(F, movieC)
      );
    }
    await F.route(/\/copies\//, r => r.abort());
    await F.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
    const p8 = await until(
      async () => {
        const x = await player(F);
        return x && x.kind === 'file' && x.rs >= 3 ? x : null;
      },
      30000,
      500
    );
    ck(
      "8 plays from the disk, the server's copies cut off",
      p8 && p8.method === 'DirectPlay' && !p8.roll,
      p8 || (await player(F))
    );

    // 9. 2026-11-25 in production: the room resumes a movie mid-way, Smaller (a re-encode), Whole movie.
    // The player can't play it in pieces yet (not converted that far) and streams; the conversion must go
    // on for the download -- it was stopped, booked again with the same Jellyfin session, came back short,
    // and the server refused the movie (logging "no room"), so the tab converted it from Jellyfin itself
    await jf('/UserItems/' + movieC + '/UserData?userId=' + (await jf('/Users/Me', tb)).Id, tb, {
      method: 'POST',
      body: JSON.stringify({ PlaybackPositionTicks: 500 * 1e7, Played: false })
    });
    // (the throwaway converts this 10-minute movie in seconds: a second server, its link to Jellyfin's
    // conversions slowed to 150 kB/s, so it's behind the room as a 4K movie's was)
    const slow = await flaky(JF, { rate: 150000, isDl: u => /^\/videos\/[0-9a-f-]+\/stream/i.test(u) });
    const WP2 = 'http://127.0.0.1:8797',
      log9 = [],
      dir9 = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-dl9-'));
    fs.writeFileSync(
      path.join(dir9, 'config.json'),
      JSON.stringify({ jellyfinPublicUrl: JF, jellyfinServerUrl: slow.url, ffmpeg: '', emotePollMin: 1440 })
    );
    await portsFree(8797);
    const srv9 = spawn(
      PY,
      [path.join(ROOT, 'watchparty_server.py'), '--config', path.join(dir9, 'config.json'), '--port', '8797'],
      {
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    srv9.stderr.on('data', d => log9.push(String(d)));
    stop.push(() => {
      srv9.kill();
      slow.close();
    });
    await until(() => fetch(WP2 + '/healthz').then(r => r.ok), 15000);
    const G = await page('G', 4000);
    await G.addInitScript(() => localStorage.setItem('wp_lc_cap', '150000'));
    await signIn(G, tb, WP2 + '/');
    const since9 = () => log9.join('').split('\n');
    const tel9 = () => {
      try {
        return fs
          .readFileSync(path.join(dir9, 'telemetry.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(l => JSON.parse(l));
      } catch (e) {
        return [];
      }
    };
    await create(G, 'Resumed', [['WP Test C', true]], WP2);
    await G.evaluate(m => window.__wpRoomApp.startItem(m, true), movieC);
    const p9 = await until(
      async () => {
        const x = await player(G);
        return x && x.item === movieC && x.rs >= 3 && x.t > 490 ? x : null;
      },
      60000,
      500
    );
    const rows9 = tel9().filter(r => r.type === 'play' && r.user === 'wp-bob' && /Test C/.test(r.item || ''));
    ck(
      '9 resumed at 8:20 before the conversion got there: it streams',
      p9 && !p9.roll && rows9.some(r => r.reason === 'not-converted'),
      [p9, rows9.map(r => r.reason)]
    );
    await G.click('#wp-pp'); // paused: the download goes on
    // (all here: a whole copy once the player lets go of it -- it holds the parts while the movie is on)
    const f9 = await until(
      async () => {
        const s = await status(G, movieC);
        return s.copy.state === 'done' || (s.roll && s.roll.all) ? s : null;
      },
      240000,
      1000
    );
    ck('9 the whole movie came down', !!f9, f9 || [await line(G, 0), await status(G, movieC)]);
    const l9 = since9();
    const fetched9 = l9.filter(x => /copy cache: fetching WP Test C from Jellyfin/.test(x));
    ck(
      "9 the server converted it once, and kept it (the player's fallback didn't stop it)",
      fetched9.length === 1 && l9.some(x => /copy cache: have WP Test C/.test(x)),
      l9.filter(x => /copy (cache|slot)/.test(x))
    );
    const swaps9 = l9.filter(x => /copy slot (replaced|taken over)/.test(x));
    ck('9 the download took the booking over once, and kept it', swaps9.length <= 2, swaps9);
    ck(
      '9 no short fetch, no refusal, no tab converting it itself',
      !l9.some(x => /failed after|not fetching .* again|no room|fetches it from Jellyfin itself/.test(x)),
      l9.filter(x => /copy cache/.test(x))
    );

    // 10. 2026-11-25: a stream whose loads fail for a while (Jellyfin restarting its encode): it comes
    // back by itself -- tries spaced out, then one fresh load -- with no Retry to press
    const H = await page('H', 600000);
    await signIn(H, ta, WP + '/');
    await create(H, 'Shaky stream', [['WP Test C', false]]);
    await H.evaluate(() => window.__wpHost.setStreamOnly(true)); // (nothing from copies: Jellyfin's stream)
    // (the playlist fails for 4 s from the first ask: past hls.js's own retry, so the player's fresh load
    // takes over; hls.js rides out failing segments by itself -- 20 over 45 s, tried here first)
    let bad10 = 0,
      from10 = 0;
    await H.route(/\/videos\/[0-9a-f-]+\/(master|main)\.m3u8/i, r => {
      from10 = from10 || Date.now();
      if (Date.now() - from10 < 4000) {
        bad10++;
        return r.fulfill({ status: 500, body: 'canceled' });
      }
      return r.continue();
    });
    await openPanel(H);
    await H.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
    const p10 = await until(
      async () => {
        const x = await player(H);
        return x && x.item === movieC && x.rs >= 3 ? x : null;
      },
      120000,
      500
    );
    // (the rows reach the server a moment after the page plays)
    const mine10 = () =>
      telRows().filter(
        r => r.type === 'play' && r.srcKind === 'transcode' && /Test C/.test(r.item || '') && r.user === 'wp-alice'
      );
    await until(() => mine10().some(r => r.action === 'ok'), 15000);
    const rows10 = mine10().map(r => [r.srcKind, r.action, r.trigger, r.detail]);
    ck(
      '10 the stream plays in the end, by itself, after ' + bad10 + ' failed loads',
      !!p10 && bad10 > 0 && !(await H.evaluate(() => window.__wpRoom._debug.sent().failed)),
      [p10, rows10]
    );
    log('  10 rows', JSON.stringify(rows10));
    ck(
      "10 ... the player's own fresh load did it, and its row says what stopped the first",
      rows10.some(r => r[2] === 'retry' && r[1] === 'ok') &&
        rows10.some(r => r[1] === 'failed' && /500/.test(r[3] || '')),
      rows10
    );
  } catch (e) {
    ck('no exception', false, String((e && e.stack) || e).slice(0, 800));
  } finally {
    await browser.close();
    srv.kill();
    stop.forEach(f => {
      try {
        f();
      } catch (e) {}
    });
    if (fails.length) console.log(srvLog.join('').split('\n').slice(-40).join('\n'));
    console.log(fails.length ? 'FAILED: ' + fails.join('; ') : 'ALL PASS');
    process.exit(fails.length ? 1 : 0);
  }
})();
