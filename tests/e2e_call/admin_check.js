// /admin and its sign-in page in a real browser: signing in, the pages, a save, a value the server
// refuses, a secret and the calls table. Nothing else runs their scripts: test_admin.py only reads them. The way in is the admin password
// (servers.py has no Jellyfin); tests/e2e_jellyfin/admin_login.py has the Jellyfin sign-in's requests.
// Not in run-tests.sh (needs port 8797 free); .github/workflows/e2e.yml runs it.
// Usage (repo root): node tests/e2e_call/admin_check.js
const { spawn } = require('child_process');
const path = require('path');
const { PY, CHROME, playwright, portsFree } = require('../toolchain');
const BASE = 'http://127.0.0.1:8797';
let fails = 0;
const ck = (name, ok, info) => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || info === undefined ? '' : ' ' + JSON.stringify(info)));
  if (!ok) fails++;
};
const answers = async () => {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(BASE + '/config.json').then(
        r => r.ok,
        () => false
      )
    )
      return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('the server never answered');
};
(async () => {
  await portsFree(8797);
  const srv = spawn(PY, [path.join(__dirname, 'servers.py')], { stdio: 'ignore' });
  let browser;
  try {
    await answers();
    browser = await playwright.chromium.launch({ executablePath: CHROME });
    const p = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
    p.setDefaultTimeout(10000);
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    const text = sel => p.textContent(sel);
    const saved = () =>
      p.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/admin');

    await p.goto(BASE + '/admin#chat');
    await p.waitForSelector('#signin', { state: 'visible' });
    ck('sign-in: the password alone, without Jellyfin', !(await p.isVisible('#name')) && !(await p.isVisible('#qc')));
    await p.click('#go');
    ck('sign-in: nothing typed is said', (await text('#note')) === 'Enter your password.', await text('#note'));
    await p.fill('#password', 'not it');
    await p.click('#go');
    await p.waitForFunction(() => document.getElementById('note').textContent === 'Wrong password.');
    ck('sign-in: a wrong password is refused', await p.isVisible('#signin'));
    await p.fill('#password', 'e2e');
    await p.click('#go');
    await p.waitForSelector('#page-chat', { state: 'visible' });
    ck('sign-in: the page the address named is shown', (await p.title()).startsWith('Chat · '), await p.title());

    await p.click('#nav-dashboard');
    await p.waitForSelector('#page-dashboard', { state: 'visible' });
    ck('pages: one at a time', (await p.locator('section.page:visible').count()) === 1);
    ck('pages: the drawer marks it', (await p.getAttribute('#nav-dashboard', 'aria-current')) === 'page');
    await p.waitForFunction(() => /No call right now/.test(document.getElementById('callsNow').textContent));
    ck('dashboard: the calls are read', /Recent calls.*Layouts in use.*Events/s.test(await text('#callsNow')));
    ck('dashboard: party rooms are off without an address', await p.isVisible('#roomsOff'));

    await p.click('#nav-general');
    await p.fill('#instanceName', 'Film <b>club</b>');
    await p.click('#nav-chat');
    await p.fill('#klipyKey', 'kEy-1234567890');
    ck(
      'edits: both pages are marked',
      (await p.isVisible('#unsaved')) && (await p.locator('.nav.changed').count()) === 2,
      await p.locator('.nav.changed').count()
    );
    await Promise.all([saved(), p.click('#page-chat .save')]);
    await p.waitForSelector('#toast.on');
    ck('save: the marks are gone', !(await p.isVisible('#unsaved')) && !(await p.locator('.nav.changed').count()));
    ck(
      'save: the new name is up, as text',
      (await text('#brandName')) === 'Film <b>club</b>',
      await text('#brandName')
    );
    ck(
      'save: the secret leaves the page, and can be cleared',
      (await p.inputValue('#klipyKey')) === '' && (await p.isVisible('.clr[data-for="klipyKey"]'))
    );

    await p.fill('#historySize', '9999');
    await p.click('#nav-calls');
    await Promise.all([saved(), p.click('#page-calls .save')]);
    await p.waitForSelector('#historySizeErr:not(:empty)', { state: 'visible' });
    ck(
      'refused: said under its field, on its page, focused',
      /^Messages kept per room must be/.test(await text('#historySizeErr')) &&
        (await p.evaluate(() => document.activeElement.id)) === 'historySize',
      await text('#historySizeErr')
    );
    await p.fill('#historySize', '77');
    ck('refused: an edit takes the error away', (await text('#historySizeErr')) === '');
    await Promise.all([saved(), p.click('#page-chat .save')]);
    await p.waitForSelector('#unsaved', { state: 'hidden' });

    await p.reload();
    await p.waitForSelector('#page-chat', { state: 'visible' });
    ck(
      'reload: still signed in, with what was saved',
      (await p.inputValue('#historySize')) === '77' &&
        (await p.inputValue('#instanceName')) === 'Film <b>club</b>' &&
        (await p.isVisible('.clr[data-for="klipyKey"]'))
    );
    ck('no script error', !errors.length, errors);
  } catch (e) {
    ck('ran to the end', false, String(e && e.message).split('\n')[0]);
  } finally {
    if (browser) await browser.close().catch(() => {});
    srv.kill();
  }
  console.log(fails ? fails + ' FAILED' : '/admin: all ok');
  process.exit(fails ? 1 : 0);
})();
