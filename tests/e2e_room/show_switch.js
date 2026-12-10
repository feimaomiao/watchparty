// End-to-end: the room's shows from the main screen (the Show A / Show B room: Show B's
// next stayed S2E19 though it was watched; Show A was paused mid-E8; no way to switch shows on the
// stage). REAL watchparty (:8799, its own origin) and the REAL throwaway Jellyfin (:18096), one
// headless Chrome signed in as wp-alice with Quick Connect. The room: the WP Show series + the WP Test
// A movie, with the movie loaded and paused.
//   1. healNext: the show's next, marked played in Jellyfin AFTER the room set it, moves on by itself
//      when the page loads; 1b. one picked by hand after it was played (a rewatch) stays
//   2. where an episode was left: the strip's tile says "· at m:ss" (wp-alice's Jellyfin resume point)
//   3. the paused movie's title card has the room's shows in a strip, the movie's tile "On now"; a
//      show's tile looks at it (Switch the room to this, Back to …); Back returns; Switch loads it
//   4. the movie left at 3:00 keeps its place (Jellyfin's resume point, from the page's Stopped), and
//      switching back to it from the show's card starts it there
// Manual, not in run-tests.sh (~1 min). Needs the throwaway Jellyfin (see room.js's header):
//   node tests/e2e_room/show_switch.js        HEADED=1 shows the browser; WP_SHOT=dir saves screenshots.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const JF = 'http://127.0.0.1:18096',
  WP = 'http://127.0.0.1:8799';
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
  return r.status === 204 || r.headers.get('content-length') === '0' ? null : r.json().catch(() => null);
}
async function signIn(page, token, url) {
  await page.goto(url);
  // downloads alongside a stream are on by default (2026-11-14): off unless a step turns them on
  await page.evaluate(() => {
    localStorage.setItem('wp_room_sets_at', '9e15');
    /* (a room's settings seed from these) */ if (localStorage.getItem('wp_lc_stream_share') === null)
      localStorage.setItem('wp_lc_stream_share', 'off');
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
const shows = p => p.evaluate(() => JSON.parse(JSON.stringify(window.__wpRoomApp.SHOWS || [])));
const tiles = p =>
  p.evaluate(() =>
    [].map.call(document.querySelectorAll('#wp-info-body .wp-info-tile'), b => ({
      name: b.querySelector('.wp-info-tname').textContent,
      next: b.querySelector('.wp-info-tnext').textContent,
      on: b.getAttribute('aria-pressed')
    }))
  );
const buttons = p =>
  p.evaluate(() =>
    [].map.call(document.querySelectorAll('#wp-info-body .wp-info-act button'), b =>
      b.textContent.replace(/^\w+(?=[A-Z])/, '')
    )
  );

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-switch-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ jellyfinPublicUrl: JF }));
  const srv = spawn(PY, [path.join(ROOT, 'watchparty_server.py')], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, {
      WATCHPARTY_PORT: '8799',
      WATCHPARTY_CONFIG: path.join(dir, 'config.json'),
      WATCHPARTY_JELLYFIN_URL: JF,
      WATCHPARTY_NET_SAMPLER: 'off',
      WATCHPARTY_FFMPEG: 'none',
      WATCHPARTY_EMOTE_POLL_SEC: '999999'
    })
  });
  const srvLog = [];
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: !process.env.HEADED,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio']
  });
  let uid,
    ta,
    eps = [],
    movieId;
  try {
    await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000);
    ta = (
      await jf('/Users/AuthenticateByName', null, {
        method: 'POST',
        body: JSON.stringify({ Username: 'wp-alice', Pw: PW })
      })
    ).AccessToken;
    uid = (await jf('/Users/Me', ta)).Id;
    const movie = (movieId = (await jf('/Items?Recursive=true&IncludeItemTypes=Movie&searchTerm=WP%20Test%20A', ta))
      .Items[0].Id);
    const series = (await jf('/Items?Recursive=true&IncludeItemTypes=Series&searchTerm=WP%20Show', ta)).Items[0].Id;
    eps = (await jf('/Shows/' + series + '/Episodes?userId=' + uid, ta)).Items.map(e => e.Id);
    ck('fixtures', movie && series && eps.length >= 2, { eps: eps.length });
    for (const e of eps) await jf('/Users/' + uid + '/PlayedItems/' + e, ta, { method: 'DELETE' });

    const ctx = await browser.newContext({ viewport: { width: 1400, height: 820 } }),
      A = await ctx.newPage();
    A.on('pageerror', e => log('pageerror', String(e).slice(0, 200)));
    await signIn(A, ta, WP + '/room?item=' + movie);
    const room = await until(() => A.evaluate(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 5000);
    await until(() => A.evaluate(() => window.__wpRoomApp.TL && window.__wpRoomApp.TL.item), 15000);
    await A.evaluate(
      x =>
        window.__wpRoomApp.send({
          type: 'shows',
          op: 'set',
          shows: [{ series: x.series, next: x.e0 }, { movie: x.movie }]
        }),
      { series, e0: eps[0], movie }
    );
    const set = await until(async () => {
      const l = await shows(A);
      return l.length === 2 && l[0].nextAt ? l : null;
    }, 5000);
    ck('0 the room lists the show (next E1, stamped) and the movie', !!set && set[0].next === eps[0], set);

    // 1. watched after the room set it (as Jellyfin marks one left at 96%): moves on at the next load
    await sleep(1100);
    await jf('/Users/' + uid + '/PlayedItems/' + eps[0], ta, { method: 'POST' });
    await A.reload();
    const healed = await until(async () => {
      const l = await shows(A);
      return l[0] && l[0].next === eps[1] ? l : null;
    }, 15000);
    ck('1 a next watched since it was set moves on to the one after it', !!healed, healed || (await shows(A)));
    // 1b. picked again by hand (a rewatch): stays, reload and all
    await A.evaluate(x => window.__wpRoomApp.send({ type: 'shows', op: 'next', series: x.series, next: x.e0 }), {
      series,
      e0: eps[0]
    });
    await until(async () => (await shows(A))[0].next === eps[0], 5000);
    await A.reload();
    await until(
      () => A.evaluate(() => window.__wpRoomApp.TL && window.__wpRoomApp.SHOWS && window.__wpRoomApp.SHOWS.length),
      15000
    );
    await sleep(4000);
    ck(
      '1b a watched one picked by hand afterwards (a rewatch) stays',
      (await shows(A))[0].next === eps[0],
      await shows(A)
    );
    await A.evaluate(x => window.__wpRoomApp.send({ type: 'shows', op: 'next', series: x.series, next: x.e1 }), {
      series,
      e1: eps[1]
    });

    // (the movie, on now, paused at 3:00: what 4 leaves and comes back to)
    await A.evaluate(() => window.__wpRoomApp.seekRoom(180));
    await until(() => A.evaluate(() => Math.abs(window.__wpRoomApp.TL.pos - 180) < 1), 5000);
    // 2. wp-alice left E2 at 5:00 in Jellyfin
    await jf('/UserItems/' + eps[1] + '/UserData?userId=' + uid, ta, {
      method: 'POST',
      body: JSON.stringify({ PlaybackPositionTicks: 3000000000, Played: false })
    });
    await A.reload();
    const t2 = await until(async () => {
      const t = await tiles(A);
      return t.length === 2 && /· at 5:00/.test(t[0].next) ? t : null;
    }, 15000);
    const ready = await until(
      () =>
        A.evaluate(() => {
          const v = document.querySelector('#wp-video video');
          return v && v.readyState >= 3 && Math.abs(v.currentTime - 180) < 1;
        }),
      15000
    );
    ck("2 the movie's player is ready at the room's 3:00 behind the card", !!ready);
    ck(
      '2-3 the paused movie\'s title card lists the shows; the episode says where it was left; the movie is "On now"',
      !!t2 && /^On now/.test(t2[1].next) && t2[1].on === 'true',
      t2 || (await tiles(A))
    );

    const shot = async n => {
      if (process.env.WP_SHOT) {
        await sleep(800);
        await A.screenshot({ path: path.join(process.env.WP_SHOT, n + '.png') });
      }
    };
    await shot('card');
    // 3. look at the show, back, look again, switch
    await A.click('#wp-info-body .wp-info-tile[data-k="tile-0"]');
    const b3 = await until(async () => {
      const b = await buttons(A);
      return b.some(x => /Switch the room to this/.test(x)) ? b : null;
    }, 5000);
    await shot('looking');
    ck(
      "3 a show's tile: Switch the room to this, Back to the movie",
      !!b3 && b3.some(x => /Back to WP Test A/.test(x)),
      b3 || (await buttons(A))
    );
    ck("3 the room hasn't changed by looking", (await A.evaluate(() => window.__wpRoomApp.TL.item)) === movie);
    await A.click('#wp-info-body [data-k="back"]');
    const back = await until(async () => {
      const b = await buttons(A);
      return !b.some(x => /Switch/.test(x)) ? b : null;
    }, 5000);
    ck("3 Back: the movie's card again", !!back, back);
    await A.click('#wp-info-body .wp-info-tile[data-k="tile-0"]');
    await until(async () => (await buttons(A)).some(x => /Switch/.test(x)), 5000);
    await A.click('#wp-info-body [data-k="play"]');
    const sw = await until(
      () =>
        A.evaluate(e1 => {
          const tl = window.__wpRoomApp.TL;
          return tl && tl.item === e1 ? { item: tl.item, pos: tl.pos } : null;
        }, eps[1]),
      10000
    );
    ck("3 Switch: the room loads the show's next, at wp-alice's place in it", !!sw && Math.abs(sw.pos - 300) < 1, sw);

    // 4. the movie kept its place, and the show's card switches back to it there
    const kept = await until(async () => {
      const it = await jf('/Users/' + uid + '/Items/' + movie, ta);
      const s = it.UserData.PlaybackPositionTicks / 1e7;
      return Math.abs(s - 180) < 2 ? s : null;
    }, 8000);
    ck("4 Jellyfin kept the movie's place (3:00)", !!kept, kept);
    const t4 = await until(async () => {
      const t = await tiles(A);
      return t.length === 2 && /^On now/.test(t[0].next) && /· at 3:00|Movie/.test(t[1].next) ? t : null;
    }, 15000);
    ck("4 the show's card: its tile On now, the movie beside it", !!t4, t4 || (await tiles(A)));
    await A.click('#wp-info-body .wp-info-tile[data-k="tile-1"]');
    await until(async () => (await buttons(A)).some(x => /Switch/.test(x)), 5000);
    await A.click('#wp-info-body [data-k="play"]');
    const back4 = await until(
      () =>
        A.evaluate(m => {
          const tl = window.__wpRoomApp.TL;
          return tl && tl.item === m ? { item: tl.item, pos: tl.pos } : null;
        }, movie),
      10000
    );
    ck('4 Switch back: the movie again, at 3:00', !!back4 && Math.abs(back4.pos - 180) < 2, back4);
  } catch (e) {
    ck('no exception', false, String((e && e.stack) || e).slice(0, 400));
  } finally {
    try {
      for (const e of eps) await jf('/Users/' + uid + '/PlayedItems/' + e, ta, { method: 'DELETE' });
    } catch (e) {}
    try {
      if (eps[1])
        await jf('/UserItems/' + eps[1] + '/UserData?userId=' + uid, ta, {
          method: 'POST',
          body: JSON.stringify({ PlaybackPositionTicks: 0 })
        });
    } catch (e) {}
    try {
      if (movieId)
        await jf('/UserItems/' + movieId + '/UserData?userId=' + uid, ta, {
          method: 'POST',
          body: JSON.stringify({ PlaybackPositionTicks: 0 })
        });
    } catch (e) {}
    await browser.close();
    srv.kill();
    if (fails.length) {
      console.log(
        srvLog
          .join('')
          .split('\n')
          .filter(l => /shows|ERROR|Traceback/.test(l))
          .slice(-20)
          .join('\n')
      );
    }
    console.log(fails.length ? 'FAILED: ' + fails.join('; ') : 'ALL SHOW-SWITCH CHECKS PASSED');
    process.exit(fails.length ? 1 : 0);
  }
})();
