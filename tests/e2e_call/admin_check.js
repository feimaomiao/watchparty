// /admin and its sign-in page in a real browser, with the real server: signing in, the pages, a save, a value the server
// refuses, a secret, the calls table; by the keyboard alone; on a phone; a server that is slow or gone, a session that
// ended, two admins at once. The way in is the admin password (servers.py has no Jellyfin);
// tests/e2e_jellyfin/admin_login.py has the Jellyfin sign-in's requests. The pages alone, on answers made up for them:
// tests/harness/render-test-admin.html.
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
/** Tab until `sel` has the focus, as a person without a mouse does. */
const tabTo = async (p, sel, key = 'Tab') => {
  for (let i = 0; i < 60; i++) {
    if (await p.evaluate(s => !!document.activeElement?.matches(s), sel)) return true;
    await p.keyboard.press(key);
  }
  return false;
};
const focused = p => p.evaluate(() => document.activeElement.id);
const outlined = p => p.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none');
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
    browser = await playwright.chromium.launch({ executablePath: CHROME, ignoreDefaultArgs: ['--hide-scrollbars'] });
    const p = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
    p.setDefaultTimeout(10000);
    const text = sel => p.textContent(sel);
    const saved = () =>
      p.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/admin');

    await p.route(BASE + '/admin-signin.js', r => r.abort());
    await p.goto(BASE + '/admin#chat');
    ck('a script that did not arrive: said', /^Part of this page did not load/.test(await text('.boot')));
    await p.unroute(BASE + '/admin-signin.js');
    await p.reload();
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

    // --- leaving with something typed: the browser asks
    const asked = [];
    p.on('dialog', d => (asked.push(d.type()), d.accept()));
    await p.click('#historySize'); // (it asks nobody who hasn't touched the page)
    await p.reload();
    ck('leaving: nothing typed, nothing asked', !asked.length, asked);
    await p.fill('#historySize', '78');
    await p.click('#historySize');
    await p.reload();
    ck('leaving: something typed, the browser asks', asked.join() === 'beforeunload', asked);
    await p.waitForSelector('#page-chat', { state: 'visible' });

    // --- the keyboard alone, from the sign-in on
    const keys = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
    keys.setDefaultTimeout(10000);
    await keys.goto(BASE + '/admin');
    await keys.waitForSelector('#signin', { state: 'visible' });
    ck('keys: the password has the focus at once', (await focused(keys)) === 'password', await focused(keys));
    await keys.keyboard.type('e2e');
    await keys.keyboard.press('Enter');
    await keys.waitForSelector('#page-dashboard', { state: 'visible' });
    await keys.keyboard.press('Tab');
    await keys.keyboard.press('Enter');
    ck('keys: the first stop skips the menu', (await focused(keys)) === 'main', await focused(keys));
    ck('keys: the menu is reached', (await tabTo(keys, '#nav-general', 'Shift+Tab')) && (await outlined(keys)));
    await keys.keyboard.press('Enter');
    await keys.waitForSelector('#page-general', { state: 'visible' });
    ck('keys: a field is reached', (await tabTo(keys, '#instanceName')) && (await outlined(keys)));
    await keys.keyboard.press('ControlOrMeta+a');
    await keys.keyboard.type('Film club');
    await Promise.all([
      keys.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/admin'),
      keys.keyboard.press('Enter')
    ]);
    await keys.waitForSelector('#toast.on');
    ck('keys: Enter saves, and the focus stays', (await focused(keys)) === 'instanceName', await focused(keys));
    ck('keys: Save is reached', (await tabTo(keys, '#page-general .save')) && (await outlined(keys)));
    await tabTo(keys, 'a[aria-label="Back to the home page"]', 'Shift+Tab');
    await keys.waitForSelector('[data-slot="tooltip"]', { state: 'visible' });
    await keys.keyboard.press('Escape');
    await keys.waitForSelector('[data-slot="tooltip"]', { state: 'detached' });
    ck('keys: a button that is an icon says what it does, and Escape puts that away', true);

    // --- two admins: `p` still has the page from before that save
    await p.click('#nav-chat');
    await p.fill('#historySize', '88');
    await Promise.all([saved(), p.click('#page-chat .save')]);
    await p.waitForSelector('#unsaved', { state: 'hidden' });
    await keys.reload();
    await keys.waitForSelector('#page-general', { state: 'visible' });
    ck(
      'two admins: the last save counts, all of its page',
      (await keys.inputValue('#historySize')) === '88' &&
        (await keys.inputValue('#instanceName')) === 'Film <b>club</b>',
      await keys.inputValue('#instanceName')
    );

    // --- a phone: the menu is a dialog
    const phone = await (
      await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true })
    ).newPage();
    phone.setDefaultTimeout(10000);
    await phone.goto(BASE + '/admin');
    await phone.fill('#password', 'e2e');
    await phone.tap('#go');
    await phone.waitForSelector('#page-dashboard', { state: 'visible' });
    ck('phone: the menu is away', !(await phone.isVisible('#drawer')));
    await phone.tap('#menu');
    await phone.waitForSelector('#drawer', { state: 'visible' });
    await phone.waitForFunction(() => document.activeElement.id === 'nav-dashboard');
    let inside = true;
    for (let i = 0; i < 14; i++) {
      await phone.keyboard.press('Tab');
      inside &&= await phone.evaluate(() => !!document.activeElement.closest('[role="dialog"]'));
    }
    ck('phone: the focus stays in it', inside);
    await phone.keyboard.press('Escape');
    await phone.waitForSelector('#drawer', { state: 'detached' });
    ck('phone: Escape shuts it, back at its button', (await focused(phone)) === 'menu', await focused(phone));
    await phone.tap('#menu');
    await phone.waitForSelector('#drawer', { state: 'visible' });
    await phone.touchscreen.tap(360, 400);
    await phone.waitForSelector('#drawer', { state: 'detached' });
    ck('phone: so does a tap beside it', await phone.isVisible('#page-dashboard'));
    await phone.tap('#menu');
    await phone.tap('#nav-calls');
    await phone.waitForSelector('#drawer', { state: 'detached' });
    ck('phone: a page is picked in it', await phone.isVisible('#page-calls'));
    await phone.goBack();
    await phone.waitForSelector('#page-dashboard', { state: 'visible' });
    ck('phone: Back shows the page it was opened on, without it', !(await phone.isVisible('#drawer')));
    await phone.tap('#menu');
    await phone.waitForSelector('#drawer', { state: 'visible' });
    await phone.setViewportSize({ width: 1000, height: 780 });
    await phone.waitForSelector('#menu', { state: 'detached' });
    await phone.setViewportSize({ width: 390, height: 780 });
    await phone.waitForSelector('#menu');
    ck('phone: turned and turned back, it is away', !(await phone.isVisible('#drawer')));
    // in a narrow window with a mouse: a scrollbar that takes room, and Base UI holds the page still in another way
    await keys.setViewportSize({ width: 700, height: 600 });
    await keys.addStyleTag({ content: '::-webkit-scrollbar { width: 15px }' });
    await keys.evaluate(() => (location.hash = 'calls'));
    await keys.waitForSelector('#page-calls', { state: 'visible' });
    const top = () => keys.evaluate(() => scrollY);
    ck(
      'narrow: its scrollbar takes room',
      await keys.evaluate(() => innerWidth > document.documentElement.clientWidth)
    );
    await keys.evaluate(() => scrollTo(0, 500));
    await keys.click('#menu');
    await keys.waitForFunction(() => document.activeElement.id === 'nav-calls');
    await keys.mouse.click(600, 300, { button: 'right' });
    ck('narrow: a right click beside it leaves the focus in it', (await focused(keys)) === 'nav-calls');
    await keys.keyboard.press('Escape');
    await keys.waitForSelector('#drawer', { state: 'detached' });
    ck('narrow: the menu shut, the page is where it was', (await top()) === 500, await top());
    await keys.click('#menu');
    await keys.waitForFunction(() => document.activeElement.id === 'nav-calls');
    await keys.mouse.click(600, 300);
    await keys.waitForSelector('#drawer', { state: 'detached' });
    ck('narrow: a click beside it shuts it', (await focused(keys)) === 'menu', await focused(keys));
    await keys.click('#menu');
    await keys.waitForFunction(() => document.activeElement.id === 'nav-calls');
    await keys.click('#nav-chat');
    await keys.waitForSelector('#drawer', { state: 'detached' });
    ck('narrow: a page picked in it is shown from its top', (await top()) === 0, await top());
    ck(
      'phone: nothing is wider than the screen',
      await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
    );

    // --- a server that is slow, then gone, and a session that ended
    let go = () => {};
    const held = new Promise(r => (go = r));
    await p.route(BASE + '/admin', async route => {
      if (route.request().method() === 'POST') await held;
      await route.continue();
    });
    await p.fill('#historySize', '99');
    await p.click('#page-chat .save');
    await p.waitForSelector('#page-chat .save[aria-disabled="true"], #page-chat .save:disabled');
    await p.fill('#historySize', '101');
    go();
    await p.waitForSelector('#page-chat .save:not([aria-disabled="true"]):not(:disabled)');
    ck(
      'slow: what is typed during a save stays, and is still to be saved',
      (await p.inputValue('#historySize')) === '101' && (await p.isVisible('#unsaved'))
    );
    await p.unroute(BASE + '/admin');
    const cookies = await p.context().cookies();
    await p.context().clearCookies();
    await p.click('#page-chat .save');
    await p.waitForSelector('#page-chat .saveNote a', { state: 'visible' });
    ck(
      'session over: said beside Save, and what is typed stays',
      /^Not saved: your sign-in here ended/.test(await text('#page-chat .saveNote')) &&
        (await p.inputValue('#historySize')) === '101'
    );
    await p.context().addCookies(cookies);
    await Promise.all([saved(), p.click('#page-chat .save')]);
    await p.waitForSelector('#unsaved', { state: 'hidden' });
    ck('session over: signed in again, Save works', (await text('#page-chat .saveNote')) === '');
    srv.kill();
    await p.fill('#historySize', '102');
    await p.click('#page-chat .save');
    await p.waitForSelector('#page-chat .saveNote:not(:empty)');
    ck(
      'server gone: said beside Save, and what is typed stays',
      (await text('#page-chat .saveNote')) === "Couldn't save: the server could not be reached" &&
        (await p.inputValue('#historySize')) === '102',
      await text('#page-chat .saveNote')
    );
  } catch (e) {
    ck('ran to the end', false, String(e && e.message).split('\n')[0]);
  } finally {
    if (browser) await browser.close().catch(() => {});
    srv.kill();
  }
  console.log(fails ? fails + ' FAILED' : '/admin: all ok');
  process.exit(fails ? 1 : 0);
})();
