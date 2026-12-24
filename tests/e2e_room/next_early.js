// End-to-end: the next episode made ready while the one before it ends (room-player.js aheadTick, 2026-12-16).
// REAL watchparty (:8796, its own origin) and the REAL throwaway Jellyfin (:18096), two headless Chromes
// (wp-alice, wp-bob), each request 80 ms away at 60 Mbps. The same change of episode with it off, then on:
//   1. a file played directly: ready before the change on both pages, and the change is quicker
//   2. the room's own countdown moves it on: the same
//   3. B has the next one downloaded: ready from its copy
//   4. an episode Jellyfin converts: its questions are asked early, no conversion starts before the change
//   5. a jump back, then Next: nothing stale plays
//   All along: until the change Jellyfin sees the episode that's on, and nothing else, and no page errors.
// Prints how long each change took (the room's frame -> the new picture moving) and each load's own time.
// Not in run-tests.sh: .github/workflows/e2e.yml runs it (~4 min). By hand, with the throwaway Jellyfin (see room.js's header):
//   node tests/e2e_room/next_early.js        HEADED=1 shows the browsers
const { chromium } = require('../toolchain').playwright;
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { PY, CHROME, portsFree } = require('../toolchain');
const JF = 'http://127.0.0.1:18096',
  WP = 'http://127.0.0.1:8796';
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test';
const AUTH = 'MediaBrowser Client="wp-e2e", Device="approver", DeviceId="wp-e2e-approver", Version="1.0"';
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
    await sleep(step || 100);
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
  return r.status === 204 || r.headers.get('content-length') === '0' ? null : r.json().catch(() => null);
}
const login = u =>
  jf('/Users/AuthenticateByName', null, { method: 'POST', body: JSON.stringify({ Username: u, Pw: PW }) }).then(
    r => r.AccessToken
  );
async function signIn(page, token, url) {
  await page.goto(url);
  await page.evaluate(() => {
    localStorage.setItem('wp_room_sets_at', '9e15');
    localStorage.setItem('wp_lc_stream_share', 'off');
    localStorage.setItem('wp_lc_room_quiet_ms', '1000');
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
const R = (p, fn, a) => p.evaluate(fn, a);
const tl = p => R(p, () => window.__wpRoomApp.TL && { ...window.__wpRoomApp.TL });
const playing = p =>
  R(p, () => {
    const v = document.querySelector('#wp-video video');
    return !!v && !v.paused && v.readyState >= 3 && window.__wpRoomApp.TL.phase === 'playing';
  });
// from the frame that moves the room on to the new picture moving, as this page sees it
const clock = p =>
  R(p, () => {
    const RR = window.__wpRoomApp,
      was = RR.TL.item,
      c = (window.__change = {});
    (function look() {
      const now = performance.now(),
        v = document.querySelector('#wp-video video');
      if (!c.t0 && RR.TL.item !== was) c.t0 = now;
      if (c.t0 && v && RR.P && RR.P.item === RR.TL.item && v.currentTime > 0.05 && !v.paused) {
        c.ms = Math.round(now - c.t0);
        c.early = RR.P.early || '';
        c.src = RR.P.copy ? 'copy' : RR.P.method;
        c.from = v.currentTime;
        return;
      }
      requestAnimationFrame(look);
    })();
  });
const seekTo = (p, s) => R(p, t => window.__wpRoomApp.seekRoom(t), s);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-early-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ jellyfinPublicUrl: JF, jellyfinServerUrl: JF, ffmpeg: '', emotePollMin: 1440 })
  );
  await portsFree(8796);
  const srv = spawn(
    PY,
    [path.join(ROOT, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', '8796'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const srvLog = [];
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: !process.env.HEADED,
    // (the machine's own media keys stay out of it: one pressed while this ran paused the room)
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-features=HardwareMediaKeyHandling']
  });
  const took = {};
  try {
    await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000);
    const ta = await login('wp-alice'),
      tb = await login('wp-bob');
    const eps = async name =>
      (
        await jf(
          '/Items?Recursive=true&IncludeItemTypes=Episode&SortBy=IndexNumber&searchTerm=' + encodeURIComponent(name),
          ta
        )
      ).Items.map(e => e.Id);
    const plain = await eps('WP Plain'),
      show = await eps('WP Show');
    ck('fixtures', plain.length >= 2 && show.length >= 2, { plain: plain.length, show: show.length });
    const open = async () => {
      const c = await browser.newContext({ viewport: { width: 1200, height: 760 } });
      const p = await c.newPage();
      p.on('pageerror', e => ck('no page error', false, String(e).slice(0, 300)));
      const cdp = await c.newCDPSession(p);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 80,
        downloadThroughput: 60e6 / 8,
        uploadThroughput: 20e6 / 8
      });
      p.pieces = []; // Jellyfin's converted pieces asked for
      p.on('request', r => /\/hls1\//.test(r.url()) && p.pieces.push(r.url().toLowerCase().replace(/-/g, '')));
      return p;
    };
    const A = await open(),
      B = await open();
    let first = true;
    const both = async fn => (await fn(A)) && (await fn(B));
    const forget = async () => {
      for (const t of [ta, tb]) {
        const me = await jf('/Users/Me', t);
        for (const id of [...plain, ...show])
          await jf('/UserItems/' + id + '/UserData?userId=' + me.Id, t, {
            method: 'POST',
            body: JSON.stringify({ PlaybackPositionTicks: 0, Played: false })
          });
      }
    };
    const room = async item => {
      await forget();
      if (first) await signIn(A, ta, WP + '/room?item=' + item);
      else await A.goto(WP + '/room?item=' + item);
      const id = await until(() => R(A, () => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 8000);
      if (first) await signIn(B, tb, WP + '/room/' + id);
      else await B.goto(WP + '/room/' + id);
      first = false;
      for (const p of [A, B]) {
        await until(() => R(p, () => !!(window.__wpRoomApp.P && window.__wpRoomApp.P.meta)), 20000);
        // (a connection measured before, as in any browser that has been here)
        await R(p, () => {
          window.__wpRoomApp.link = () => ({ usual: 60e6, now: 0, n: 5, fits: 4e7, auto: 5e6 });
        });
      }
      return id;
    };
    const aheadOn = (p, on) =>
      R(
        p,
        v => {
          const RR = window.__wpRoomApp;
          RR._tick = RR._tick || RR.aheadTick;
          RR.aheadTick = v ? RR._tick : () => {};
        },
        on
      );
    // (these two browsers only: one closed mid-episode stays in Jellyfin's list a few minutes)
    const sees = async () => {
      const mine = [];
      for (const p of [A, B]) mine.push(await R(p, () => window.__wpRoomApp.deviceId()));
      return (await jf('/Sessions', ta))
        .filter(s => mine.includes(s.DeviceId) && s.NowPlayingItem)
        .map(s => s.NowPlayingItem.Id);
    };
    // one change of episode, pressed (or by the countdown); -> [A's, B's]
    const change = async (name, items, on, o) => {
      o = o || {};
      await room(items[0]);
      for (const p of [A, B]) await aheadOn(p, on);
      if (o.before) await o.before();
      await R(A, () => window.__wpRoomApp.togglePlay());
      if (!(await until(() => both(playing), 30000))) throw new Error(name + ': never played');
      const end = await R(A, () => window.__wpRoomApp.itemEnd());
      await seekTo(A, end - 30);
      await sleep(1000);
      // (a conversion's jump can meet a piece Jellyfin cut short restarting its encode: the page sees the hole, or
      // that it never gets ready, and loads again within 25 s)
      if (!(await until(() => both(playing), 75000))) throw new Error(name + ': no play after the seek');
      A.pieces.length = B.pieces.length = 0;
      await sleep(5000);
      if (o.check) await o.check();
      const now = await sees();
      ck(name + ': Jellyfin sees only the episode on', now.length === 2 && now.every(x => x === items[0]), now);
      for (const p of [A, B]) await clock(p);
      if (!o.wait) await R(A, () => window.__wpRoomApp.playNext());
      const ok = await until(
        async () => (await both(p => R(p, () => window.__change.ms > 0))) && (await both(playing)),
        60000
      );
      ck(name + ': the next one plays', ok);
      const out = [];
      for (const p of [A, B]) out.push(await R(p, () => window.__change));
      ck(
        name + ': from its start',
        out.every(c => c.from < 2),
        out.map(c => c.from)
      );
      await sleep(1500);
      const after = await sees();
      ck(name + ': then Jellyfin sees it', after.length === 2 && after.every(x => x === items[1]), after);
      (took[name.replace(/ #\d+$/, '')] = took[name.replace(/ #\d+$/, '')] || []).push(out.map(c => c.ms));
      log(
        '     ' + name,
        out.map(c => [c.ms, c.src, c.early])
      );
      return out;
    };
    const ready = p =>
      R(p, () => {
        const v = document.querySelectorAll('video');
        return [v.length, !!window.__wpRoomApp.P.copy];
      });

    for (let i = 1; i <= 3; i++) await change('1 direct, off #' + i, plain, false);
    for (let i = 1; i <= 3; i++) {
      const c = await change('1 direct, on #' + i, plain, true, {
        check: async () => ck('1 the page holds one <video>', (await ready(A))[0] === 1, await ready(A))
      });
      ck(
        '1 ready on both pages',
        c.every(x => x.early === 'media'),
        c.map(x => x.early)
      );
    }
    const c2 = await change('2 countdown, on', plain, true, { wait: true });
    ck(
      '2 ready on both pages',
      c2.every(x => x.early === 'media')
    );

    const copied = async () => {
      await R(B, () => {
        window.__wpHost.setPref('wp_lc_quality', 'full');
        window.__wpHost.setPref('wp_lc_ahead', '1');
      });
      const got = await until(
        () => R(B, id => (window.__wpLocalCopy.status(id) || {}).state === 'done', plain[1]),
        90000,
        500
      );
      ck('3 B has the next one downloaded', got, await R(B, id => window.__wpLocalCopy.status(id), plain[1]));
    };
    await change('3 B from a copy, off', plain, false, { before: copied });
    const c3 = await change('3 B from a copy, on', plain, true, { before: copied });
    ck('3 ready from its copy', c3[1].src === 'copy' && c3[1].early === 'media', c3[1]);

    const streamed = async () => {
      for (const p of [A, B])
        await R(p, () => {
          window.__wpHost.setPref('wp_lc_ahead', '0');
          window.__wpHost.setPref('wp_lc_play', 'stream');
        });
    };
    for (let i = 1; i <= 2; i++) await change('4 converted, off #' + i, show, false, { before: streamed });
    for (let i = 1; i <= 2; i++) {
      const c = await change('4 converted, on #' + i, show, true, {
        before: streamed,
        check: async () =>
          ck('4 no piece of the next one yet', ![...A.pieces, ...B.pieces].some(u => u.includes(show[1])))
      });
      ck(
        '4 its answers were in',
        c.every(x => x.early === 'info'),
        c.map(x => x.early)
      );
    }

    const c5 = await change('5 a jump back first', plain, true, {
      check: async () => {
        await seekTo(A, 20);
        await sleep(2500);
      }
    });
    ck(
      '5 let go, and loaded as ever',
      c5.every(x => !x.early),
      c5.map(x => x.early)
    );
    const rows = fs
      .readFileSync(path.join(dir, 'telemetry.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l))
      .filter(r => r.type === 'play' && r.trigger === 'item' && (r.itemId === plain[1] || r.itemId === show[1]));
    const by = {};
    rows.forEach(r =>
      (by[r.srcKind + ' ' + (r.early || '-')] = by[r.srcKind + ' ' + (r.early || '-')] || []).push(r.durationMs)
    );
    log('load times (ms), by what was ready:', by);
    ck(
      'no load failed',
      rows.every(r => r.action === 'ok'),
      rows.map(r => r.action).join()
    );
    const mid = k => took[k].map(x => Math.max(...x)).sort((a, b) => a - b)[Math.floor(took[k].length / 2)];
    log('change, the slower page (ms):', Object.fromEntries(Object.keys(took).map(k => [k, mid(k)])));
    ck('1 the change is quicker', mid('1 direct, on') < mid('1 direct, off'));
  } catch (e) {
    ck('ran to the end', false, String((e && e.stack) || e).slice(0, 600));
  } finally {
    await browser.close();
    srv.kill();
    const keyed = srvLog
      .join('')
      .split('\n')
      .filter(l => /via=media/.test(l));
    if (keyed.length) log('media keys:', keyed);
    if (fails.length) log(srvLog.join('').split('\n').slice(-15).join('\n'));
    log(fails.length ? 'FAILED: ' + fails.join('; ') : 'ALL OK');
    process.exit(fails.length ? 1 : 0);
  }
})();
