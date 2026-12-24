// End-to-end: the homepage's side panel and Settings (name and color for the chat) and the way to /admin, against the
// REAL watchparty server (:8798) and a REAL Jellyfin: the homepage's harness
// (tests/harness/render-test-room-home.html) stubs every server answer, and who is an administrator is
// Jellyfin's word. Two headless Chromes, signed in with Quick Connect as on the real page: wp-alice
// (a Jellyfin administrator) and wp-bob.
//   1. both homepages' side panels show the viewer's own name; only the administrator's has Server
//      settings, and that page opens with her own Jellyfin name and password; the guide (help.html) is
//      at the top of the page
//   2. a name typed in Settings is saved by the server and drawn from its answer; a color too; a dark
//      one comes back lifted; a reload shows the same (nothing is only this page's), still on Settings
//   3. a room open in another tab hears it: her next chat line there is under the new name; the
//      account picture uploaded on the homepage (a real PNG, placed and shrunk by the page) is on her chat
//      lines and her face in that room, on his screen, at once, and on his homepage's listing; Remove takes
//      it away again; the dock's ⚙ opens the room's Settings at the chat's part, which link to /admin for her, not for him
//   4. /admin, entered as Jellyfin's dashboard is: her Server settings link opens it (in the same tab) with the sign-in
//      this browser has (no prompt, nothing typed), a session that ran out is renewed unseen; his
//      browser gets the sign-in page, where an administrator's name and password open it; the shared
//      password opens nothing; signing out on the homepage ends her session there too; a browser
//      signed in nowhere uses Quick Connect from /admin's sign-in page and lands on the page it asked for
// Not in run-tests.sh: .github/workflows/e2e.yml runs it. It needs the throwaway Jellyfin's two accounts and no media:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh   (WP_SPTEST_URL for one somewhere else)
//   node tests/e2e_room/home_profile.js [screenshot-dir]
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
const SHOTS = process.argv[2] || ''; // a folder: home.png (her side panel open) and room-settings.png go there
const AUTH = 'MediaBrowser Client="wp-e2e", Device="approver", DeviceId="wp-e2e-approver", Version="1.0"';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fails = [];
const ck = (n, c, info) => {
  console.log((c ? 'ok   ' : 'FAIL ') + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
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
    await sleep(step || 200);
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
// the server's own word, asked as the page asks it
const wp = (pathq, token, body) =>
  fetch(WP + pathq, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Jellyfin-Token': token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  }).then(r => r.json());
const basic = (name, word) =>
  fetch(WP + '/admin', {
    headers: { Authorization: 'Basic ' + Buffer.from(name + ':' + word).toString('base64') }
  }).then(r => r.status);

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
// the homepage's "you": what the side panel (her name at its top, Server settings) and Settings show
const you = p =>
  p.evaluate(() => {
    const name = document.getElementById('wp-mename'),
      pop = document.getElementById('wp-you'),
      admin = document.getElementById('wp-nav-admin'),
      q = n => pop && pop.querySelector('[data-wp="' + n + '"]');
    if (!name || !pop || !q('setnick')) return null;
    const on = pop.querySelector('.wp-swatch[aria-pressed="true"]');
    return {
      panel: document.getElementById('wp-nav').classList.contains('wp-nav-in'),
      seen: name.getBoundingClientRect().width > 0 && getComputedStyle(name).visibility === 'visible',
      name: name.textContent,
      color: getComputedStyle(name).color,
      open: !document.getElementById('wp-settings').hidden,
      field: q('setnick').value,
      sees: q('setme').textContent,
      swatch: on ? on.getAttribute('data-hex') : null,
      admin: !admin.hidden,
      adminHref: admin.href,
      note: q('setmenote').hidden ? '' : q('setmenote').textContent
    };
  });
const rgb = hex => 'rgb(' + [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ') + ')';

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-homeprofile-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      jellyfinPublicUrl: JF,
      jellyfinServerUrl: JF,
      ffmpeg: '',
      emotePollMin: 1440,
      adminPassword: 'wp-shared-pw'
    })
  );
  await portsFree(8798);
  const srv = spawn(
    PY,
    [path.join(ROOT, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', '8798'],
    {
      stdio: ['ignore', 'ignore', 'pipe']
    }
  );
  const srvLog = [];
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({ executablePath: CHROME, headless: !process.env.HEADED });
  try {
    if (!(await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000)))
      throw new Error('the server did not start');
    const ta = await login('wp-alice'),
      tb = await login('wp-bob');
    const ctxA = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
      ctxB = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const A = await ctxA.newPage(),
      B = await ctxB.newPage();
    const roomsAnswers = { A: 0, B: 0 };
    for (const [n, p] of [
      ['A', A],
      ['B', B]
    ]) {
      p.on('pageerror', e => console.log('pageerror ' + n, String(e).slice(0, 200)));
      p.on('response', r => {
        if (/\/rooms\.json/.test(r.url()) && r.ok()) roomsAnswers[n]++;
      });
    }

    // 1. the homepage, signed in: your name, and for the administrator the way to /admin
    await signIn(A, ta, WP + '/');
    await signIn(B, tb, WP + '/');
    await A.click('#wp-navbtn'); // the side panel
    await B.click('#wp-navbtn');
    const a0 = await until(async () => {
      const s = await you(A);
      return s && s.panel && s.seen && s.name === 'wp-alice' ? s : null;
    }, 10000);
    ck("1 the administrator's side panel shows her account name", !!a0, a0 || (await you(A)));
    const b0 = await until(async () => {
      const s = await you(B);
      return s && s.panel && s.seen && s.name === 'wp-bob' ? s : null;
    }, 10000);
    ck("1 the viewer's shows his", !!b0, b0 || (await you(B)));
    const a1 = await until(async () => {
      const s = await you(A);
      return s && s.panel && s.admin ? s : null;
    }, 10000);
    ck(
      '1 her side panel has Server settings, to this server /admin',
      !!a1 && a1.adminHref === WP + '/admin',
      a1 || (await you(A))
    );
    // the guide (web/help.html): the ? at the top of the page, and the page it leads to is served
    const help = await A.evaluate(() => {
      const a = document.querySelector('.wp-home-top a[data-wp-help]');
      return a ? { href: a.href, shown: a.getBoundingClientRect().width > 0 } : null;
    });
    const helpPage = help ? await fetch(help.href).then(r => r.status + ' ' + r.headers.get('content-type')) : '';
    ck(
      '1 the guide is one click from the homepage (? at the top), and served',
      !!help && help.href === WP + '/help.html' && help.shown && /^200 text\/html/.test(helpPage),
      { help, helpPage }
    );
    if (SHOTS) {
      await sleep(400); // (the panel has slid in)
      await A.screenshot({ path: path.join(SHOTS, 'home.png') });
    }
    await until(() => roomsAnswers.B > 0, 10000);
    const b1 = await you(B);
    ck('1 his has no such link (the rooms answered ' + roomsAnswers.B + '×)', !!b1 && b1.panel && !b1.admin, b1);
    await A.click('#wp-nav-settings'); // Settings: the name and color
    await B.click('#wp-nav-settings');
    const onSettings = [await you(A), await you(B)].map(s => !!s && s.open && !s.panel);
    ck('1 Settings, from the panel: the name and color, the panel closed', onSettings[0] && onSettings[1], onSettings);
    const flags = [(await wp('/rooms.json', ta)).admin, (await wp('/rooms.json', tb)).admin];
    ck("1 /rooms.json: Jellyfin's word on each", flags[0] === true && flags[1] === false, flags);
    const opens = [await basic('wp-alice', PW), await basic('wp-bob', PW)];
    ck('1 /admin opens with her Jellyfin sign-in, not with his', opens[0] === 200 && opens[1] === 401, opens);

    // 2. a name and a color, saved by the server and drawn from its answer
    await A.fill('#wp-you [data-wp="setnick"]', '  Ally\u0007  ');
    await A.press('#wp-you [data-wp="setnick"]', 'Enter');
    const a2 = await until(async () => {
      const s = await you(A);
      return s && s.name === 'Ally' && s.sees === 'Ally' ? s : null;
    }, 8000);
    ck('2 a name: cleaned, and shown as everyone will see it', !!a2 && a2.field === 'Ally', a2 || (await you(A)));
    const p2 = await wp('/profile', ta);
    ck('2 the server has it, under her account', p2.user === 'wp-alice' && p2.nick === 'Ally', p2);
    await A.click('#wp-you .wp-swatch[data-hex="#1abc9c"]');
    const a3 = await until(async () => {
      const s = await you(A);
      return s && s.color === rgb('#1abc9c') && s.swatch === '#1abc9c' ? s : null;
    }, 8000);
    ck('2 a color: her name is drawn in it, its swatch is the one on', !!a3, a3 || (await you(A)));
    // any color (the browser's own picker): a dark one comes back lifted, and the page draws the answer
    await A.evaluate(() => {
      const own = document.querySelector('#wp-you [data-wp="setcolorown"]');
      own.value = '#000033';
      own.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const lifted = await until(async () => {
      const p = await wp('/profile', ta);
      return p.color && p.color !== '#1abc9c' ? p : null;
    }, 8000);
    ck('2 a dark color: the server keeps a lighter one', !!lifted && lifted.color !== '#000033', lifted);
    const a4 = await until(async () => {
      const s = await you(A);
      return lifted && s && s.color === rgb(lifted.color) ? s : null;
    }, 8000);
    ck('2 ...and the page shows that one, not the one picked', !!a4, a4 || (await you(A)));
    await A.click('#wp-you [data-wp="setcolor0"]');
    const a5 = await until(async () => {
      const s = await you(A);
      return (await wp('/profile', ta)).color === '' && s.color === a0.color ? s : null;
    }, 8000);
    ck('2 Default color: none kept, the hue of her account name again', !!a5, a5 || (await you(A)));
    await A.click('#wp-you .wp-swatch[data-hex="#ff9f40"]');
    await until(async () => (await wp('/profile', ta)).color === '#ff9f40', 8000);
    await A.reload();
    const a6 = await until(async () => {
      const s = await you(A);
      return s && s.name === 'Ally' && s.color === rgb('#ff9f40') ? s : null;
    }, 10000);
    ck('2 after a reload: the same name and color (the server holds them)', !!a6, a6 || (await you(A)));
    ck('2 ...and still on Settings', !!a6 && a6.open, a6);
    const b2 = await you(B);
    ck("2 the viewer's own are untouched", !!b2 && b2.name === 'wp-bob', b2);

    // 3. a room open in another tab hears it
    const made = await wp('/rooms', ta, { name: 'profile check', shows: [] });
    const A2 = await ctxA.newPage(),
      B2 = await ctxB.newPage();
    A2.on('pageerror', e => console.log('pageerror A2', String(e).slice(0, 200)));
    await A2.goto(WP + '/room/' + made.id);
    await B2.goto(WP + '/room/' + made.id);
    const inRoom = p => until(() => p.evaluate(() => !!document.querySelector('.wp-panel [data-wp="input"]')), 15000);
    ck('3 both are in a room, its chat up', (await inRoom(A2)) && (await inRoom(B2)), made);
    const say = (p, text) =>
      p.evaluate(t => {
        const ta = document.querySelector('.wp-panel [data-wp="input"]');
        ta.value = t;
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }, text);
    const chat = p =>
      p.evaluate(() => {
        const b = document.querySelector('.wp-panel [data-wp="msgs"]');
        return b ? b.innerText : '';
      });
    await say(A2, 'first line');
    const first = await until(async () => (/first line/.test(await chat(B2)) ? await chat(B2) : null), 8000);
    ck('3 her line in the room is under the name from the homepage', !!first && /Ally/.test(first), first);
    await A.bringToFront(); // (still on Settings)
    await A.fill('#wp-you [data-wp="setnick"]', 'Alice the Second');
    await A.press('#wp-you [data-wp="setnick"]', 'Enter');
    await until(async () => (await wp('/profile', ta)).nick === 'Alice the Second', 8000);
    await say(A2, 'second line');
    const second = await until(async () => (/second line/.test(await chat(B2)) ? await chat(B2) : null), 8000);
    ck(
      '3 renamed on the homepage: her next line in the open room is under the new name',
      !!second && /Alice the Second[\s\S]*second line/.test(second),
      second
    );
    // her account picture: a PNG as a phone would give it (wide, bigger than what is kept), from the homepage
    const png = await A.evaluate(() => {
      const c = document.createElement('canvas'),
        g = c.getContext('2d');
      c.width = 3000;
      c.height = 2000;
      g.fillStyle = '#2f7f86';
      g.fillRect(0, 0, 3000, 2000);
      g.fillStyle = '#f2c9a1';
      g.beginPath();
      g.arc(1500, 800, 420, 0, 7);
      g.fill();
      g.fillStyle = '#d9573f';
      g.beginPath();
      g.ellipse(1500, 1900, 800, 620, 0, 0, 7);
      g.fill();
      return c.toDataURL('image/png').split(',')[1];
    });
    await A.bringToFront();
    await A.setInputFiles('#wp-you [data-wp="setpicfile"]', {
      name: 'me.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64')
    });
    await A.waitForSelector('#wp-you [data-wp="setpicbox"]:not([hidden])', { timeout: 10000 });
    // dragged with the mouse, as a person would: the picture follows, so its middle is no longer the middle
    const px = () =>
      A.evaluate(() => [
        ...document.querySelector('[data-wp="setpiccanvas"]').getContext('2d').getImageData(128, 100, 1, 1).data
      ]);
    const mid = await px();
    const circle = await A.locator('[data-wp="setpiccanvas"]').boundingBox();
    const drag = async dx => {
      await A.mouse.move(circle.x + 80, circle.y + 80);
      await A.mouse.down();
      await A.mouse.move(circle.x + 80 + dx, circle.y + 80, { steps: 4 });
      await A.mouse.up();
    };
    await drag(60);
    const moved = await px();
    await drag(-35); // (it stopped at its edge on the way there: 40 of the 60 px)
    ck('3 a picture picked: placed by dragging it', String(mid) !== String(moved), { mid, moved });
    if (SHOTS) await A.screenshot({ path: path.join(SHOTS, 'picture-place.png') });
    await A.click('#wp-you [data-wp="setpicsave"]');
    const withPic = await until(async () => {
      const p = await wp('/profile', ta);
      return p.pic ? p : null;
    }, 8000);
    const file = withPic ? await fetch(WP + '/pictures/' + withPic.pic + '.jpg') : null,
      bytes = file ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0);
    ck(
      '3 ...kept by the server as a small JPEG, the old name and color with it',
      !!file && file.ok && bytes[0] === 0xff && bytes.length < 60000 && withPic.nick === 'Alice the Second',
      { withPic, bytes: bytes.length }
    );
    // (naturalWidth: the picture really loaded; one that can't is taken out)
    const loaded = (p, sel) =>
      p.evaluate(
        s =>
          [...document.querySelectorAll(s)]
            .filter(i => i.naturalWidth === 256)
            .map(i => i.src.split('/').pop().replace('.jpg', '')),
        sel
      );
    const picSeen = withPic
      ? await until(async () => {
          const rows = await loaded(B2, '.wp-panel .wp-user-pic'),
            here = await loaded(B2, '.wp-info-face .wp-face-pic'),
            own = await loaded(A, '#wp-meface img, #wp-you [data-wp="setpic"] img');
          return rows.length &&
            here.length === 1 &&
            own.length === 2 &&
            rows.concat(here, own).every(x => x === withPic.pic)
            ? { rows, here, own }
            : null;
        }, 8000)
      : null;
    ck('3 ...on her chat lines and her face in the room, on his screen, with no reload', !!picSeen, picSeen);
    await B.reload(); // (his homepage: the listing; its own poll is 15 s)
    await B.evaluate(() => (location.hash = ''));
    const listed = await until(async () => (await loaded(B, '.wp-card-face .wp-face-pic')).length, 10000);
    ck("3 ...and on his homepage's listing of the room", listed >= 1, listed);
    if (SHOTS) {
      await B.bringToFront();
      await sleep(700);
      await B.screenshot({ path: path.join(SHOTS, 'picture-home.png') });
      await B2.bringToFront();
      await B2.click('.wp-dock .wp-btn'); // (the chat, with her lines in it)
      await sleep(400);
      await B2.screenshot({ path: path.join(SHOTS, 'picture-room.png') });
      await A.bringToFront();
      await A.screenshot({ path: path.join(SHOTS, 'picture-settings.png') });
    }
    await A.bringToFront();
    await A.click('#wp-you [data-wp="setpic0"]');
    const gone = await until(
      async () =>
        !(await wp('/profile', ta)).pic &&
        (await B2.evaluate(() => !document.querySelector('.wp-user-pic, .wp-face-pic'))),
      8000
    );
    const left = withPic ? (await fetch(WP + '/pictures/' + withPic.pic + '.jpg', { cache: 'no-store' })).status : 0;
    ck('3 Remove: gone from the room and from the server', gone && left === 404, { gone, left });
    // the room's Settings, from the dock's ⚙ (at its Chat, the overlay's parts in the sheet): the way to
    // /admin for her, none for him; the guide is the room's ? at the top
    const serverSec = async (p, shot) => {
      await p.bringToFront();
      await p.evaluate(() => document.querySelector('[data-wp="settings"]').click());
      await until(
        () =>
          p.evaluate(() => !document.getElementById('wp-settings').hidden && !!document.getElementById('wp-set-chat')),
        5000
      );
      await sleep(1500); // (the room asks /rooms.json once)
      const got = await p.evaluate(() => {
        const sec = document.getElementById('wp-set-server'),
          chat = document.getElementById('wp-set-chat'),
          help = document.querySelector('#wp-top [data-wp-help]');
        return {
          atChat:
            chat.getBoundingClientRect().height > 0 &&
            [].filter.call(document.querySelectorAll('.wp-set-part'), x => x.getBoundingClientRect().height > 0)
              .length === 1,
          shown: !sec.hidden,
          href: document.getElementById('wp-set-admin').href,
          you:
            !chat.querySelector('[data-wp="setnick"]') && document.querySelectorAll('[data-wp="setnick"]').length === 1,
          help: help && help.getBoundingClientRect().width > 0 ? help.href : ''
        };
      });
      if (SHOTS && shot) await p.screenshot({ path: path.join(SHOTS, shot) });
      await p.keyboard.press('Escape');
      return got;
    };
    const sa = await serverSec(A2, 'room-settings.png'),
      sb = await serverSec(B2);
    ck("3 the dock's ⚙ opens the room's Settings at the chat's part", sa.atChat && sb.atChat, [sa, sb]);
    ck("3 ...with one name field in it (Settings > You), none of the chat's own", sa.you && sb.you, [sa.you, sb.you]);
    ck("3 the room's Settings link to /admin for her", sa.shown && sa.href === WP + '/admin', sa);
    ck('3 ...and not for him', !sb.shown, sb);
    ck('3 both have the guide at the top of the room', sa.help === WP + '/help.html' && sb.help === WP + '/help.html', [
      sa.help,
      sb.help
    ]);

    // 4. /admin with the sign-in the browser already has
    const seen = []; // every answer about /admin, in both browsers
    for (const [n, c] of [
      ['A', ctxA],
      ['B', ctxB]
    ])
      c.on('response', r => {
        const u = new URL(r.url());
        if (u.origin === WP && /^\/admin/.test(u.pathname))
          seen.push({
            who: n,
            what: r.request().method() + ' ' + u.pathname,
            status: r.status(),
            prompt: r.headers()['www-authenticate'] || ''
          });
      });
    const answers = (who, what) => seen.filter(x => x.who === who && x.what === what).map(x => x.status);
    await A.bringToFront();
    await A.goto(WP + '/');
    await A.click('#wp-navbtn');
    await A.waitForSelector('#wp-nav-admin:not([hidden])', { timeout: 10000 });
    const tabs = ctxA.pages().length;
    await Promise.all([A.waitForURL(WP + '/admin', { timeout: 15000 }), A.click('#wp-nav-admin')]);
    ck('4 Server settings opens in this tab, not a new one', ctxA.pages().length === tabs, ctxA.pages().length - tabs);
    const adminA = A; // (the homepage's tab is /admin now)
    const inA = await adminA.waitForSelector('#adminForm', { state: 'attached', timeout: 15000 }).then(
      () => true,
      () => false
    );
    ck('4 her Server settings link opens /admin: one click, nothing typed', inA && adminA.url() === WP + '/admin', {
      url: adminA.url(),
      seen: seen.filter(x => x.who === 'A')
    });
    ck(
      '4 ...by the sign-in page handing over her Jellyfin sign-in (401, a session, 200)',
      JSON.stringify(answers('A', 'GET /admin')) === '[401,200]' &&
        JSON.stringify(answers('A', 'POST /admin/session')) === '[200]',
      seen.filter(x => x.who === 'A')
    );
    const jarA = (await ctxA.cookies(WP + '/admin')).find(c => c.name === 'wp_admin');
    ck(
      '4 the session is a cookie no script reads and no other site sends, gone with the browser',
      !!jarA && jarA.httpOnly && jarA.sameSite === 'Strict' && jarA.path === '/admin' && jarA.expires === -1,
      jarA && { httpOnly: jarA.httpOnly, sameSite: jarA.sameSite, path: jarA.path, expires: jarA.expires }
    );
    await adminA.reload();
    const stillA = await adminA.waitForSelector('#adminForm', { state: 'attached', timeout: 10000 }).then(
      () => true,
      () => false
    );
    ck(
      '4 a reload stays in on the session (nothing asked again)',
      stillA && answers('A', 'POST /admin/session').length === 1 && answers('A', 'GET /admin').slice(-1)[0] === 200,
      seen.filter(x => x.who === 'A')
    );
    if (SHOTS) await adminA.screenshot({ path: path.join(SHOTS, 'admin.png') });
    // the session gone (it ran out, the server restarted): the page's next request opens another, unseen
    await ctxA.clearCookies({ name: 'wp_admin' });
    const renewed = await adminA.evaluate(() =>
      window.__wpAdminFetch(location.pathname + '/calls.json', { cache: 'no-store' }).then(r => r.status)
    );
    ck(
      '4 a session that ran out is renewed by the page with her sign-in, and the request answered',
      renewed === 200 && JSON.stringify(answers('A', 'GET /admin/calls.json').slice(-2)) === '[401,200]',
      { renewed, seen: seen.filter(x => x.who === 'A').slice(-4) }
    );

    // his browser: signed in to the site, and no administrator
    await B.bringToFront();
    await B.goto(WP + '/admin');
    const askB = await until(
      () =>
        B.evaluate(() => {
          const f = document.getElementById('signin');
          return f && !f.hidden ? document.getElementById('note').textContent : null;
        }),
      10000
    );
    ck(
      "4 his browser gets the sign-in page, told his account isn't an administrator",
      /isn't an administrator/.test(askB || ''),
      askB
    );
    ck(
      '4 ...his Jellyfin sign-in was refused, and nothing of the settings was sent',
      JSON.stringify(answers('B', 'POST /admin/session')) === '[403]' &&
        (await B.evaluate(
          () => !document.getElementById('adminForm') && !/jellyfinPublicUrl/.test(document.documentElement.innerHTML)
        )),
      seen.filter(x => x.who === 'B')
    );
    if (SHOTS) await B.screenshot({ path: path.join(SHOTS, 'admin-signin.png') });
    await B.fill('#name', 'wp-bob');
    await B.fill('#password', PW);
    await B.click('#go');
    const noB = await until(
      () =>
        B.evaluate(() =>
          document.getElementById('note').className === 'note bad' ? document.getElementById('note').textContent : null
        ),
      10000
    );
    ck(
      '4 his own name and password open nothing',
      /isn't a Jellyfin administrator's name and password/.test(noB || ''),
      noB
    );
    await B.fill('#name', 'wp-alice');
    await B.fill('#password', PW);
    await B.click('#go');
    const inB = await B.waitForSelector('#adminForm', { state: 'attached', timeout: 15000 }).then(
      () => true,
      () => false
    );
    ck("4 an administrator's name and password typed there open it", inB, seen.filter(x => x.who === 'B').slice(-4));
    // a link on another site (the chat on Jellyfin's pages) arrives without the cookie: the sign-in
    // page finds the session this browser holds, and goes in on the page the link named
    await ctxB.route('http://localhost:8797/elsewhere', route =>
      route.fulfill({ contentType: 'text/html', body: '<a id="l" href="' + WP + '/admin#rooms">Server settings</a>' })
    );
    const X = await ctxB.newPage(),
      mark = seen.length;
    await X.goto('http://localhost:8797/elsewhere');
    await X.click('#l');
    const viaLink = await until(
      () =>
        X.evaluate(() => {
          const p = document.getElementById('page-rooms');
          return !!document.getElementById('adminForm') && !!p && !p.hidden ? location.pathname + location.hash : null;
        }),
      15000
    );
    const linkSeen = seen.slice(mark).filter(x => x.who === 'B' && !/calls\.json|\.(css|js)$/.test(x.what));
    ck(
      "4 a link from another site: in on the session the browser holds (its cookie didn't come with the link)",
      viaLink === '/admin#rooms' &&
        JSON.stringify(linkSeen.map(x => x.what + ' ' + x.status)) ===
          JSON.stringify(['GET /admin 401', 'GET /admin/session 200', 'GET /admin 200']),
      { viaLink, linkSeen }
    );
    await X.close();
    ck(
      "4 no answer ever raised the browser's own password prompt",
      seen.length > 8 && seen.every(x => !x.prompt),
      seen.filter(x => x.prompt)
    );
    const shared = await basic('admin', 'wp-shared-pw');
    ck('4 the shared password opens nothing while Jellyfin is asked', shared === 401, shared);

    // signing out on the homepage ends her session at /admin too
    const live = () =>
      adminA.evaluate(() => fetch(location.pathname + '/session', { cache: 'no-store' }).then(r => r.status));
    const before = await live();
    const homeA = await ctxA.newPage(); // (the homepage again, beside /admin)
    homeA.on('pageerror', e => console.log('pageerror home A', String(e).slice(0, 200)));
    await homeA.goto(WP + '/');
    await homeA.click('#wp-navbtn');
    await homeA.click('#wp-home-signout');
    const after = await until(async () => ((await live()) === 401 ? 401 : null), 10000, 300);
    ck('4 signing out on the homepage ends the session at /admin', before === 200 && after === 401, { before, after });
    await adminA.reload();
    const outA = await until(
      () =>
        adminA.evaluate(() => {
          const f = document.getElementById('signin');
          return !!f && !f.hidden && !document.getElementById('adminForm');
        }),
      10000
    );
    ck('4 ...and /admin asks her to sign in again', !!outA);

    // a browser signed in nowhere, at /admin#calls: Use Quick Connect (the home page's sign-in), and back
    const ctxC = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
      C = await ctxC.newPage();
    C.on('pageerror', e => console.log('pageerror C', String(e).slice(0, 200)));
    await C.goto(WP + '/admin#calls');
    const offered = await until(
      () =>
        C.evaluate(() => {
          const f = document.getElementById('signin'),
            q = document.getElementById('qc');
          return f && !f.hidden
            ? { qc: !q.hidden && q.textContent, note: document.getElementById('note').textContent }
            : null;
        }),
      10000
    );
    ck(
      '4 signed in nowhere: the sign-in page, with Use Quick Connect under the form',
      !!offered && offered.qc === 'Use Quick Connect' && offered.note === '',
      offered
    );
    if (SHOTS) await C.screenshot({ path: path.join(SHOTS, 'admin-signin-fresh.png') });
    await C.click('#qc');
    const codeC = await until(
      () =>
        C.evaluate(() => {
          const c = document.getElementById('wp-code');
          return c && /^\d{6}$/.test(c.textContent) ? c.textContent : null;
        }),
      20000
    );
    ck("4 it is the home page's Quick Connect sign-in", !!codeC && new URL(C.url()).pathname === '/', C.url());
    await jf('/QuickConnect/Authorize?code=' + codeC, ta, { method: 'POST' });
    const backC = await until(
      () =>
        C.evaluate(() => {
          const p = document.getElementById('page-calls');
          return !!document.getElementById('adminForm') && !!p && !p.hidden ? location.pathname + location.hash : null;
        }),
      20000
    );
    ck(
      '4 the code approved: the tab is back at /admin, in, on the page it asked for',
      backC === '/admin#calls',
      backC || C.url()
    );
    ck(
      '4 ...and signed in on the site too (the one sign-in)',
      await C.evaluate(() => !!(JSON.parse(localStorage.getItem('wp_room_auth') || 'null') || {}).token)
    );
    await ctxC.close();
  } catch (e) {
    fails.push('crashed: ' + e.message);
    console.log('FAIL crashed', e.stack || e, '\n' + srvLog.join('').split('\n').slice(-15).join('\n'));
  } finally {
    await browser.close();
    await new Promise(done => {
      srv.once('exit', done); // (it saves its state on the way out: the folder goes after that)
      srv.kill();
    });
    // (on Windows the venv's python.exe only starts the real one, which holds the log a moment longer)
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
  console.log(fails.length ? fails.length + ' FAILED: ' + fails.join('; ') : 'homepage profile: all ok');
  process.exit(fails.length ? 1 : 0);
})();
