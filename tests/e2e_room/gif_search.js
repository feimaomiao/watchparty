// End-to-end: GIF search on KLIPY, against the REAL watchparty server (:8798) and a REAL Jellyfin sign-in (the
// harness, tests/harness/render-test-gif-search.html, stubs the server). KLIPY is never asked: this script
// answers for its API and its pictures, and any other address of KLIPY's fails the run. The keys are made up.
// Two headless Chromes, signed in with Quick Connect as on the real page: wp-alice, who runs the server,
// and wp-bob.
//   1. no key: no search. She saves one in /admin, and both open rooms have "More GIFs" at once
//   2. he searches from the picker: KLIPY is told the words, the page and the filter, and nothing of him; a
//      click posts a GIF, and both see it. Her page shows it from the history after a reload
//   3. from the sticker tray, dragged with the mouse: it lands over the picture on both screens
//   4. she changes the room's filter: what he had found goes, and his next search carries the new one
//   5. too many searches, and KLIPY out of reach: he is told
//   6. she saves another key while his page is offline: his next search uses that one
//   7. the keys are in no page, storage, console, chat frame, request to this server or file but config.json
//   8. she clears the key: the search goes from both pages, and what was posted stays
// Not in run-tests.sh: .github/workflows/e2e.yml runs it. It needs the throwaway Jellyfin's two accounts and no media:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh   (WP_SPTEST_URL for one somewhere else)
//   node tests/e2e_room/gif_search.js [screenshot-dir]
const { chromium } = require('../toolchain').playwright;
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { PY, CHROME, portsFree } = require('../toolchain');
const JF = (process.env.WP_SPTEST_URL || 'http://127.0.0.1:18096').replace(/\/$/, ''),
  WP = 'http://127.0.0.1:8798';
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test'; // the throwaway's own test accounts
const SHOTS = process.argv[2] || ''; // a folder: picker.png, chat.png, settings.png… go there
const AUTH = 'MediaBrowser Client="wp-e2e", Device="approver", DeviceId="wp-e2e-approver", Version="1.0"';
const KEYS = ['MADEUPkey-one_111', 'MADEUPkey-two_222'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fails = [];
const ck = (n, c, info) => {
  console.log((c ? 'ok   ' : 'FAIL ') + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails.push(n);
};
async function until(fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => null);
    if (v || Date.now() > end) return v;
    await sleep(100);
  }
}
async function jf(pathq, token, opt) {
  const headers = {
    Authorization: AUTH + (token ? ', Token="' + token + '"' : ''),
    'Content-Type': 'application/json'
  };
  const r = await fetch(JF + pathq, Object.assign({ headers }, opt || {}));
  if (!r.ok) throw new Error(pathq + ' ' + r.status);
  return r.status === 204 ? null : r.json();
}
const login = u =>
  jf('/Users/AuthenticateByName', null, { method: 'POST', body: JSON.stringify({ Username: u, Pw: PW }) }).then(
    r => r.AccessToken
  );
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

// ---- KLIPY, as its docs have it: 24 GIFs named after the words, then 6 more ----
const asked = []; // each search: {who, key, q, page, filter, params, headers}
const pictures = []; // each picture: {who, url, headers}
const strays = []; // any other request to KLIPY
let mood = 'well'; // 'many': 429; 'away': no answer
function items(q, page) {
  const sizes = { hd: 640, md: 498, sm: 220, xs: 90 };
  return Array.from({ length: page === 1 ? 24 : 6 }, (_, i) => {
    const n = (page - 1) * 24 + i + 1,
      slug = q.replace(/[^a-z0-9]+/gi, '-') + '-' + n,
      tall = [0.56, 0.75, 1, 0.56, 1.3][n % 5],
      file = {};
    for (const s in sizes) {
      file[s] = {};
      for (const f of ['gif', 'webp', 'jpg', 'mp4', 'webm'])
        file[s][f] = {
          url: 'https://static.klipy.com/ii/' + slug + '/' + s + '.' + f,
          width: sizes[s],
          height: Math.round(sizes[s] * tall),
          size: 1000
        };
    }
    return { id: 1000 + n, slug, title: q + ' ' + n, type: 'gif', tags: [], blur_preview: '', file };
  });
}
async function klipy(route, who) {
  const r = route.request(),
    u = new URL(r.url()),
    headers = await r.allHeaders(),
    api = /^\/api\/v1\/([^/]+)\/gifs\/search$/.exec(u.pathname);
  const pic = /^\/ii\/.*-(\d+)\/(hd|md|sm|xs)\.webp$/.exec(u.pathname);
  if (u.host === 'static.klipy.com' && pic) {
    pictures.push({ who, url: u.href, headers });
    const it = items('x', +pic[1] > 24 ? 2 : 1)[(+pic[1] - 1) % 24].file[pic[2]].webp;
    const hue = (+pic[1] * 47) % 360;
    return route.fulfill({
      contentType: 'image/svg+xml',
      body:
        `<svg xmlns="http://www.w3.org/2000/svg" width="${it.width}" height="${it.height}" viewBox="0 0 100 ${(100 * it.height) / it.width}">` +
        `<rect width="100" height="140" fill="hsl(${hue} 45% 35%)"/><circle cx="50" cy="28" r="18" fill="hsl(${hue} 60% 70%)"/></svg>`
    });
  }
  if (u.host !== 'api.klipy.com' || !api || r.method() !== 'GET') {
    strays.push(r.method() + ' ' + u.host + u.pathname);
    return route.abort();
  }
  const page = +u.searchParams.get('page'),
    q = u.searchParams.get('q');
  asked.push({
    who,
    key: api[1],
    q,
    page,
    filter: u.searchParams.get('content_filter'),
    params: [...u.searchParams.keys()].sort().join(),
    headers
  });
  if (mood === 'away') return route.abort('internetdisconnected');
  const many = mood === 'many';
  return route.fulfill({
    status: many ? 429 : 200,
    headers: { 'access-control-allow-origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify(
      many
        ? { result: false }
        : { result: true, data: { data: items(q, page), current_page: page, per_page: 24, has_next: page === 1 } }
    )
  });
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-gifsearch-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      jellyfinPublicUrl: JF,
      jellyfinServerUrl: JF,
      ffmpeg: '',
      sevenTv: { enabled: false, setIds: ['global'] }
    })
  );
  await portsFree(8798);
  const srvLog = [];
  const srv = spawn(
    PY,
    [path.join(ROOT, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', '8798'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  for (const out of [srv.stdout, srv.stderr]) out.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({ executablePath: CHROME, headless: !process.env.HEADED });
  try {
    if (!(await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000)))
      throw new Error('the server did not start');
    const [ta, tb] = [await login('wp-alice'), await login('wp-bob')];
    const pages = [],
      told = { frames: [], requests: [], console: [] }; // what the pages say, but to KLIPY
    const line = { B: true }, // is he online?
      sockets = [];
    for (const n of ['A', 'B']) {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
      await ctx.route(
        u => /(^|\.)klipy\.com$/i.test(u.hostname),
        route => klipy(route, n)
      );
      // her /admin page is where a key is typed: what it sends isn't looked at
      ctx.on('request', r => {
        const u = new URL(r.url());
        if (!/(^|\.)klipy\.com$/i.test(u.hostname) && !/^\/admin/.test(u.pathname))
          told.requests.push(r.url() + ' ' + (r.postData() || ''));
      });
      // (Playwright's offline leaves an open socket open, so his goes through here)
      await ctx.routeWebSocket(WP.replace('http', 'ws') + '/ws', ws => {
        if (line[n] === false) return ws.close({ code: 1001 });
        const server = ws.connectToServer();
        ws.onMessage(m => {
          told.frames.push(String(m));
          server.send(m);
        });
        if (n === 'B') sockets.push([ws, server]);
      });
      const p = await ctx.newPage();
      p.setDefaultTimeout(10000);
      p.on('pageerror', e => ck('no error on page ' + n, false, String(e).slice(0, 200)));
      p.on('console', m => told.console.push(m.text()));
      pages.push(p);
    }
    const [A, B] = pages;
    await signIn(A, ta, WP + '/');
    await signIn(B, tb, WP + '/');
    const rid = (
      await fetch(WP + '/rooms', {
        method: 'POST',
        headers: { 'X-Jellyfin-Token': ta },
        body: JSON.stringify({ name: 'gif search', shows: [] })
      }).then(r => r.json())
    ).id;
    // into the room, with its chat open (it starts closed)
    const enter = async p => {
      await p.goto(WP + '/room/' + rid);
      await p.waitForSelector('.wp-dock .wp-btn', { timeout: 15000 });
      if (!(await p.evaluate(() => window.__wpHost && document.body.classList.contains('wp-chat-docked'))))
        await p.click('.wp-dock .wp-btn');
      await p.waitForSelector('.wp-panel [data-wp="emotebtn"]', { state: 'visible', timeout: 8000 });
    };
    for (const p of pages) await enter(p);
    const drawn = (p, sel) =>
      p.evaluate(
        s =>
          [...document.querySelectorAll(s)]
            .filter(i => i.naturalWidth > 0)
            .map(i => ({ url: i.src, w: i.offsetWidth, h: i.offsetHeight })),
        sel
      );
    const shot = async (p, name) => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await p.bringToFront();
      await sleep(400); // (fades and slides done)
      await p.screenshot({ path: path.join(SHOTS, name) });
    };
    const OPEN = '.wp-gs-btn:text-is("More GIFs")',
      WORDS = '.wp-gs input[placeholder="Search KLIPY"]';
    // both rooms' pickers open: is "More GIFs" there?
    const offered = () =>
      Promise.all(
        pages.map(async p => {
          if (!(await p.isVisible('.wp-panel [data-wp="emotepicker"]')))
            await p.click('.wp-panel [data-wp="emotebtn"]');
          return p.isVisible('.wp-panel ' + OPEN);
        })
      ).then(x => x.join());
    // `q` in the box of `box`, and what came of it
    const search = async (p, box, q) => {
      const n = asked.length;
      await p.fill(box + ' ' + WORDS, q);
      await p.press(box + ' ' + WORDS, 'Enter');
      await until(() => asked.length > n, 5000);
      await until(async () => (await p.textContent(box + ' .wp-gs [role="status"]')) !== 'Searching…', 5000);
      return { asks: asked.slice(n), note: await p.textContent(box + ' .wp-gs [role="status"]') };
    };

    // 1. the key
    ck('1 no key: no search', (await offered()) === 'false,false');
    const admin = await A.context().newPage();
    admin.on('pageerror', e => ck('no error on /admin', false, String(e).slice(0, 200)));
    await admin.goto(WP + '/admin#chat');
    const saveKey = async k => {
      await admin.bringToFront();
      if (k) await admin.fill('#klipyKey', k);
      else await admin.click('.clr[data-for="klipyKey"]');
      const [r] = await Promise.all([
        admin.waitForResponse(x => x.request().method() === 'POST' && /^\/admin/.test(new URL(x.url()).pathname)),
        admin.click('#page-chat .save')
      ]);
      if (!r.ok()) throw new Error('/admin: ' + r.status());
    };
    await admin.waitForSelector('#klipyKey', { state: 'visible', timeout: 15000 });
    await saveKey(KEYS[0]);
    ck(
      '1 saved in /admin: both open rooms have it',
      !!(await until(async () => (await offered()) === 'true,true', 8000))
    );
    await shot(admin, 'admin.png');
    await shot(B, 'picker.png');

    // 2. from the picker
    await B.bringToFront();
    await B.click('.wp-panel ' + OPEN);
    await shot(B, 'search-empty.png');
    const s2 = await search(B, '.wp-panel', 'happy dance'),
      q2 = s2.asks[0] || { headers: {} };
    ck(
      '2 KLIPY is told the words, the page and the filter',
      s2.asks.length === 1 &&
        q2.params === 'content_filter,format_filter,page,per_page,q' &&
        JSON.stringify([q2.key, q2.q, q2.page, q2.filter]) === JSON.stringify([KEYS[0], 'happy dance', 1, 'medium']),
      s2.asks.map(x => [x.params, x.q, x.page, x.filter])
    );
    const small = await until(async () => {
      const x = await drawn(B, '.wp-panel .wp-gs .wp-gif-pick img');
      return x.length >= 6 ? x : null;
    }, 8000);
    ck(
      '2 small pictures of what it found',
      !!small && small.every(x => /\/sm\.webp$/.test(x.url)),
      small && small.length
    );
    await shot(B, 'search.png');
    await B.click('.wp-panel .wp-gs-more');
    const all = await until(
      () => B.evaluate(() => document.querySelectorAll('.wp-panel .wp-gs .wp-gif-pick').length === 30),
      5000
    );
    ck('2 More: the next page after the first', !!all && !(await B.isVisible('.wp-panel .wp-gs-more')));
    await B.click('.wp-panel .wp-gs .wp-gif-pick[title="happy dance 3"]');
    const URL3 = 'https://static.klipy.com/ii/happy-dance-3/md.webp',
      inChat = p => until(async () => (await drawn(p, '.wp-msg--gif img.wp-gif'))[0], 8000);
    const chat = [await inChat(A), await inChat(B)];
    ck(
      '2 a click posts it: large in both chats',
      chat.every(x => x && x.url === URL3 && x.h >= 120 && x.h <= 160),
      chat
    );
    await shot(A, 'chat.png');
    await sleep(1200); // (history.json is written a second after the last change)
    await enter(A);
    const old = await inChat(A);
    ck('2 ...and in hers from the history', !!old && old.url === URL3, old);

    // 3. from the tray
    await B.bringToFront();
    await B.evaluate(() => document.querySelector('[data-wp="stickbtn"]').click());
    await B.click('.wp-stktray ' + OPEN);
    const s3 = await search(B, '.wp-stktray', 'cat');
    await until(async () => (await drawn(B, '.wp-stktray .wp-gs .wp-gif-pick img')).length >= 4, 8000);
    await shot(B, 'tray.png');
    const from = await B.locator('.wp-stktray .wp-gs .wp-gif-pick').nth(1).boundingBox();
    await B.mouse.move(from.x + 20, from.y + 20);
    await B.mouse.down();
    await B.mouse.move(300, 300, { steps: 5 });
    await B.mouse.up();
    const stuck = [];
    for (const p of pages) stuck.push(await until(async () => (await drawn(p, '.wp-stk .wp-stk-img'))[0], 8000));
    ck(
      '3 dragged from the tray: over the picture on both screens',
      s3.asks.length === 1 && stuck.every(x => x && x.url === 'https://static.klipy.com/ii/cat-2/md.webp'),
      stuck
    );
    await shot(A, 'sticker.png');

    // 4. the room's filter
    await A.bringToFront();
    await A.evaluate(() => window.__wpHost.openSettings('room'));
    await A.selectOption('.wp-ed-filter', 'high');
    const gone = await until(
      () =>
        B.evaluate(() =>
          /filter changed/.test(document.querySelector('.wp-stktray .wp-gs [role="status"]').textContent)
        ),
      8000
    );
    ck('4 she changes the filter: what he had found goes', !!gone);
    await A.locator('.wp-ed-filter').scrollIntoViewIfNeeded();
    await shot(A, 'settings.png');
    await A.evaluate(() => document.querySelector('#wp-settings-close').click());
    await shot(B, 'filter-changed.png');
    const s4 = await search(B, '.wp-stktray', 'cat');
    ck('4 his next search carries it', s4.asks.length === 1 && s4.asks[0].filter === 'high', s4.asks[0].filter);

    // 5. no answer
    mood = 'many';
    const many = await search(B, '.wp-stktray', 'many');
    mood = 'away';
    const away = await search(B, '.wp-stktray', 'away');
    mood = 'well';
    ck(
      '5 he is told why there are none',
      /used up its searches/.test(many.note) && /Can't reach KLIPY/.test(away.note),
      [many.note, away.note]
    );
    await shot(B, 'away.png');

    // 6. another key, while he is offline
    const before = sockets.length;
    line.B = false;
    await B.context().setOffline(true);
    for (const [ws, server] of sockets) {
      await ws.close({ code: 1001 }).catch(() => {});
      await server.close().catch(() => {});
    }
    await saveKey(KEYS[1]);
    const heardNothing = sockets.length === before;
    line.B = true;
    await B.context().setOffline(false);
    await B.bringToFront();
    // (the chat comes back a while after the page's socket: its own next try)
    const back = await until(() => B.evaluate(() => (window.__wpOverlayApp.state.ws || {}).readyState === 1), 20000);
    const s6 = await search(B, '.wp-stktray', 'dog');
    ck(
      '6 the key changed while he was offline: his next search uses the new one, and only that',
      heardNothing && !!back && s6.asks.length === 1 && s6.asks[0].key === KEYS[1],
      { back: !!back, keys: s6.asks.map(x => KEYS.indexOf(x.key) + 1) }
    );

    // 7. the keys are nowhere else
    const hasKey = s => KEYS.some(k => String(s).includes(k));
    const inPages = [];
    for (const p of pages)
      inPages.push(
        await p.evaluate(() =>
          [
            document.documentElement.outerHTML,
            JSON.stringify(localStorage),
            JSON.stringify(sessionStorage),
            document.cookie,
            ...Object.getOwnPropertyNames(window).map(k => {
              try {
                return typeof window[k] === 'string' ? window[k] : '';
              } catch (e) {
                return '';
              }
            }),
            ...Object.values(window.__wpOverlayApp)
              .concat(Object.values(window.__wpOverlayApp.state))
              .filter(x => typeof x === 'string')
          ].join('\n')
        )
      );
    ck(
      '7 in neither page nor its storage',
      inPages.every(s => s.length > 5000 && !hasKey(s))
    );
    ck(
      '7 in no chat frame, no request to this server, no console line',
      told.frames.length > 5 && told.requests.length > 20 && !hasKey(Object.values(told).flat().join('\n')),
      { frames: told.frames.length, requests: told.requests.length, console: told.console.length }
    );
    await enter(B); // (a page that goes sends what telemetry it still has)
    await sleep(1200);
    const files = fs
        .readdirSync(dir, { recursive: true })
        .filter(f => fs.statSync(path.join(dir, f)).isFile())
        .map(f => String(f)),
      holding = files.filter(f => hasKey(fs.readFileSync(path.join(dir, f), 'latin1')));
    ck(
      '7 in no file but config.json (the history, the log and the telemetry were read)',
      holding.join() === 'config.json' &&
        ['history.json', 'telemetry.jsonl', 'watchparty.log'].every(f => files.includes(f)) &&
        !hasKey(srvLog.join('')),
      { holding, files }
    );
    const all7 = asked.concat(pictures);
    ck(
      '7 KLIPY hears no name, no cookie and no page of this server',
      pictures.length > 20 &&
        all7.every(
          x =>
            !x.headers.referer && !x.headers.cookie && !/wp-(alice|bob)|gif search|8798.*room/.test(JSON.stringify(x))
        ),
      { searches: asked.length, pictures: pictures.length }
    );
    ck('7 no other request to KLIPY', !strays.length, strays);

    // 8. no key any more
    ck('8 (it was still there)', !!(await until(async () => (await offered()) === 'true,true', 8000)));
    await saveKey('');
    ck('8 cleared: gone from both pages', !!(await until(async () => (await offered()) === 'false,false', 8000)));
    const still = [await inChat(A), await inChat(B)];
    ck(
      '8 what was posted stays',
      still.every(x => x && x.url === URL3)
    );
    await shot(B, 'cleared.png');
  } catch (e) {
    ck('ran to the end', false, String((e && e.stack) || e).slice(0, 1500));
    if (SHOTS)
      for (const [i, c] of browser.contexts().entries())
        await c.pages()[0].screenshot({ path: path.join(SHOTS, 'failed-' + 'AB'[i] + '.png') });
  } finally {
    await browser.close();
    srv.kill('SIGKILL');
    await until(() => srv.exitCode !== null || srv.signalCode !== null, 5000); // (Windows deletes no folder a process still has open)
  }
  if (fails.length) console.log(srvLog.join('').slice(-1500));
  else fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails.length ? 'FAILED: ' + fails.length : 'E2E OK');
  process.exit(fails.length ? 1 : 0);
})();
