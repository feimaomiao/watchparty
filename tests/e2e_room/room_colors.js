// End-to-end: a room's colors, against the REAL watchparty server and a REAL Jellyfin sign-in (the
// harness, tests/harness/render-test-room-home.html, has no room page and no server). Two headless Chromes,
// signed in with Quick Connect as on the real page: wp-alice and wp-bob.
//   1. the homepage is drawn in its one room's colors (none: amber). New room there takes a color no room has,
//      the page shows it, and Cancel puts it back
//   2. she makes the room: it opens in that color, amber never drawn on the way; so it does for him
//   3. in Settings, This room, she picks another: his page changes at once, without a reload, his chat too,
//      and one pop-up says who did it, on his page only
//   4. he drags a background: on his page only. She picks an accent meanwhile: his drag stays, and once he
//      closes the picker both pages have both
//   5. a reload keeps the colors, amber never drawn on the way
//   6. light mode, his own: Settings, Appearance; the page is light, the picture, the dock and her page stay dark, in
//      the room's colors; a reload is light from its first frame on, so are the homepage and the guide; and it
//      follows the device when told to
//   7. signed out, the same address asks to sign in, in amber
// Manual, not in run-tests.sh. It needs the throwaway Jellyfin's two accounts and no media:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh   (WP_SPTEST_URL for one somewhere else)
//   node tests/e2e_room/room_colors.js [screenshot-dir]
const { chromium } = require('../toolchain').playwright;
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { PY, CHROME, freePort } = require('../toolchain');
const { JF } = require('../e2e_jellyfin/instance');
const PORT = freePort(),
  WP = 'http://127.0.0.1:' + PORT;
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test'; // the throwaway's own test accounts
const SHOTS = process.argv[2] || ''; // a folder: home.png, newroom.png, settings.png… go there
const AUTH = 'MediaBrowser Client="wp-e2e", Device="approver", DeviceId="wp-e2e-approver", Version="1.0"';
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

// What a page is drawn in, from its first line on: every accent <html> is given, and every one a frame was
// painted with once the body has something to see
function watchColors() {
  const seen = (window.__accents = []),
    modes = (window.__modes = []);
  const note = () => {
    const now = getComputedStyle(document.documentElement),
      c = now.getPropertyValue('--wp-accent-rgb').trim(),
      mode = now.getPropertyValue('--wp-scheme').trim();
    const something = document.body && document.body.innerText && document.body.innerText.trim();
    if (c && something && seen[seen.length - 1] !== c) seen.push(c);
    if (mode && something && modes[modes.length - 1] !== mode) modes.push(mode);
    requestAnimationFrame(note);
  };
  requestAnimationFrame(note);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-roomcolors-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ jellyfinPublicUrl: JF, jellyfinServerUrl: JF, ffmpeg: '', sevenTv: { enabled: false } })
  );
  const srvLog = [];
  const srv = spawn(
    PY,
    [path.join(ROOT, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', String(PORT)],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({ executablePath: CHROME, headless: !process.env.HEADED });
  try {
    if (!(await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000)))
      throw new Error('the server did not start');
    const [ta, tb] = [await login('wp-alice'), await login('wp-bob')];
    const pages = [];
    for (const n of ['A', 'B']) {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
        p = await ctx.newPage();
      p.setDefaultTimeout(10000);
      p.on('pageerror', e => ck('no error on page ' + n, false, String(e).slice(0, 200)));
      await p.addInitScript(watchColors);
      pages.push(p);
    }
    const [A, B] = pages;
    const AMBER = '255, 180, 84',
      BLUE = '147, 181, 255',
      ROSE = '247, 161, 207',
      LEMON = '238, 219, 108';
    const accent = p =>
      p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--wp-accent-rgb').trim());
    const back = p => p.evaluate(() => getComputedStyle(document.body).getPropertyValue('--wp-base-rgb').trim());
    const turns = (p, c) => until(async () => (await accent(p)) === c, 5000);
    // (what a page is drawn in, once it has drawn a frame: right after a load it may not have)
    const drawn = p => p.waitForFunction(() => window.__accents.length && window.__modes.length);
    const accents = p => drawn(p).then(() => p.evaluate(() => window.__accents));
    const cards = () =>
      fetch(WP + '/rooms.json', { headers: { 'X-Jellyfin-Token': ta } })
        .then(r => r.json())
        .then(r => r.rooms);
    const shot = async (p, name) => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await p.bringToFront();
      await sleep(500); // (fades and slides done)
      await p.screenshot({ path: path.join(SHOTS, name) });
    };

    // 1. the homepage, and New room's own pick
    await signIn(A, ta, WP + '/');
    ck('1 the sign-in and an empty homepage: amber', (await accents(A)).join('; ') === AMBER, await accents(A));
    await fetch(WP + '/rooms', {
      method: 'POST',
      headers: { 'X-Jellyfin-Token': ta },
      body: JSON.stringify({ name: 'Plain room', shows: [] })
    });
    await A.goto(WP + '/');
    await A.waitForSelector('.wp-hero-title:has-text("Plain room")');
    ck('1 a room nobody picked colors for: amber', (await accent(A)) === AMBER);
    await A.click('#wp-newroom');
    ck('1 New room: a color no room has, on the page', await turns(A, BLUE), await accent(A));
    await A.click('#wp-editor .wp-ed-more > summary');
    await shot(A, 'newroom.png');
    await A.click('#wp-editor .wp-ed-foot button:not(.wp-primary)');
    ck('1 Cancel puts it back', await turns(A, AMBER), await accent(A));

    // 2. the room opens in it
    await A.click('#wp-newroom');
    await A.fill('#wp-editor .wp-ed-name', 'Color check');
    await A.click('#wp-editor .wp-ed-foot .wp-primary');
    await A.waitForURL(/\/room\//);
    const url = A.url();
    const inRoom = p =>
      p.waitForFunction(() => window.__wpRoomApp && window.__wpRoomApp.joined, null, { timeout: 15000 });
    await inRoom(A);
    await sleep(500);
    ck('2 her new room opens in its color, never amber', (await accents(A)).join('; ') === BLUE, await accents(A));
    const card = (await cards()).find(c => c.name === 'Color check');
    ck('2 the server has it', !!card && JSON.stringify(card.theme) === '{"accent":"#93b5ff"}', card && card.theme);
    await signIn(B, tb, url);
    await inRoom(B);
    ck('2 he comes in: amber to sign in, then the room’s', await turns(B, BLUE), await accents(B));

    // 3. a pick in Settings, live
    for (const p of pages) {
      await p.waitForSelector('.wp-dock .wp-btn', { timeout: 15000 });
      if (!(await p.evaluate(() => document.body.classList.contains('wp-chat-docked'))))
        await p.click('.wp-dock .wp-btn');
      await p.waitForSelector('.wp-panel [data-wp="input"]', { state: 'visible', timeout: 8000 });
      await p.evaluate(() => {
        window.__same = 1; // (gone after a reload)
        window.__said = [];
        new MutationObserver(() => {
          const t = document.body.innerText.match(/\S+ changed the room's colors/g);
          if (t) window.__said.push(...t);
        }).observe(document.body, { childList: true, subtree: true, characterData: true });
      });
    }
    const settings = p => p.evaluate(() => window.__wpHost.openSettings('room'));
    await settings(A);
    await A.click('#wp-roomcolors .wp-swatch[title="Rose"]');
    ck('3 her page: at once', (await accent(A)) === ROSE, await accent(A));
    ck('3 his page: by itself', await turns(B, ROSE), await accent(B));
    const chat = await B.evaluate(() =>
      getComputedStyle(document.querySelector('.wp-panel')).getPropertyValue('--wp-accent')
    );
    ck(
      '3 ...without a reload, his chat too',
      (await B.evaluate(() => window.__same)) === 1 && chat.includes(ROSE),
      chat
    );
    const said = await until(async () => (await B.evaluate(() => window.__said))[0], 6000);
    ck('3 a pop-up says who', said === "wp-alice changed the room's colors", said);
    ck('3 ...not on her own page', !(await A.evaluate(() => window.__said.length)));
    await shot(A, 'settings.png');
    await shot(B, 'room.png');

    // 4. his drag, her pick meanwhile
    await settings(B);
    const drag = hex =>
      B.evaluate(v => {
        const i = document.querySelector('#wp-roomcolors .wp-swatch-bg input');
        i.focus();
        i.value = v;
        i.dispatchEvent(new Event('input', { bubbles: true }));
      }, hex);
    const [hers0, his0] = [await back(A), await back(B)];
    await drag('#103050');
    const his1 = await back(B);
    await sleep(500);
    ck('4 a drag: on his page only', his1 !== his0 && (await back(A)) === hers0, [his0, his1]);
    await A.click('#wp-roomcolors .wp-swatch[title="Lemon"]');
    ck(
      '4 her accent comes in under it, his drag stays',
      (await turns(B, LEMON)) && (await back(B)) === his1,
      await back(B)
    );
    await B.evaluate(() =>
      document.querySelector('#wp-roomcolors .wp-swatch-bg input').dispatchEvent(new Event('change', { bubbles: true }))
    );
    const both = await until(async () => (await back(A)) === his1 && (await accent(A)) === LEMON, 5000);
    ck('4 the picker closed: both have both', both && (await accent(B)) === LEMON && (await back(B)) === his1);
    await shot(B, 'background.png');

    // 5. a reload
    await B.reload();
    await inRoom(B);
    await sleep(500);
    ck(
      '5 a reload keeps them, never amber',
      (await accents(B)).join('; ') === LEMON && (await back(B)) === his1,
      await accents(B)
    );
    await B.goto(WP + '/');
    await B.waitForSelector('.wp-hero-title:has-text("Color check")');
    ck('5 the homepage: the featured room’s', (await turns(B, LEMON)) && (await back(B)) === his1, await accent(B));
    await shot(B, 'home.png');

    // 6. light mode
    // what an area is drawn on, light or dark, by the text color it gives what is in it
    const areas = p =>
      p.evaluate(() =>
        Object.fromEntries(
          Object.entries({
            header: '#wp-top',
            bar: '#wp-bar',
            chat: '.wp-panel',
            picture: '#wp-stage',
            dock: '.wp-dock'
          }).map(([k, sel]) => {
            const [r, g, b] = getComputedStyle(document.querySelector(sel))
              .color.match(/[\d.]+/g)
              .map(Number);
            return [k, r + g + b < 384 ? 'light' : 'dark'];
          })
        )
      );
    const LIGHT = JSON.stringify({ header: 'light', bar: 'light', chat: 'light', picture: 'dark', dock: 'dark' }),
      DARK = LIGHT.replace(/light/g, 'dark');
    const shows = async p => JSON.stringify(await areas(p));
    const modes = p => drawn(p).then(() => p.evaluate(() => window.__modes.join('; ')));
    const lights = p => until(async () => /light$/.test(await modes(p)), 5000);
    const chatOn = p => p.waitForSelector('.wp-panel [data-wp="input"]', { state: 'visible', timeout: 15000 });
    await B.goto(url);
    await inRoom(B);
    await chatOn(B);
    ck('6 no choice: dark', (await shows(B)) === DARK, await areas(B));
    await B.evaluate(() => window.__wpHost.openSettings('appearance'));
    await B.click('#wp-mode [data-mode="light"]');
    ck('6 Light: his page, but for the picture and the dock', (await shows(B)) === LIGHT, await areas(B));
    ck('6 ...not hers', (await shows(A)) === DARK, await areas(A));
    await shot(B, 'light-settings.png');
    const wants = await B.evaluate(() => window.__wpRoomApp.themeColors(window.__wpRoomApp.roomMeta.theme).light);
    await B.reload();
    await inRoom(B);
    await chatOn(B);
    await sleep(500);
    ck(
      '6 a reload: light from the first frame, in the room’s colors',
      (await modes(B)) === 'light' && (await accents(B)).join('; ') === wants.accent && (await back(B)) === wants.base,
      [await modes(B), await accents(B), wants]
    );
    await B.click('#wp-settings-close'); // (a reload keeps Settings open, and closes the chat)
    await B.click('.wp-dock .wp-btn');
    await A.click('#wp-settings-close');
    for (const [p, text] of [
      [A, 'Dark here.'],
      [B, 'Light here.']
    ]) {
      await p.fill('.wp-panel [data-wp="input"]', text);
      await p.press('.wp-panel [data-wp="input"]', 'Enter');
      await B.waitForSelector('.wp-panel .wp-msg:has-text("' + text + '")');
    }
    await shot(B, 'light-room.png');
    await B.goto(WP + '/');
    await B.waitForSelector('.wp-hero-title:has-text("Color check")');
    ck('6 the homepage: light', (await lights(B)) && (await modes(B)) === 'light', await modes(B));
    await shot(B, 'light-home.png');
    await B.click('#wp-newroom');
    await B.click('#wp-editor .wp-ed-more > summary');
    await shot(B, 'light-newroom.png');
    await B.goto(WP + '/help.html');
    ck('6 the guide: light', (await lights(B)) && (await modes(B)) === 'light', await modes(B));
    await shot(B, 'light-help.png');
    await B.emulateMedia({ colorScheme: 'light' });
    await B.goto(url);
    await inRoom(B);
    await chatOn(B);
    await B.evaluate(() => window.__wpHost.openSettings('appearance'));
    await B.click('#wp-mode [data-mode="auto"]');
    ck('6 Match my device: a light one', (await shows(B)) === LIGHT, await areas(B));
    await B.emulateMedia({ colorScheme: 'dark' });
    ck('6 ...and when it turns dark', !!(await until(async () => (await shows(B)) === DARK, 5000)), await areas(B));
    await B.click('#wp-mode [data-mode="light"]');

    // 7. signed out
    await B.evaluate(() => localStorage.removeItem('wp_room_auth'));
    await B.goto(url);
    await B.waitForFunction(() => !document.getElementById('wp-signin').hidden);
    ck(
      '7 the sign-in: light too, in the default colors',
      (await modes(B)) === 'light' && (await accents(B)).join('; ') === '127, 80, 4',
      [await modes(B), await accents(B)]
    );
    await shot(B, 'light-signin.png');
    await B.evaluate(() => localStorage.removeItem('wp_mode'));
    await B.reload();
    await B.waitForFunction(() => !document.getElementById('wp-signin').hidden);
    ck('7 the sign-in is amber, whatever the room’s', (await accents(B)).join('; ') === AMBER, await accents(B));
    await shot(B, 'signin.png');
  } catch (e) {
    ck('ran to the end', false, String(e).slice(0, 400));
  } finally {
    await browser.close();
    srv.kill('SIGKILL');
    await until(() => srv.exitCode !== null || srv.signalCode !== null, 5000);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (fails.length && srvLog.length) console.log(srvLog.join('').slice(-1500));
  console.log(fails.length ? 'ROOM_COLORS_FAIL: ' + fails.join('; ') : 'ROOM_COLORS_OK');
  process.exit(fails.length ? 1 : 0);
})();
