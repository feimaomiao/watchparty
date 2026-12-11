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
//      chat's Settings link to /admin for her, not for him
// Manual, not in run-tests.sh. It needs the throwaway Jellyfin's two accounts and no media:
//   bash tests/e2e_syncplay/throwaway_jellyfin.sh   (WP_SPTEST_URL for one somewhere else)
//   node tests/e2e_room/home_profile.js [screenshot-dir]
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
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
      panel: document.getElementById('wp-home').classList.contains('wp-nav-open'),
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
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ jellyfinPublicUrl: JF }));
  const srv = spawn(PY, [path.join(ROOT, 'watchparty_server.py')], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: Object.assign({}, process.env, {
      WATCHPARTY_PORT: '8798',
      WATCHPARTY_CONFIG: path.join(dir, 'config.json'),
      WATCHPARTY_JELLYFIN_URL: JF,
      WATCHPARTY_ADMIN_PASSWORD: '', // (/admin by a Jellyfin administrator's sign-in only)
      WATCHPARTY_NET_SAMPLER: 'off',
      WATCHPARTY_FFMPEG: 'none',
      WATCHPARTY_EMOTE_POLL_SEC: '999999'
    })
  });
  const srvLog = [];
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({ channel: 'chrome', headless: !process.env.HEADED });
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
    // the chat's Settings: the guide for both; the way to /admin for her, none for him
    const serverSec = async (p, shot) => {
      await p.bringToFront();
      await p.evaluate(() => document.querySelector('[data-wp="settings"]').click());
      await until(() => p.evaluate(() => !!document.querySelector('[data-wp="setadminsec"]')), 5000);
      await sleep(1500); // (the room asks /rooms.json once, the first time Settings open)
      const got = await p.evaluate(() => {
        const sec = document.querySelector('[data-wp="setadminsec"]'),
          help = document.querySelector('[data-wp="sethelp"]');
        if (help) help.scrollIntoView(); // (the panel's last rows)
        return {
          shown: !!sec && sec.style.display !== 'none',
          href: sec ? sec.querySelector('a').href : '',
          help: help && help.getBoundingClientRect().width > 0 ? help.href : ''
        };
      });
      if (SHOTS && shot) await p.screenshot({ path: path.join(SHOTS, shot) });
      return got;
    };
    const sa = await serverSec(A2, 'room-settings.png'),
      sb = await serverSec(B2);
    ck("3 the room chat's Settings link to /admin for her", sa.shown && sa.href === WP + '/admin', sa);
    ck('3 ...and not for him', !sb.shown, sb);
    ck('3 both have How it works, to the guide', sa.help === WP + '/help.html' && sb.help === WP + '/help.html', [
      sa.help,
      sb.help
    ]);
  } catch (e) {
    fails.push('crashed: ' + e.message);
    console.log('FAIL crashed', e.stack || e, '\n' + srvLog.join('').split('\n').slice(-15).join('\n'));
  } finally {
    await browser.close();
    await new Promise(done => {
      srv.once('exit', done); // (it saves its state on the way out: the folder goes after that)
      srv.kill();
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(fails.length ? fails.length + ' FAILED: ' + fails.join('; ') : 'homepage profile: all ok');
  process.exit(fails.length ? 1 : 0);
})();
