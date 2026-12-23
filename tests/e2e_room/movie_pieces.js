// End-to-end: movies in pieces.
// REAL watchparty (:8799, its copy cache on) and the REAL throwaway Jellyfin 10.11 (throwaway_jellyfin.sh,
// :18096). Movie C there is an mkv with AC3 first, so its party copy is Jellyfin's conversion -- the one
// kind that comes in pieces. Small parts (4 MiB) and a small budget (32 MB = 8 parts) make the 73 MB,
// 10-minute movie roll the way a 4 GB one does with 32 MiB parts and 10 GB.
//   1. A opens a room on movie C: it plays from pieces (hls.js, the roll's loaders), not a stream
//   2. while it plays, what's held stays within the budget, and parts the room is past are deleted
//   3. a seek far ahead plays at once (fetched from the server's cache), and the window moves there;
//      3b. a call begins during a burst: from then on it is paced while plenty is here
//   4. B joins: pieces too (the server's cache, no second conversion); Settings, Shows lists who holds what
//   5. the room's list takes the movie (+ Movie); a third browser, quiet, downloads its first window
//      ahead, and stops once full
//   6. a link that slows down (Chrome's network throttling), in a call: the pace follows it -- half
//      what the parts at full speed brought, not a fixed ceiling
//   7. Smaller (a re-encode, ~7x real time in production): a fourth browser's copy is still converting
//      when the room seeks past it -- that browser streams the rest, the movie doesn't end, and the
//      server goes on converting
// Manual, not in run-tests.sh. Run on the laptop's docker:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh
//   node tests/e2e_room/movie_pieces.js;   afterwards: bash tests/e2e_jellyfin/throwaway_jellyfin.sh down
// HEADED=1 shows the browsers.
const { chromium } = require('../toolchain').playwright;
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { PY, CHROME, portsFree } = require('../toolchain');
const JF = 'http://127.0.0.1:18096',
  WP = 'http://127.0.0.1:8799';
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test'; // the throwaway's own test accounts
const AUTH = 'MediaBrowser Client="wp-e2e", Device="approver", DeviceId="wp-e2e-approver", Version="1.0"';
const PART = 4 * 1048576,
  BUDGET_GB = 0.03, // 32 MB: 7 parts and a bit
  URGENT_S = 120; // ROLL_URGENT_S (local-copy-roll.js)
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
async function itemId(token, term, type) {
  const r = await jf(
    '/Items?Recursive=true&IncludeItemTypes=' + type + '&searchTerm=' + encodeURIComponent(term),
    token
  );
  return r.Items[0] && r.Items[0].Id;
}
async function signIn(page, token, url) {
  await page.goto(url);
  // downloads alongside a stream are on by default (2026-11-14): off unless a step turns them on
  await page.evaluate(() => {
    localStorage.setItem('wp_room_sets_at', '9e15');
    if (localStorage.getItem('wp_lc_stream_share') === null) localStorage.setItem('wp_lc_stream_share', 'off');
  });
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
const player = p => p.evaluate(() => window.__wpRoom._debug.player());
// the movie's part files in this browser's private storage (OPFS)
const partFiles = p =>
  p.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('watchparty-copies');
    const out = [];
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !/\(in pieces\)/.test(name)) continue;
      for await (const [f] of h.entries()) out.push(f);
    }
    return out
      .filter(f => /^p\d+$/.test(f))
      .map(f => +f.slice(1))
      .sort((a, b) => a - b);
  });
// The room moved to s seconds, and there. Without the wait a seek made right after is dropped: the server
// takes none made before it had the last one.
async function seekTo(p, s) {
  await p.evaluate(s => {
    const e = document.getElementById('wp-seek');
    e.value = String(Math.round((1000 * s) / 600));
    e.dispatchEvent(new Event('change'));
  }, s);
  const there = await until(async () => {
    const x = await player(p);
    return x && Math.abs(x.t - s) < 20 && x.rs >= 3;
  }, 30000);
  if (!there) throw new Error('the room is not at ' + s + ' s: ' + JSON.stringify(await player(p)));
}
// Every part that comes in from here on, in window.__parts: the player only tells the last one, and
// several can come in between two looks at it. The page hears of each as it is in (onChange).
const recordParts = p =>
  p.evaluate(() => {
    let last = window.__wpRoom._debug.player().roll.last;
    window.__parts = [];
    window.__wpLocalCopy.onChange(() => {
      const x = window.__wpRoom._debug.player(),
        l = x && x.roll && x.roll.last;
      if (!l || l === last) return;
      last = l;
      const rate = Math.round((l.bytes / Math.max(1, l.ms)) * 1000);
      window.__parts.push({ ...l, rate, call: !!window.__wpCall?.inCall?.() });
    });
  });
const partsIn = p => p.evaluate(() => window.__parts);
const setPrefs = ctx =>
  ctx.addInitScript(
    ([part, gb]) => {
      // (the rooms' settings are each room's own: seeded from these, as for a room from before that)
      localStorage.setItem('wp_room_sets_at', '9e15');
      localStorage.setItem('wp_lc_partsize', String(part));
      localStorage.setItem('wp_lc_budget_gb', String(gb));
      localStorage.setItem('wp_lc_quality', 'full'); // Jellyfin's remux: seconds, not minutes, on the throwaway
      localStorage.setItem('wp_lc_room_quiet_ms', '3000');
    },
    [PART, BUDGET_GB]
  );

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-pieces-'));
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
  const srvLog = [];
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
    const movieC = await itemId(ta, 'WP Test C', 'Movie'),
      movieA = await itemId(ta, 'WP Test A', 'Movie');
    ck('fixtures', !!movieC && !!movieA, { movieC, movieA });
    // a room opened on a movie starts where its opener left it: from the start, every run
    const me = await jf('/Users/Me', ta);
    await jf('/UserItems/' + movieC + '/UserData?userId=' + me.Id, ta, {
      method: 'POST',
      body: JSON.stringify({ PlaybackPositionTicks: 0, Played: false })
    });
    const ctx = [];
    for (let i = 0; i < 3; i++) {
      const c = await browser.newContext({ viewport: { width: 1200, height: 760 } });
      await setPrefs(c);
      ctx.push(c);
    }
    const [A, B, C] = await Promise.all(ctx.map(c => c.newPage()));
    // D: Smaller, capped so low that Jellyfin re-encodes (the throwaway's movies are ~1 Mbps)
    const ctxD = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    await setPrefs(ctxD);
    await ctxD.addInitScript(() => {
      localStorage.setItem('wp_lc_quality', 'small');
      localStorage.setItem('wp_lc_cap', '150000');
    });
    const D = await ctxD.newPage();
    for (const [n, p] of [
      ['A', A],
      ['B', B],
      ['C', C],
      ['D', D]
    ]) {
      p.on('pageerror', e => log('pageerror ' + n, String(e).slice(0, 300)));
      p.on('console', m => {
        if (m.type() === 'error' && !/Failed to load resource/.test(m.text()))
          log('console ' + n, m.text().slice(0, 300));
      });
    }

    // 1. the movie plays from pieces
    await signIn(A, ta, WP + '/room?item=' + movieC);
    const room = await until(() => A.evaluate(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 5000);
    const p1 = await until(
      async () => {
        const x = await player(A);
        return x && x.roll && x.rs >= 3 ? x : null;
      },
      45000,
      500
    );
    ck(
      '1 movie C plays from pieces (hls.js over the roll), DirectPlay',
      p1 && p1.kind === 'hls' && p1.method === 'DirectPlay',
      p1 || (await player(A))
    );
    ck(
      '1 the title says so',
      /in pieces/.test(await A.evaluate(() => document.getElementById('wp-title').textContent))
    );
    await A.click('#wp-pp');
    await until(async () => {
      const x = await player(A);
      return x && x.t > 2;
    }, 15000);

    // 2. the window rolls: within the budget; parts the room is past go
    const full = await until(
      async () => {
        const x = await player(A);
        return x && x.roll && x.roll.done && !x.roll.fetching && x.roll.held > 5 * PART ? x : null;
      },
      60000,
      500
    );
    ck(
      '2 a window came in (the server converted it all), within the budget',
      full && full.roll.held <= BUDGET_GB * 1073741824 + PART,
      full && full.roll
    );
    // (the room may start where wp-alice left it last run: the window starts at the room's part, never behind)
    const files2 = await partFiles(A),
      at2 = Math.floor(((await player(A)).t * 73.6e6) / 600 / PART);
    ck(
      "2 the parts are the ones from the room's on, unbroken",
      files2.length >= 5 && files2[0] <= at2 && files2.every((x, i) => !i || x === files2[i - 1] + 1),
      { files2, at2 }
    );
    // seek to 200 s: 120 s behind it is ~ byte 14.7 MB, part 3 -- parts 0-2 go
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = String(Math.round((1000 * 200) / 600));
      s.dispatchEvent(new Event('change'));
    });
    const moved = await until(
      async () => {
        const f = await partFiles(A);
        return f.length && f[0] >= 3 && f.indexOf(0) < 0 ? f : null;
      },
      30000,
      500
    );
    ck('2 the parts the room is past are deleted', !!moved, moved || (await partFiles(A)));
    const p2 = await until(async () => {
      const x = await player(A);
      return x && x.t > 201 && x.rs >= 3 ? x : null;
    }, 15000);
    ck('2 ... and it plays on from 200 s', !!p2, p2 || (await player(A)));
    // the room's telemetry on a real movie in pieces: what the call reads, and what lands in telemetry.jsonl
    const health = await until(
      () =>
        A.evaluate(() => {
          const h = window.__wpPlayHealth;
          return h && h.srcKind === 'pieces' && typeof h.hereS === 'number' && Date.now() - h.t < 15000
            ? { kind: h.srcKind, hereS: h.hereS }
            : null;
        }),
      15000
    );
    ck(
      '2 the page reports it as pieces, with the seconds on disk',
      !!health,
      health || (await A.evaluate(() => window.__wpPlayHealth || null))
    );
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
    const played = await until(
      () => telRows().find(r => r.type === 'play' && r.srcKind === 'pieces' && r.trigger === 'item'),
      15000
    );
    ck(
      '2 a play row says it came from pieces, with no reason',
      !!played && !played.reason && played.action === 'ok',
      played ||
        telRows()
          .filter(r => r.type === 'play')
          .slice(-3)
    );
    const traced = await until(
      () => telRows().find(r => r.type === 'startup' && r.srcKind === 'pieces' && r.trigger === 'room-item'),
      15000
    );
    ck(
      "2 a startup row for the room, under the room's device",
      !!traced && /^wproom-/.test(traced.deviceId || ''),
      traced ||
        telRows()
          .filter(r => r.type === 'startup')
          .slice(-3)
    );
    const sampled = await until(() => telRows().find(r => r.type === 'sample' && r.srcKind === 'pieces'), 45000);
    ck(
      '2 sample rows from the room, with hereS',
      !!sampled && typeof sampled.hereS === 'number',
      sampled ||
        telRows()
          .filter(r => r.type === 'sample')
          .slice(-2)
    );

    // 3. a seek far out of the window: plays at once (the server's cache), the window follows
    const t3 = Date.now();
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = String(Math.round((1000 * 520) / 600));
      s.dispatchEvent(new Event('change'));
    });
    const p3 = await until(
      async () => {
        const x = await player(A);
        return x && x.t > 520.5 && x.rs >= 3 ? x : null;
      },
      15000,
      200
    );
    ck('3 a seek out of the window plays within 5 s', p3 && Date.now() - t3 < 5000, { ms: Date.now() - t3, p: p3 });
    const w3 = await until(
      async () => {
        const f = await partFiles(A);
        return f.length && f[0] >= 12 ? f : null;
      },
      30000,
      500
    );
    ck('3 the window moved there', !!w3, w3 || (await partFiles(A)));
    const p3b = await player(A);
    ck('3 still within the budget', p3b.roll.held <= BUDGET_GB * 1073741824 + PART, p3b.roll);
    // back near the start, its window all in
    await seekTo(A, 30);
    const back = await until(async () => {
      const r = (await player(A)).roll;
      return r.win.at < 3 && !r.win.want.length && !r.fetching ? r : null;
    }, 30000);
    ck('3 back near the start, the window is there again', !!back, back || (await player(A)));

    // 3b. a call begins while parts come in (as the first one is here): from then on, those that start with
    // plenty here are paced (the call's pace: 2 MB/s at most), those that start nearly out aren't.
    // (The call stubbed: callOn() asks window.__wpCall.inCall().)
    // (a bigger budget for this step: 64 MB, ~6 min ahead, so a window gets well past ROLL_URGENT_S)
    await recordParts(A);
    await A.evaluate(() => {
      window.__wpHost.setPref('wp_lc_budget_gb', '0.06');
      window.__wpCall = Object.assign(window.__wpCall || {}, { inCall: () => window.__parts.length > 0 });
    });
    await seekTo(A, 300);
    await until(
      async () => {
        const r = (await player(A)).roll;
        return !r.fetching && !r.win.want.length && r.aheadS > 250;
      },
      60000,
      200
    );
    const seen = await partsIn(A),
      inCall = seen.filter(x => x.call),
      plenty = inCall.filter(x => x.ahead0 >= URGENT_S),
      nearlyOut = inCall.filter(x => x.ahead0 < URGENT_S);
    ck(
      '3b in a call, with plenty here: paced (<= ~2 MB/s)',
      plenty.length > 0 && plenty.every(x => x.paced && x.rate < 2.4e6),
      seen
    );
    ck(
      '3b ... and at full speed while nearly out',
      nearlyOut.length > 0 && nearlyOut.every(x => !x.paced) && Math.max(...nearlyOut.map(x => x.rate)) > 4e6,
      seen
    );
    await A.evaluate(gb => {
      window.__wpCall.inCall = () => false;
      window.__wpHost.setPref('wp_lc_budget_gb', String(gb));
    }, BUDGET_GB);

    // 4. B joins: pieces from the server's cache; Settings, Shows says who holds what
    await signIn(B, tb, WP + '/room/' + room);
    const p4 = await until(
      async () => {
        const x = await player(B);
        return x && x.roll && x.rs >= 3 && !(x.t < 30) ? x : null;
      },
      45000,
      500
    );
    ck('4 B plays from pieces too', !!p4, p4 || (await player(B)));
    const conv = srvLog
      .join('')
      .split('\n')
      .filter(l => /copy cache: fetching/.test(l));
    ck("4 Jellyfin converted it once (B got the server's cache)", conv.length === 1, conv);
    await A.click('#wp-showsbtn');
    const holders = await until(
      async () => {
        const t = await A.evaluate(() => document.getElementById('wp-holders').textContent);
        return /wp-alice: .*downloaded ahead/.test(t) && /wp-bob: .*downloaded ahead/.test(t) ? t : null;
      },
      25000,
      500
    );
    ck(
      '4 Settings, Shows lists who holds how much',
      !!holders,
      holders || (await A.evaluate(() => document.getElementById('wp-holders').textContent))
    );

    await A.click('#wp-settings-close');

    // 5. the movie on the room's list: a third browser downloads its first window while quiet
    await A.fill('#wp-search', 'WP Test C');
    await A.waitForSelector('#wp-results .wp-add', { timeout: 8000 });
    const added = await A.evaluate(() => {
      const b = [...document.querySelectorAll('#wp-results .wp-add')].find(x => x.textContent === '+ Movie');
      if (b) b.click();
      return !!b;
    });
    ck('5 + Movie in the search', added);
    const listed = await until(() => A.evaluate(() => (window.__wpRoom._debug.shows() || []).some(x => x.movie)), 5000);
    ck('5 the room lists it', !!listed);
    await A.click('#wp-settings-close'); // (+ Movie leads to Settings, Shows)
    await A.click('#wp-pp'); // paused: the third page is quiet
    await signIn(C, ta, WP + '/room/' + room + '?nothing=1');
    await C.evaluate(() => {
      const v = document.querySelector('#wp-video video');
      if (v) v.pause();
    });
    const pre = await until(
      async () => {
        const f = await partFiles(C);
        return f.length >= 3 ? f : null;
      },
      60000,
      1000
    );
    ck('5 the third browser downloads parts of the listed movie ahead', !!pre, pre || (await partFiles(C)));
    await C.click('#wp-showsbtn');
    const rows = await until(
      async () => {
        const t = await C.evaluate(() => document.getElementById('wp-showlist').textContent);
        return /In parts · \d+ MB of it here/.test(t) ? t : null;
      },
      10000,
      500
    );
    ck(
      '5 its Settings, Shows has the movie and how much of it is here',
      !!rows,
      rows || (await C.evaluate(() => document.getElementById('wp-showlist').textContent))
    );
    const stopped = await until(
      async () => {
        const a = await partFiles(C);
        await sleep(4000);
        const b = await partFiles(C);
        return a.length && JSON.stringify(a) === JSON.stringify(b) ? b : null;
      },
      40000,
      500
    );
    ck('5 ... and it stops once its window is full', !!stopped, stopped);
    const used = await C.evaluate(() => window.__wpLocalCopy.usedBytes());
    ck('5 within the budget', used <= BUDGET_GB * 1073741824 + PART, used);
    await C.close();

    // 6. the link slows to ~600 kB/s, in a call (stubbed), a big budget: the parts the movie needs at
    // once come at the link's speed, and once plenty is here the pace is half of it
    // (the parts at 100 s, 2 to 4, must come over the slow link: nothing else measures it)
    const gone = await until(async () => {
      const f = await partFiles(A);
      return f.length && !f.some(i => i >= 2 && i <= 4) ? f : null;
    }, 30000);
    ck("6 the parts it will need aren't here before the link slows", !!gone, gone || (await partFiles(A)));
    const cdp = await A.context().newCDPSession(A);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 20,
      downloadThroughput: 600000,
      uploadThroughput: 600000
    });
    await A.evaluate(() => {
      window.__parts = [];
      window.__wpHost.setPref('wp_lc_budget_gb', '0.06');
      window.__wpCall.inCall = () => true;
    });
    await seekTo(A, 100);
    await until(async () => (await partsIn(A)).filter(x => x.paced).length >= 2, 150000, 500);
    const seen6 = await partsIn(A),
      slow = seen6.filter(x => !x.paced && x.rate < 9e5),
      paced6 = seen6.filter(x => x.paced);
    ck('6 the link measured slow from the parts at full speed', slow.length > 0, seen6);
    ck(
      '6 ... and the pace followed: about half of it (its pace, give or take 10%), far under the 2 MB/s ceiling',
      paced6.length >= 2 && paced6.every(x => x.lim < 4e5 && x.rate < x.lim * 1.1),
      seen6
    );
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1
    });
    await A.evaluate(gb => {
      window.__wpCall.inCall = () => false;
      window.__wpHost.setPref('wp_lc_budget_gb', String(gb));
    }, BUDGET_GB);

    // 7. D (Smaller: a re-encode) joins the playing room; then the room seeks past what its conversion has
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = String(Math.round((1000 * 40) / 600));
      s.dispatchEvent(new Event('change'));
    });
    if (await A.evaluate(() => document.querySelector('#wp-video video').paused)) await A.click('#wp-pp');
    await signIn(D, ta, WP + '/room/' + room);
    const d7 = await until(
      async () => {
        const x = await player(D);
        return x && x.rs >= 3 && x.t > 40 ? x : null;
      },
      60000,
      500
    );
    ck('7 D plays (in pieces while its re-encode is ahead, or streamed)', !!d7, d7 || (await player(D)));
    const conv7 = d7 && d7.roll && !d7.roll.done;
    log(
      '7 D is ' +
        (d7 && d7.roll ? 'in pieces, its conversion ' + (conv7 ? 'at ' + d7.roll.frontS + ' s' : 'done') : 'streaming')
    );
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = String(Math.round((1000 * 570) / 600));
      s.dispatchEvent(new Event('change'));
    });
    const d7b = await until(
      async () => {
        const x = await player(D);
        return x && x.t > 570.5 && x.rs >= 3 ? x : null;
      },
      30000,
      500
    );
    ck('7 after a seek past what it has converted, D plays on at 570 s', !!d7b, d7b || (await player(D)));
    if (conv7) ck('7 ... streamed, not in pieces', d7b && !d7b.roll && d7b.method !== 'DirectPlay', d7b);
    const tl7 = await A.evaluate(() => window.__wpRoom._debug.tl());
    ck(
      "7 the movie didn't end for the room",
      tl7 && tl7.phase === 'playing' && tl7.why !== 'ended',
      tl7 && { phase: tl7.phase, why: tl7.why, pos: tl7.pos }
    );
    if (conv7) {
      const ends = srvLog
        .join('')
        .split('\n')
        .filter(l => /copy cache: (have|fetching .* failed)/.test(l));
      const done7 = await until(
        () =>
          srvLog
            .join('')
            .split('\n')
            .some(l => /copy cache: have WP Test C/.test(l) && l > ends[0]),
        120000,
        1000
      );
      ck(
        '7 the server went on converting it after D streamed (its booking held)',
        !!done7,
        srvLog
          .join('')
          .split('\n')
          .filter(l => /copy (cache|slot)/.test(l))
          .slice(-6)
      );
    }
  } catch (e) {
    ck('no exception', false, String((e && e.stack) || e).slice(0, 800));
  } finally {
    await browser.close();
    srv.kill();
    if (fails.length) console.log(srvLog.join('').split('\n').slice(-40).join('\n'));
    console.log(fails.length ? 'FAILED: ' + fails.join('; ') : 'ALL PASS');
    process.exit(fails.length ? 1 : 0);
  }
})();
