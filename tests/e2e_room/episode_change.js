// End-to-end: how the room changes episodes, as two people in a video call see it (2026-12-15: the call
// jumped to half the stage and back at every slower change, over a cut to black). REAL watchparty
// (its own origin) and the REAL throwaway Jellyfin, two headless Chromes (wp-alice, wp-bob).
//   1. an episode plays; the room moves on to the next: on both pages the call keeps its place
//      (body.wp-callslot never comes on, the cameras never move), the last picture is held until the title
//      card is up, the short card names the episode and offers nothing to press, and its words stay a
//      moment over the new picture
//   2. the same where the next one is slow to come (its PlaybackInfo held 6 s on one page): still no
//      jump, and the card says who the room waits for
//   3. paused on a card, the call takes its half after a moment, and keeps it until the picture plays
//   5. (before 4) one viewer's stream comes in slower than it plays: they're told before it stops, the other is
//      told too, then about how long the wait is, and nothing once it's over
//   4. "Ends at": the bar says when the episode ends, later by as long as the room stays paused
// Not in run-tests.sh: .github/workflows/e2e.yml runs it (~3 min). By hand, with the throwaway Jellyfin (see room.js's header):
//   node tests/e2e_room/episode_change.js        HEADED=1 shows the browsers; WP_SHOT=dir saves screenshots.
const { chromium } = require('../toolchain.ts').playwright;
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { PY, CHROME, freePort } = require('../toolchain.ts');
const { JF } = require('../e2e_jellyfin/instance.ts');
const PORT = freePort(),
  WP = 'http://127.0.0.1:' + PORT;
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
// What's on screen, every animation frame, from now until read() is called
const watch = p =>
  p.evaluate(() => {
    const w = (window.__seen = { rows: [], on: true });
    const t0 = performance.now();
    (function look() {
      if (!w.on) return;
      const v = document.querySelector('#wp-video video'),
        info = document.getElementById('wp-info'),
        body = document.getElementById('wp-info-body'),
        tile = document.querySelector('.wp-tile:not(.wp-tile--self) video'),
        r = tile && tile.getBoundingClientRect();
      const row = {
        slot: document.body.classList.contains('wp-callslot'),
        card: !info.hidden && !info.classList.contains('wp-info-out'),
        words: !info.hidden && +getComputedStyle(body).opacity > 0.5 ? body.textContent : '',
        buttons: info.hidden ? 0 : body.querySelectorAll('button').length,
        frame: !!document.querySelector('.wp-frame:not(.wp-out)'),
        pic: !!(v && v.readyState >= 2 && !v.seeking),
        play: !!(v && !v.paused && v.readyState >= 3),
        cam: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width)].join() : ''
      };
      const last = w.rows[w.rows.length - 1],
        k = JSON.stringify(row);
      if (!last || last.k !== k) w.rows.push({ t: Math.round(performance.now() - t0), k, ...row });
      requestAnimationFrame(look);
    })();
  });
const seen = p =>
  p.evaluate(() => {
    window.__seen.on = false;
    return window.__seen.rows.map(({ k, ...r }) => r);
  });
const tl = p => p.evaluate(() => window.__wpRoomApp.TL && { ...window.__wpRoomApp.TL });
const playing = p =>
  p.evaluate(() => {
    const v = document.querySelector('#wp-video video');
    return !!v && !v.paused && v.readyState >= 3 && document.getElementById('wp-info').hidden;
  });
// What the bar says, and what it may: it keeps its answer until that is 5 s off (endsAt, room.js), so on either
// side of the end, and a second for the bar's own clock
const ends = p =>
  p.evaluate(() => {
    const R = window.__wpRoomApp,
      end = Date.now() + (R.itemEnd() - R.curPos()) * 1000,
      at = ms => 'Ends at ' + new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      said = (document.getElementById('wp-ends') || {}).textContent || '',
      right = [...new Set([-6000, 0, 6000].map(off => at(end + off)))];
    return { said, right, ok: right.includes(said) };
  });

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-change-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ jellyfinPublicUrl: JF, jellyfinServerUrl: JF, ffmpeg: '', emotePollMin: 1440 })
  );
  const srv = spawn(
    PY,
    [path.join(ROOT, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', String(PORT)],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const srvLog = [];
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: !process.env.HEADED,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--mute-audio'
    ]
  });
  const shot = async (p, n) => {
    if (process.env.WP_SHOT) await p.screenshot({ path: path.join(process.env.WP_SHOT, n + '.png') });
  };
  try {
    await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000);
    const ta = await login('wp-alice'),
      tb = await login('wp-bob');
    const eps = (
      await jf('/Items?Recursive=true&IncludeItemTypes=Episode&SortBy=IndexNumber&searchTerm=WP%20Show', ta)
    ).Items.map(e => e.Id);
    ck('fixtures', eps.length >= 4, { eps: eps.length });
    const open = async () => {
      const c = await browser.newContext({ viewport: { width: 1400, height: 820 }, deviceScaleFactor: 2 });
      const p = await c.newPage();
      return p;
    };
    const A = await open(),
      B = await open();
    await signIn(A, ta, WP + '/room?item=' + eps[0]);
    const room = await until(() => A.evaluate(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 5000);
    await signIn(B, tb, WP + '/room/' + room);
    for (const p of [A, B]) await until(() => p.evaluate(() => !!window.__wpOverlay), 10000);
    for (const p of [A, B]) await p.evaluate(() => window.__wpOverlay.call(true));
    const cams = await until(async () => {
      for (const p of [A, B])
        if (!(await p.evaluate(() => Object.values(window.__wpCall.snapshot().peers).some(x => x.hasVideo))))
          return false;
      return true;
    }, 30000);
    ck('a video call between the two', !!cams);
    const slot = p => p.evaluate(() => document.body.classList.contains('wp-callslot'));
    ck('3 paused on the card, the call has its half', await until(() => slot(A), 6000));
    await shot(A, '1-paused-card');

    await A.evaluate(() => window.__wpRoomApp.togglePlay());
    const on = async () => (await playing(A)) && (await playing(B));
    ck('both play', await until(on, 30000));
    ck('3 the call gave the half back', !(await slot(A)) && !(await slot(B)));
    await sleep(3000);
    await shot(A, '2-playing');

    const change = async (n, slow) => {
      if (slow)
        await B.route('**/PlaybackInfo*', async r => {
          await sleep(6000);
          await r.continue().catch(() => {}); // (that load may be gone by then)
        });
      for (const p of [A, B]) await watch(p);
      const was = (await tl(A)).item;
      await A.evaluate(() => window.__wpRoomApp.playNext());
      await sleep(250);
      await shot(A, n + '-a-250ms');
      if (slow) {
        await sleep(3200);
        await shot(A, n + '-b-waiting');
      }
      ck(
        n + ' the next one plays for both',
        await until(async () => (await tl(A)).item !== was && (await on()), 40000)
      );
      await sleep(400);
      await shot(A, n + '-c-after');
      await sleep(500);
      if (slow) await B.unroute('**/PlaybackInfo*');
      const out = [];
      for (const p of [A, B]) out.push(await seen(p));
      out.forEach((rows, i) => {
        const who = n + ' ' + 'AB'[i] + ': ';
        ck(who + 'the call never took the half', !rows.some(r => r.slot));
        ck(who + 'the cameras stayed put', new Set(rows.map(r => r.cam).filter(Boolean)).size === 1, [
          ...new Set(rows.map(r => r.cam))
        ]);
        const black = rows.filter(r => !r.card && !r.frame && !r.pic && !r.words);
        ck(who + 'never a bare black stage', !black.length, black.slice(0, 3));
        const card = rows.filter(r => r.card && r.words);
        ck(who + 'the card named it, with nothing to press', card.length && !card.some(r => r.buttons), card[0]);
        const over = rows.filter(r => r.play && !r.card && r.words);
        const first = card[0] && card[0].t,
          end = rows.filter(r => r.words).pop();
        log('     ' + who, {
          changes: rows.length,
          cardAt: first,
          wordsTill: end && end.t,
          overPicture: over.length > 0
        });
      });
      return out;
    };
    await change('1', false);
    const late = await change('2', true);
    ck(
      '2 A was told who the room waited for',
      late[0].some(r => /wp-bob/.test(r.words)),
      late[0].map(r => r.words).pop()
    );

    // 5. B's stream slows to a crawl: A hears of it before it stops, while it's stopped, and once it's over
    const line = p => p.evaluate(() => document.getElementById('wp-status').textContent);
    const said = { A: [], B: [] };
    let slow = false,
      pieces = 0;
    await B.route(/\/hls1\//, async r => {
      if (slow && ++pieces > 2) await sleep(7500); // (3 s of video each)
      await r.continue().catch(() => {});
    });
    slow = true;
    await A.evaluate(() => window.__wpRoomApp.playNext());
    const t5 = Date.now();
    let shown = false;
    while (Date.now() - t5 < 45000) {
      for (const [n, p] of [
        ['A', A],
        ['B', B]
      ]) {
        const l = await line(p);
        if (l && l !== said[n][said[n].length - 1]) said[n].push(l);
        if (n === 'A' && /buffering.*about/.test(l) && !shown) {
          shown = true;
          await shot(A, '5-a-waiting');
        }
      }
      await sleep(200);
    }
    slow = false;
    ck(
      '5 B was told its stream is slow before it stopped',
      said.B.some(l => /slower than it plays/.test(l)),
      said.B
    );
    ck(
      "5 A was told B's is running low",
      said.A.some(l => /^wp-bob's video is running low/.test(l)),
      said.A
    );
    ck(
      '5 A was told about how long the wait would be',
      said.A.some(l => /^Waiting for wp-bob \(buffering\)… about \d+ s$/.test(l))
    );
    ck(
      '5 over: both play on with nothing said',
      await until(async () => (await on()) && !(await line(A)), 40000),
      await line(A)
    );
    const e1 = await until(async () => ((await ends(A)).said ? ends(A) : null), 5000);
    ck('4 the bar says when it ends, and is right', !!e1 && e1.ok, e1);
    await A.evaluate(() => window.__wpRoomApp.togglePlay());
    // (over a minute: what it says may be 5 s early now and 5 s late then)
    const e2 = e1 && (await until(async () => ((await ends(A)).said !== e1.said ? ends(A) : null), 80000, 500));
    ck('4 a minute of pause later, it ends later', !!e2 && e2.ok, e2 || (await ends(A)));
  } catch (e) {
    ck('ran to the end', false, String((e && e.stack) || e).slice(0, 600));
  } finally {
    await browser.close();
    srv.kill();
    if (fails.length) log(srvLog.join('').split('\n').slice(-15).join('\n'));
    log(fails.length ? 'FAILED: ' + fails.join('; ') : 'ALL OK');
    process.exit(fails.length ? 1 : 0);
  }
})();
