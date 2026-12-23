// End-to-end: a room's own GIFs, against the REAL watchparty server (:8798) and a REAL Jellyfin sign-in
// (the harness, tests/harness/render-test-gifs.html, stubs the server; tests/server/test_gifs.py trusts the
// name it is given). Two headless Chromes, signed in with Quick Connect as on the real page: wp-alice, who
// makes the room, and wp-bob.
//   1. she adds a GIF from the chat's picker: the file, a name; his page hears of it at once
//   2. one click in his picker posts it: both see it drawn, large, and what he was typing is still there
//   3. from his sticker tray it lands over the picture on both screens
//   4. in Settings, This room, he may remove his own and not hers; the server says the same. An invite-only
//      room takes none from him, nobody signed out adds one, and /emotes.json (no sign-in) names none
//   5. a restart keeps them; one removed is gone from the server, and its message shows its name again
// Manual, not in run-tests.sh. It needs the throwaway Jellyfin's two accounts and no media:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh   (WP_SPTEST_URL for one somewhere else)
//   node tests/e2e_room/room_gifs.js [screenshot-dir]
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
const SHOTS = process.argv[2] || ''; // a folder: picker.png, chat.png, sticker.png and settings.png go there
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
const wp = (method, pathq, token, body) =>
  fetch(WP + pathq, { method, headers: token ? { 'X-Jellyfin-Token': token } : {}, body });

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

// An animated GIF, w x h, a bar crossing it. Its pixels are not compressed: 8-bit codes, with a "clear"
// before the code table would grow to need 9.
function gif(w, h, frames, hue) {
  const out = [Buffer.from('GIF89a'), Buffer.from([w & 255, w >> 8, h & 255, h >> 8, 0xf6, 0, 0])];
  const colors = Buffer.alloc(128 * 3);
  for (let i = 0; i < 128; i++) colors.set([(i * hue) & 255, i * 2, 255 - i * 2], i * 3);
  out.push(colors, Buffer.from('\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00', 'latin1'));
  for (let f = 0; f < frames; f++) {
    const codes = [];
    for (let k = 0; k < w * h; k++) {
      if (k % 120 === 0) codes.push(128);
      const x = k % w;
      codes.push(Math.abs(x - (f * w) / frames) < 6 ? 127 : (x >> 2) % 100);
    }
    codes.push(129);
    out.push(Buffer.from([0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0, 7]));
    for (let i = 0; i < codes.length; i += 255) {
      const part = codes.slice(i, i + 255);
      out.push(Buffer.from([part.length].concat(part)));
    }
    out.push(Buffer.from([0]));
  }
  return Buffer.concat(out.concat(Buffer.from([0x3b])));
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-roomgifs-'));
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
  const serve = async () => {
    const s = spawn(
      PY,
      [path.join(ROOT, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', '8798'],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );
    s.stderr.on('data', d => srvLog.push(String(d)));
    if (!(await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000)))
      throw new Error('the server did not start');
    return s;
  };
  let srv = await serve();
  const stop = () => {
    srv.kill('SIGKILL');
    return until(() => srv.exitCode !== null || srv.signalCode !== null, 5000);
  };
  const browser = await chromium.launch({ executablePath: CHROME, headless: !process.env.HEADED });
  try {
    const [ta, tb] = [await login('wp-alice'), await login('wp-bob')];
    const pages = [];
    for (const n of ['A', 'B']) {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
        p = await ctx.newPage();
      p.on('pageerror', e => ck('no error on page ' + n, false, String(e).slice(0, 200)));
      pages.push(p);
    }
    const [A, B] = pages;
    await signIn(A, ta, WP + '/');
    await signIn(B, tb, WP + '/');
    const make = (name, more) =>
      wp('POST', '/rooms', ta, JSON.stringify(Object.assign({ name, shows: [] }, more))).then(r => r.json());
    const rid = (await make('gif check')).id;
    for (const p of pages) {
      await p.goto(WP + '/room/' + rid);
      await p.waitForSelector('.wp-dock .wp-btn', { timeout: 15000 });
      if (!(await p.evaluate(() => window.__wpHost && document.body.classList.contains('wp-chat-docked'))))
        await p.click('.wp-dock .wp-btn');
      await p.waitForSelector('.wp-panel [data-wp="emotebtn"]', { state: 'visible', timeout: 8000 });
    }
    // every picture of a GIF that `sel` finds, really loaded: [{file, w, h}]
    const drawn = (p, sel) =>
      p.evaluate(
        s =>
          [...document.querySelectorAll(s)]
            .filter(i => i.naturalWidth > 0)
            .map(i => ({ file: i.src.split('/gifs/')[1], w: i.offsetWidth, h: i.offsetHeight })),
        sel
      );
    const shot = async (p, name) => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await p.bringToFront();
      await sleep(400); // (fades and slides done)
      await p.screenshot({ path: path.join(SHOTS, name) });
    };

    // 1. added from the picker
    const add = async (p, name, bytes, fileName) => {
      await p.bringToFront();
      if (!(await p.isVisible('.wp-panel .wp-gif-add'))) await p.click('.wp-panel [data-wp="emotebtn"]');
      const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.click('.wp-panel .wp-gif-add')]);
      await chooser.setFiles({ name: fileName, mimeType: 'image/gif', buffer: bytes });
      await p.waitForSelector('.wp-panel .wp-gifform-pic img', { timeout: 5000 });
      const guess = await p.inputValue('.wp-panel .wp-gifform-name');
      if (name !== guess) await p.fill('.wp-panel .wp-gifform-name', name);
      await p.press('.wp-panel .wp-gifform-name', 'Enter');
      await until(() => p.evaluate(() => !document.querySelector('.wp-panel .wp-gifform')), 8000);
      return guess;
    };
    const hers = gif(240, 180, 8, 3);
    const guess = await add(A, 'xqcVibe', hers, 'vibe coding (1).gif');
    ck('1 the name starts from the file’s', guess === 'vibe_coding_1', guess);
    const heard = await until(() => B.evaluate(() => /added the GIF xqcVibe/.test(document.body.innerText)), 8000);
    ck('1 his page says who added what', !!heard);
    await B.click('.wp-panel [data-wp="emotebtn"]');
    const cell = await until(async () => (await drawn(B, '.wp-panel .wp-gif-pick[data-name="xqcVibe"] img'))[0], 8000);
    ck('1 it is in his picker', !!cell, cell);
    await shot(B, 'picker.png');

    // 2. one click posts it
    await B.fill('.wp-panel [data-wp="input"]', 'half a thought');
    if (!(await B.isVisible('.wp-panel .wp-gif-pick[data-name="xqcVibe"]')))
      await B.click('.wp-panel [data-wp="emotebtn"]');
    await B.click('.wp-panel .wp-gif-pick[data-name="xqcVibe"]');
    const inChat = [];
    for (const p of pages) inChat.push(await until(async () => (await drawn(p, '.wp-msg--gif img.wp-gif'))[0], 8000));
    ck(
      '2 one click: large in both chats',
      inChat.every(x => x && x.h >= 120 && x.h <= 160),
      inChat
    );
    const same = await fetch(WP + '/gifs/' + (inChat[0] || {}).file).then(async r => ({
      type: r.headers.get('content-type'),
      csp: r.headers.get('content-security-policy'),
      whole: Buffer.from(await r.arrayBuffer()).equals(hers)
    }));
    ck(
      '2 the file is hers, byte for byte, and served as a picture only',
      same.whole && same.type === 'image/gif',
      same
    );
    const draft = await B.inputValue('.wp-panel [data-wp="input"]');
    ck('2 what he was typing is still there', draft === 'half a thought', draft);
    await B.fill('.wp-panel [data-wp="input"]', 'so xqcVibe today');
    await B.press('.wp-panel [data-wp="input"]', 'Enter');
    const small = await until(async () => (await drawn(A, '.wp-msg:not(.wp-msg--gif) .wp-text img.wp-gif'))[0], 8000);
    ck('2 its name in a sentence: small, on the line', !!small && small.h <= 30, small);
    await shot(A, 'chat.png');

    // 3. as a sticker
    await B.bringToFront();
    await B.evaluate(() => document.querySelector('[data-wp="stickbtn"]').click());
    await B.waitForSelector('.wp-stktray .wp-gif-pick[data-name="xqcVibe"]', { timeout: 5000 });
    const from = await B.locator('.wp-stktray .wp-gif-pick[data-name="xqcVibe"]').boundingBox();
    await B.mouse.move(from.x + 20, from.y + 20);
    await B.mouse.down();
    await B.mouse.move(300, 300, { steps: 5 });
    await B.mouse.up();
    const stuck = [];
    for (const p of pages) stuck.push(await until(async () => (await drawn(p, '.wp-stk .wp-stk-img'))[0], 8000));
    ck(
      '3 dragged from the tray: over the picture on both screens',
      stuck.every(x => x && inChat[0] && x.file === inChat[0].file),
      stuck
    );
    await shot(A, 'sticker.png');
    await B.keyboard.press('Escape');

    // 4. who may remove, and who may not come near
    await add(B, 'bobs', gif(100, 100, 4, 5), 'b.gif');
    const list = p =>
      p.evaluate(() => {
        window.__wpHost.openSettings('room');
        return [...document.querySelectorAll('#wp-roomgifs .wp-gif-row')].map(r => [
          r.querySelector('.wp-set-name').firstChild.textContent,
          r.querySelector('small').textContent,
          !r.querySelector('button').hidden
        ]);
      });
    const two = async p => until(async () => ((await list(p)).length === 2 ? list(p) : null), 8000);
    const [seenA, seenB] = [await two(A), await two(B)];
    ck(
      '4 Settings, This room: he may remove his own',
      JSON.stringify(seenB) ===
        JSON.stringify([
          ['xqcVibe', 'added by wp-alice', false],
          ['bobs', 'added by you', true]
        ]),
      seenB
    );
    ck('4 ...and she, who made the room, both', !!seenA && seenA.every(x => x[2]), seenA);
    await shot(A, 'settings.png');
    const hersId = inChat[0].file.split('.')[0],
      refused = {
        removeHers: (await wp('DELETE', '/rooms/' + rid + '/gifs/' + hersId, tb)).status,
        signedOut: (await wp('POST', '/rooms/' + rid + '/gifs?name=nope', '', hers)).status,
        inviteOnly: (
          await wp(
            'POST',
            '/rooms/' + (await make('hers alone', { access: 'list', allowed: [] })).id + '/gifs?name=nope',
            tb,
            hers
          )
        ).status,
        notAGif: (await wp('POST', '/rooms/' + rid + '/gifs?name=nope', tb, Buffer.from('<svg onload=x>'))).status
      };
    ck(
      '4 the server refuses the rest itself',
      refused.removeHers === 403 && refused.signedOut === 401 && refused.inviteOnly === 403 && refused.notAGif === 400,
      refused
    );
    const open = await wp('GET', '/emotes.json?room=' + rid, '').then(r => r.text());
    ck(
      '4 /emotes.json, which asks no sign-in, names none (and 7TV is off here)',
      open === '{"rev": 0, "emotes": {}}',
      open.slice(0, 80)
    );

    // 5. a restart, and one removed
    await sleep(1200); // (history.json is written a second after the last change; a kill gives no warning)
    await stop();
    srv = await serve();
    await A.reload();
    const back = await until(async () => (await drawn(A, '.wp-msg--gif img.wp-gif'))[0], 20000);
    ck('5 after a restart the GIF is still in the chat', !!back && back.file === inChat[0].file, back);
    await until(async () => (await two(A)) && true, 10000);
    A.once('dialog', d => d.accept());
    await A.click('#wp-roomgifs .wp-gif-row:first-child button');
    const words = await until(
      () =>
        A.evaluate(
          () =>
            !document.querySelector('.wp-msg img.wp-gif') &&
            /xqcVibe/.test(document.querySelector('.wp-msgs').innerText)
        ),
      8000
    );
    ck('5 removed: its messages show its name', !!words);
    const left = (await fetch(WP + '/gifs/' + inChat[0].file, { cache: 'no-store' })).status,
      kept = fs.readdirSync(path.join(dir, 'gifs'));
    ck('5 ...and its file is gone, his is not', left === 404 && kept.length === 1, { left, kept: kept.length });
  } catch (e) {
    ck('ran to the end', false, String((e && e.stack) || e).slice(0, 600));
  } finally {
    await browser.close();
    await stop(); // (Windows deletes no folder a process still has open)
  }
  if (fails.length) console.log(srvLog.join('').slice(-1500));
  else fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails.length ? 'FAILED: ' + fails.length : 'E2E OK');
  process.exit(fails.length ? 1 : 0);
})();
