// The auto-hidden dock under a REAL mouse (headless Chrome never runs hover from synthetic events
// the way a person does), with its saved spot at every edge and corner:
//   1. it never changes size or moves: reappearing, hovered, or dragged through all four corners
//      (it used to be a small pill that grew on hover -- left/up at the right/bottom edges, so the
//      pill jumped out from under the mouse),
//   2. it is one row, even with everything in it and in a narrow window (it wrapped past a 520 px cap;
//      a fixed box measured near the right edge shrank to the room left and wrapped),
//   3. a click in the first moments after it reappears under the mouse never reaches Leave (the
//      click was aimed at the room page under the hidden dock),
//   4. Leave still works when clicked on purpose.
// And by a real keyboard and mouse: the Call menu (where it opens, what closes it, whose keys it hears, a press right
// after the dock is back), where the focus is as the call starts, a key held down, and a photo's card. And by finger: the
// tap that brings the dock back (not in Firefox: Playwright's is no phone).
// Usage: node tests/harness/run-dock-hover.ts [webkit|firefox]   Exit 0 = ok, 1 = failure, 2 = playwright missing.
import type { Page } from 'playwright';
import type { CallForTests } from '../../web/src/call/api.ts';
import type { Snapshot } from '../../web/src/call/view.ts';
import { Missing } from '../toolchain.ts';

declare global {
  // what pw-dock-hover.html and room-host-stub.js put on the page, and what is added to it here
  interface Window {
    emit(patch: Partial<Snapshot>): void;
    __left?: number;
    __joined: boolean[];
    __mic: boolean[];
    __keys: string[];
    __photo: Parameters<CallForTests['onPhoto']>[0];
    __opened: string;
    __tapped: string[];
  }
}
const harness = await import('./serve.ts').catch((e: unknown) => {
  if (!(e instanceof Missing)) throw e;
  console.log('SKIP dock hover: playwright not installed (npm install)');
  process.exit(2);
});
const { serve, launch, BROWSER, TAB } = harness;
const srv = await serve(),
  base = srv.url + '/pw-dock-hover.html';
const browser = await launch();
const fails: string[] = [];
const dockBox = (p: Page) =>
  p.$eval('.wp-dock', dock => {
    const r = dock.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
type Box = Awaited<ReturnType<typeof dockBox>>;
const middle = (p: Page, sel: string) =>
  p.$eval(sel, e => {
    const r = e.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
const left = (p: Page) => p.evaluate(() => window.__left ?? 0);
// each spot is a page of its own that mostly waits for the dock to hide: four at a time, but in Firefox, whose pages
// are all under one mouse
const each = <T>(list: readonly T[], check: (one: T) => Promise<void>) => {
  const rest = list.values();
  const next = async () => {
    for (const one of rest) await check(one);
  };
  return Promise.all(Array.from({ length: BROWSER === 'firefox' ? 1 : 4 }, next));
};
try {
  const W = 1400,
    H = 900,
    same = (a: Box, b: Box) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  const spots: [x: number, y: number][] = [
    [0, 0],
    [0.5, 0],
    [1, 0],
    [0, 0.5],
    [1, 0.5],
    [0, 1],
    [0.5, 1],
    [1, 1]
  ];
  await each(spots, async ([fx, fy]) => {
    const tag = 'pos=' + fx + ',' + fy + ': ';
    const p = await browser.newPage({ viewport: { width: W, height: H } });
    await p.goto(base + '?pos=' + fx + ',' + fy);
    await p.waitForSelector('.wp-dock');
    await p.mouse.move(W / 2, H / 2);
    await p.waitForTimeout(200);
    const b0 = await dockBox(p);
    if (b0.h > 60) fails.push(tag + 'dock wrapped (h=' + b0.h + ', w=' + b0.w + ')');
    // Leave's spot, then idle until the dock hides
    const lv = await middle(p, '[data-wp=callleave]');
    await p.waitForTimeout(3600);
    if (!(await p.$eval('.wp-dock', dock => dock.classList.contains('wp-dock--gone'))))
      fails.push(tag + 'did not hide when the mouse stopped');
    await p.mouse.move(lv.x, lv.y, { steps: 4 }); // moving onto it: it reappears under the mouse
    await p.mouse.down();
    await p.mouse.up(); // the click aimed at the page under it
    await p.waitForTimeout(100);
    const b1 = await dockBox(p);
    if (!same(b0, b1)) fails.push(tag + 'reappeared at another size/spot ' + JSON.stringify([b0, b1]));
    if (await left(p)) fails.push(tag + 'a click right after it reappeared left the call');
    await p.mouse.move(b0.x + b0.w / 2, b0.y + b0.h / 2, { steps: 4 }); // hovered
    await p.waitForTimeout(200);
    const b2 = await dockBox(p);
    if (!same(b0, b2)) fails.push(tag + 'hover changed it ' + JSON.stringify([b0, b2]));
    await p.waitForTimeout(500);
    await p.mouse.move(lv.x, lv.y, { steps: 2 });
    await p.mouse.down();
    await p.mouse.up();
    await p.waitForTimeout(100);
    if ((await left(p)) !== 1) fails.push(tag + 'a deliberate Leave click did not leave');
    // dragged by the grip through all four corners: never a different size
    let at = await middle(p, '.wp-dk-grip');
    await p.mouse.move(at.x, at.y);
    await p.mouse.down();
    const sizes = new Set<string>();
    for (const [x, y] of [
      [W - 1, H - 1],
      [W - 1, 1],
      [1, 1],
      [1, H - 1],
      [W / 2, H / 2]
    ] as const) {
      for (let i = 1; i <= 8; i++) {
        await p.mouse.move(at.x + ((x - at.x) * i) / 8, at.y + ((y - at.y) * i) / 8);
        const b = await dockBox(p);
        sizes.add(b.w + 'x' + b.h);
      }
      at = { x, y };
    }
    await p.mouse.up();
    await p.waitForTimeout(100);
    const b3 = await dockBox(p);
    sizes.add(b3.w + 'x' + b3.h);
    if (sizes.size !== 1 || !sizes.has(b0.w + 'x' + b0.h))
      fails.push(tag + 'size changed while dragged: ' + [...sizes].join(' '));
    await p.close();
  });
  // everything in it at once (voice chips, bandwidth note, Enable call audio), at both edges and in a
  // narrow window: still ONE row, inside the window (it wrapped past its old 520 px cap)
  const windows: [width: number, x: number][] = [
    [1400, 0],
    [1400, 1],
    [500, 0],
    [500, 1]
  ];
  await each(windows, async ([vw, fx]) => {
    const tag = 'full contents vw=' + vw + ' fx=' + fx + ': ';
    const p = await browser.newPage({ viewport: { width: vw, height: 900 } });
    await p.goto(base + '?pos=' + fx + ',0.5');
    await p.waitForSelector('.wp-dock');
    await p.mouse.move(vw / 2, 450);
    await p.evaluate(() =>
      window.emit({
        pressure: 2,
        audioBlocked: true,
        members: ['Alice', 'Bob', 'Carol', 'Dave', 'Eve'].map((user, i) => ({
          id: i ? 'x' + (i - 1) : 'me',
          user,
          nick: user,
          cam: false,
          mic: true,
          grace: false,
          photos: false
        }))
      })
    );
    await p.waitForTimeout(150);
    const r = await p.$eval('.wp-dock', d => {
      const b = d.getBoundingClientRect();
      const tops = new Set(
        [...d.querySelectorAll('button, .wp-dk-grip')]
          .filter(e => e.getBoundingClientRect().width)
          .map(e => Math.round(e.getBoundingClientRect().top / 10))
      );
      return { rows: tops.size, h: Math.round(b.height), l: Math.round(b.left), r: Math.round(b.right) };
    });
    if (r.rows !== 1 || r.h > 50) fails.push(tag + 'not one row ' + JSON.stringify(r));
    if (r.l < 0 || r.r > vw) fails.push(tag + 'off screen ' + JSON.stringify(r));
    await p.close();
  });
  // ---- the Call menu, by keyboard ----
  const ok = (what: string, is: boolean, got?: unknown) => {
    if (!is) fails.push(what + ' ' + JSON.stringify(got ?? ''));
  };
  const page = async (query: string) => {
    const p = await browser.newPage({ viewport: { width: W, height: H } });
    await p.goto(base + query);
    await p.waitForSelector('.wp-dock');
    return p;
  };
  const at = (p: Page) =>
    p.evaluate(() => {
      const e = document.activeElement;
      return e?.getAttribute('data-wp') || e?.className || 'nowhere';
    });
  const box = (p: Page, sel: string) =>
    p.$eval(sel, e => {
      const r = e.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
  const MENU = '[data-wp=callmenu]';
  let p = await page('?idle&pos=0.5,0.2');
  await p.keyboard.press(TAB);
  ok('Tab goes to the chat button first', (await at(p)) === 'wp-btn', await at(p));
  await p.keyboard.press(TAB);
  ok('...then to Join', (await at(p)) === 'callbtn', await at(p));
  await p.keyboard.press('Enter');
  await p.waitForSelector(MENU);
  await p.waitForFunction(() => document.activeElement?.getAttribute('data-wp') === 'callbtnvoice');
  let menu = await box(p, MENU),
    dock = await box(p, '.wp-dock');
  ok('menu: under a dock in the upper half', menu.top >= dock.bottom && menu.top < dock.bottom + 12, [menu, dock]);
  await p.evaluate(() => (window.__keys = []));
  await p.keyboard.press('ArrowDown');
  ok('menu: the arrows go along it', (await at(p)) === 'callbtncam', await at(p));
  for (const key of ['k', 'f', 'Shift', 'F8']) await p.keyboard.press(key);
  await p.keyboard.press('Escape');
  await p.waitForSelector(MENU, { state: 'detached' });
  ok('menu: Escape goes back to its button', (await at(p)) === 'callbtn', await at(p));
  ok('menu: its keys are not the player’s', !(await p.evaluate(() => window.__keys)).length);
  // Enter held down opens it, and goes no further
  await p.keyboard.down('Enter');
  for (let i = 0; i < 4; i++) {
    await p.waitForTimeout(40);
    await p.keyboard.down('Enter');
  }
  await p.keyboard.up('Enter');
  ok('menu: Enter held down picks nothing', !(await p.evaluate(() => window.__joined)).length);
  ok('menu: ...and leaves it open', await p.isVisible(MENU));
  await p.keyboard.press('Enter');
  await p.waitForSelector('[data-wp=callmic]');
  ok('menu: Enter on Voice only joins', (await p.evaluate(() => window.__joined)).join() === 'false');
  await p.waitForSelector(MENU, { state: 'detached' });
  ok('joined: the focus is on the call’s buttons', (await at(p)) === 'callmic', await at(p));
  await p.keyboard.down('Enter');
  for (let i = 0; i < 3; i++) await p.keyboard.down('Enter');
  await p.keyboard.up('Enter');
  ok('Mute, held down, is pressed once', (await p.evaluate(() => window.__mic)).length === 1);
  await p.close();

  // ---- ...and by mouse ----
  p = await page('?idle&pos=1,0.7');
  await p.click('[data-wp=callbtn]');
  await p.waitForSelector(MENU);
  menu = await box(p, MENU);
  dock = await box(p, '.wp-dock');
  // (with room for it on both sides)
  ok('menu: over a dock in the lower half', menu.bottom <= dock.top && menu.right <= W, [menu, dock]);
  await p.mouse.move(W / 2, H / 2);
  await p.waitForTimeout(3600);
  ok('menu: the dock doesn’t hide under it', await p.isVisible('.wp-dock'));
  await p.mouse.click(W / 2, H / 2);
  await p.waitForSelector(MENU, { state: 'detached' });
  const join = await box(p, '[data-wp=callbtn]');
  await p.waitForSelector('.wp-dock--gone', { state: 'attached' });
  await p.mouse.move((join.left + join.right) / 2, (join.top + join.bottom) / 2, { steps: 4 });
  await p.mouse.down();
  await p.mouse.up();
  await p.waitForTimeout(100);
  ok('a press right after the dock is back opens no menu', !(await p.$(MENU)));

  // ---- a photo's card ----
  await p.evaluate(() => {
    Object.assign(window, { open: (url: string) => void (window.__opened = url) });
    for (const by of ['Bob', 'Carol'])
      window.__photo({ kind: 'of-me', by, user: by, blob: new Blob([by]), w: 1920, h: 1080 });
  });
  const cards = () => p.evaluate(() => [...document.querySelectorAll('.wp-shot-text')].map(el => el.textContent));
  ok(
    'photos: a card each',
    (await cards()).join('|') === 'Bob took a photo of you1920×1080|Carol took a photo of you1920×1080',
    await cards()
  );
  await p.focus('.wp-shot button');
  await p.keyboard.press('Enter');
  ok('photo: Enter opens it', /^blob:/.test(await p.evaluate(() => window.__opened)));
  await p.keyboard.press(TAB);
  await p.keyboard.press('Enter');
  ok('photo: ...and dismisses it', (await cards()).length === 1, await cards());
  await p.close();

  // ---- by finger: the tap that brings the dock back ----
  if (BROWSER !== 'firefox') {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
    p = await ctx.newPage();
    await p.goto(base + '?pos=1,0.5');
    await p.waitForSelector('.wp-dock');
    await p.evaluate(() => {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div id="wp-video" style="position:fixed;inset:0 0 auto;height:200px"><video style="width:100%;height:100%"></video></div>' +
          '<button style="position:fixed;left:20px;top:600px">play</button>'
      );
      window.__tapped = [];
      for (const sel of ['#wp-video video', 'body > button']) {
        const el = document.querySelector(sel);
        if (!el) throw new Error('not there: ' + sel);
        el.addEventListener('click', () => window.__tapped.push(sel));
      }
    });
    const tapped = () => p.evaluate(() => window.__tapped.splice(0).join()),
      hidden = () => p.waitForSelector('.wp-dock--gone', { state: 'attached' });
    await hidden();
    await p.waitForTimeout(600); // (faded out)
    const unseen = await p.$eval('.wp-dock', dock => {
      const { opacity, visibility } = getComputedStyle(dock);
      return { opacity: +opacity, visibility };
    });
    // (an iPhone gives the button under the finger no click when that tap brings up something hidden or at opacity 0)
    ok(
      'finger: gone, but not for Safari',
      unseen.opacity > 0 && unseen.opacity < 0.004 && unseen.visibility === 'visible',
      unseen
    );
    await p.touchscreen.tap(100, 100);
    ok('finger: a tap on the movie brings the dock back', !(await p.$('.wp-dock--gone')));
    ok('finger: ...and does no more', (await tapped()) === '');
    await p.touchscreen.tap(100, 100);
    ok('finger: the next one is the movie’s', (await tapped()) === '#wp-video video');
    await hidden();
    await p.touchscreen.tap(35, 610);
    ok('finger: a button hears the first tap', (await tapped()) === 'body > button');
    await hidden();
    if (BROWSER === 'chrome') {
      // (a tablet with a keyboard. Playwright's WebKit as a phone has no Tab, nor :focus-visible)
      await p.keyboard.press(TAB);
      await p.focus('.wp-dock .wp-btn');
      ok('finger: the hidden dock is seen once a keyboard is in it', !(await p.$('.wp-dock--gone')), await at(p));
    }
    await ctx.close();
  }
} catch (e) {
  fails.push('RUNNER_ERROR: ' + (e instanceof Error ? e.message : String(e)));
}
await browser.close();
srv.close();
console.log(fails.length ? 'FAIL dock hover: ' + fails.join('; ') : 'ok   dock hover');
process.exit(fails.length ? 1 : 0);
