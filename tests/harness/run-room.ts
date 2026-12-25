// The real room.html and help.html with a stand-in for the server, by a real mouse and keyboard:
//   1. what a page has before its first paint, with nothing else loaded: light or dark, the room's colors, and what is
//      asked for early; and that nothing is painted before both stylesheets are in,
//   2. light or dark as it is picked in Settings, on this device and in another tab,
//   3. who has the keyboard after a click on a slider of the player's bar, and that the bar still goes in full screen,
//   4. on a phone's window: the room's header fits, a long name and title in it,
//   5. the header's search shuts at a press beside it, and the press does what it is for,
//   6. on a phone, by finger: nothing runs out of the window, a field is large enough for Safari not to zoom in on it, and
//      a button that can do nothing there isn't shown (not in Firefox: Playwright's is no phone),
//   7. New room: made once, however long its page takes to come,
//   8. a tab that is closed while it plays tells Jellyfin Stopped.
// Usage: node tests/harness/run-room.ts [webkit|firefox]   Exit 0 = ok, 1 = failure, 2 = playwright missing.
import fs from 'node:fs';
import path from 'node:path';
import type { Route } from 'playwright';
import { keptColors, themeColors, themeVars } from '../../web/src/colors/math.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { parseJson } from '../../web/src/shared/json.ts';
import { shape, text } from '../../web/src/shared/shape.ts';
import toolchain, { Missing } from '../toolchain.ts';

declare global {
  interface Window {
    /** What the page was asked to do, by the functions put in place of the room's. */
    did: [name: string, ...args: unknown[]][];
  }
}
const harness = await import('./serve.ts').catch((e: unknown) => {
  if (!(e instanceof Missing)) throw e;
  console.log('SKIP room page: playwright not installed (npm install)');
  process.exit(2);
});
const { WEB_DIST } = toolchain,
  { serve, launch, BROWSER } = harness;

/** A browser's storage. */
type Kept = [key: string, value: string][];
interface Opened {
  kept?: Kept;
  device?: 'dark' | 'light';
  slow?: ReadonlyMap<string, number | null>;
  joined?: object;
  size?: [width: number, height: number];
  phone?: boolean;
  items?: object[];
}
const readMessage = shape({ type: text }, {});
const ROOM = 'k3x9q2m7pa',
  SIGNED_IN: Kept = [['wp_room_auth', JSON.stringify({ token: 't', user: 'u1', name: 'alice' })]],
  THEME = { accent: '#93b5ff', bg: '#102040' },
  WITH_COLORS: Kept = [[`wp_room_set:${ROOM}`, JSON.stringify({ at: 1, v: { wp_room_theme: keptColors(THEME) } })]];

const heard: string[] = [], // what the server itself is asked for
  pages = dict<string>(); // and has besides, for a page without open()'s routes
const srv = await serve(at => (heard.push(at), 0), { pages }),
  browser = await launch(),
  fails: string[] = [];
const ok = (what: string, good: boolean, got?: unknown) => {
  if (!good) fails.push(what + (got === undefined ? '' : ' ' + JSON.stringify(got)));
};
/**
 * The page at `at`. kept: this browser's storage; device: its color scheme; slow: how many ms a file takes, or
 * null for one that never comes; joined: what of the room's hello answer; size: the window's; phone: it is one, and an
 * iPhone's Safari in that it has no full screen; items: what the library has.
 * -> {p, asked: the paths, in turn, sent: the room's messages}
 */
async function open(
  at: string,
  { kept = [], device = 'dark', slow, joined = {}, size = [1280, 800], phone = false, items = [] }: Opened = {}
) {
  const ctx = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    colorScheme: device,
    ...(phone && { isMobile: true, hasTouch: true })
  });
  const asked: string[] = [],
    sent: object[] = [];
  const json = (route: Route, body: object) => route.fulfill({ json: body });
  await ctx.route('**/*', async route => {
    const { pathname, search } = new URL(route.request().url()),
      name = path.basename(pathname);
    asked.push(pathname + search);
    const ms = slow?.get(name);
    if (ms === null) return; // (never)
    if (ms) await new Promise(r => setTimeout(r, ms));
    if (/\/room\/\w+$/.test(pathname) || pathname.endsWith('/'))
      return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(WEB_DIST, 'room.html')) });
    if (name === 'config.json') return json(route, { jellyfinPublicUrl: srv.url + '/jf' });
    if (name === 'emotes.json') return json(route, { rev: 1, emotes: dict() });
    if (name === 'rooms.json') return json(route, { rooms: [], admin: false });
    if (name === 'profile') return json(route, { user: 'alice', nick: 'Ali', color: '#7fd1c0' });
    if (name === 'rooms' && route.request().method() === 'POST') return json(route, { id: ROOM });
    if (search.includes('searchTerm=')) return json(route, { Items: [{ Id: 'm1', Type: 'Movie', Name: 'Harbor' }] });
    if (name === 'Me') return json(route, { Id: 'u1', Name: 'alice' });
    if (/^\/jf\/|\/telemetry$/.test(pathname)) return json(route, { Items: items });
    return route.continue();
  });
  await ctx.routeWebSocket(/\/ws$/, ws => {
    ws.onMessage(text => {
      const m = readMessage(parseJson(text));
      if (!m) throw new Error('the page sent something else: ' + String(text));
      if (m.type !== 'clock') sent.push(m);
      if (m.type !== 'hello') return;
      ws.send(
        JSON.stringify({
          ...{ type: 'joined', room: 'room:' + ROOM, you: 'alice', nick: 'Ali', color: '#7fd1c0', now: Date.now() },
          ...{ present: ['alice'], who: [{ user: 'alice', name: 'Ali', pic: '' }], history: [], shows: [] },
          ...{ reactionSet: [], stickers: [], gifs: [], myGifs: [], goneGifs: [], pics: dict(), gifSearch: null },
          ...{ emoteRev: 1, build: '', suboffsets: dict(), subfiles: dict(), streamOnly: false, call: { members: [] } },
          meta: { name: 'Test room', by: 'alice', created: 1, access: 'anyone', allowed: [], theme: null },
          timeline: { type: 'timeline', item: null, phase: 'idle', pos: 0, at: 0, rev: 1, waitingFor: [] },
          ...joined
        })
      );
    });
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  await p.addInitScript(all => {
    if (sessionStorage.getItem('begun')) return;
    sessionStorage.setItem('begun', '1');
    for (const [k, v] of all) localStorage.setItem(k, v);
  }, kept);
  if (phone) await p.addInitScript(() => void Reflect.deleteProperty(Element.prototype, 'requestFullscreen'));
  await p.goto(srv.url + at, { waitUntil: 'commit' });
  return { p, asked, sent, close: () => ctx.close() };
}

/** What the page looks like once it is painted, with none of its scripts loaded. */
async function first(at: string, o: Opened = {}) {
  const slow = new Map<string, number | null>([
    ['ui-base.js', null],
    ['room.js', null],
    ['room.css', 400],
    ['ui-base.css', 700]
  ]);
  const { p, asked, close } = await open(at, { ...o, slow });
  // (WebKit tells of a paint only once it has something on it, and has no frames before: it is asked with both sheets in)
  if (BROWSER === 'webkit')
    await p.waitForFunction(() => [...document.styleSheets].filter(s => s.href).length === 2, null, { polling: 50 });
  else await p.waitForFunction(() => performance.getEntriesByType('paint').length);
  const got = await p.evaluate(() => {
    const style = document.documentElement.style,
      ends = performance
        .getEntriesByType('resource')
        .filter(e => e instanceof PerformanceResourceTiming)
        .filter(e => /\.css$/.test(e.name))
        .map(e => e.responseEnd),
      [paint] = performance.getEntriesByType('paint');
    return {
      mode: document.documentElement.getAttribute('data-wp-mode'),
      base: getComputedStyle(document.body).getPropertyValue('--wp-base-rgb').trim(),
      colors: [...style].map(name => [name, style.getPropertyValue(name)]),
      sheets: ends.length,
      early: !!paint && paint.startTime < Math.max(...ends)
    };
  });
  await close();
  return { ...got, asked: asked.map(a => a.replace(/^.*\//, '')) };
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

try {
  // -- before the first paint --
  const dark = '16, 16, 20',
    light = '243, 243, 243',
    home = '/wp/',
    room = '/wp/room/' + ROOM;
  for (const [at, kept, device, mode] of [
    [home, null, 'light', null],
    [home, 'light', 'dark', 'light'],
    [room, 'light', 'dark', 'light'],
    [room, 'auto', 'light', 'light'],
    [room, 'auto', 'dark', null],
    ['/wp/help.html', 'light', 'dark', 'light'],
    ['/wp/help.html', 'auto', 'light', 'light']
  ] as const) {
    const got = await first(at, { kept: kept ? [['wp_mode', kept]] : [], device });
    ok(
      `${at}, ${kept ?? 'nothing'} on a ${device} device`,
      got.mode === mode && got.base === (mode ? light : dark),
      got
    );
    ok(`${at}: nothing is painted before its stylesheets`, got.sheets === 2 && !got.early, got);
  }
  const themed = await first(room, { kept: [...SIGNED_IN, ...WITH_COLORS] });
  ok('the room’s colors, all of them', same(themed.colors, Object.entries(themeVars(THEME))), themed.colors);
  ok('...and the page is drawn in them', themed.base === themeColors(THEME).base, themed.base);
  ok(
    'the page asks for these, before any script is in, and for nothing more',
    same(themed.asked.slice().sort(), [ROOM, 'config.json', `emotes.json?room=${ROOM}`, 'room.css', 'room.js', 'ui-base.css', 'ui-base.js', 'material-icons.woff2'].sort()), // prettier-ignore
    themed.asked
  );
  ok('signed out: the default ones', same((await first(room, { kept: WITH_COLORS })).colors, []));
  const broken: Kept = [...SIGNED_IN, [`wp_room_set:${ROOM}`, '{"v":{"wp_room_theme":"{\\"--wp-w\\":5}"}}']];
  ok('something else kept there: the default ones', same((await first(room, { kept: broken })).colors, []));

  // -- picked in Settings, in the room --
  const { p, sent, close } = await open('/room/' + ROOM, { kept: SIGNED_IN, device: 'light' });
  await p.waitForFunction(() => window.__wpRoomApp?.joined);
  const ink = () => p.$eval('#wp-mename', e => getComputedStyle(e).color),
      bright = () => p.evaluate(() => (getComputedStyle(document.body).color.match(/[\d.]+/g) ?? ['NaN']).slice(0, 3).reduce((a, b) => a + +b, 0)); // prettier-ignore
  // [what the page is, what is marked, what is kept]
  const mode = () =>
    p.evaluate(() =>
      [
        getComputedStyle(document.documentElement).getPropertyValue('--wp-scheme').trim(),
        [...document.querySelectorAll('#wp-mode :checked')].map(b => b.getAttribute('data-mode')).join('+'),
        localStorage.getItem('wp_mode')
      ].join()
    );
  const is = async (what: string, want: string) => {
    await p
      .waitForFunction(
        w => getComputedStyle(document.documentElement).getPropertyValue('--wp-scheme').trim() === w,
        want.split(',')[0]
      )
      .catch(() => {});
    ok('mode: ' + what, (await mode()) === want, await mode());
  };
  const pick = (m: string) => p.click(`#wp-mode [data-mode="${m}"]`);
  await p.evaluate(() => window.__wpHost.openSettings('you'));
  await p.click('#wp-set-jump [data-for="wp-set-appearance"]');
  await p.waitForSelector('#wp-mode [data-mode="light"]');
  await is('no choice: dark, on a light device too', 'dark,dark,');
  const nameColor = () => p.$eval('#wp-mename', e => e.style.getPropertyValue('--wp-name'));
  const was = { ink: await ink(), text: await bright(), sent: sent.length, name: await nameColor() };
  await pick('light');
  await is('Light: at once, and kept', 'light,light,light');
  ok('mode: ...the text is dark', was.text > 600 && (await bright()) < 120, [was.text, await bright()]);
  ok(
    'mode: ...a name in its color is darkened, the color itself is left alone',
    (await ink()) !== was.ink && (await nameColor()) === was.name,
    await ink()
  );
  const swatch = await p.$eval(
    '#wp-roomcolors .wp-swatch-bg input',
    e => e.parentElement && getComputedStyle(e.parentElement).backgroundColor
  );
  ok('mode: ...the room’s background is shown as this page has it', swatch === `rgb(${themeColors(null).light.base})`, swatch); // prettier-ignore
  ok('mode: ...nobody is told', sent.length === was.sent, sent.slice(was.sent));
  await pick('auto');
  await is('Match my device: a light one', 'light,auto,auto');
  await p.emulateMedia({ colorScheme: 'dark' });
  await is('...turns dark with it', 'dark,auto,auto');
  await p.emulateMedia({ colorScheme: 'light' });
  await is('...and light again', 'light,auto,auto');
  await p.emulateMedia({ colorScheme: 'dark' });
  await is('(dark)', 'dark,auto,auto');
  const other = await p.context().newPage(); // (another tab of the same browser)
  await other.goto(srv.url + '/help.html');
  await other.evaluate(() => localStorage.setItem('wp_mode', 'light'));
  await is('picked in another tab: here too', 'light,light,light');
  await other.close();
  await pick('dark');
  await is('Dark again: nothing kept', 'dark,dark,');
  ok('mode: ...the name in its color', (await ink()) === was.ink, await ink());
  await p.keyboard.press('Escape');

  // -- a slider of the bar gives the keyboard back to the player once the mouse lets go --
  const focused = () => p.evaluate(() => document.activeElement?.id || '');
  for (const id of ['wp-vol', 'wp-seek']) {
    const box = await p.locator('#' + id).boundingBox();
    if (!box) throw new Error('out of sight: ' + id);
    await p.mouse.click(box.x + box.width / 3, box.y + box.height / 2);
    ok(`${id}: a click leaves the keys to the player`, (await focused()) !== id);
    await p.mouse.move(box.x + box.width / 3, box.y + box.height / 2);
    await p.mouse.down();
    await p.mouse.move(box.x + box.width / 2, box.y - 60, { steps: 4 });
    await p.mouse.up();
    ok(`${id}: ...and so does a drag that ends beside it`, (await focused()) !== id);
    await p.focus('#' + id);
    await p.keyboard.press('ArrowRight');
    ok(`${id}: by keyboard it keeps them`, (await focused()) === id, await focused());
    await p.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  }
  const loud = () => p.locator('#wp-vol').inputValue();
  await p.locator('#wp-vol').click({ position: { x: 20, y: 5 } });
  const before = await loud();
  await p.keyboard.press('ArrowUp');
  ok('a key after a click on the volume is the player’s', +(await loud()) === +before + 5, [before, await loud()]);
  await close();

  const inRoom = async (o: Opened = {}) => {
    const page = await open('/room/' + ROOM, { kept: SIGNED_IN, ...o });
    await page.p.waitForFunction(() => window.__wpRoomApp?.joined);
    return page;
  };
  // -- a phone's window --
  for (const name of ['Test room', 'The very long name of a room that somebody made for the holidays'])
    for (const width of [320, 390, 430, 640, 700]) {
      const room = await inRoom({ size: [width, 800], joined: { meta: { name, by: 'alice', created: 1 } } });
      await room.p.evaluate(() => {
        const title = document.getElementById('wp-title');
        if (!title) throw new Error('no title');
        title.textContent = 'A Show With A Name: S1:E12 · The One That Goes On';
      });
      const wide = await room.p.evaluate(() => document.scrollingElement?.scrollWidth ?? NaN);
      ok(`the room fits ${width} px, with ${name.length} letters in its name`, wide <= width, wide);
      const out = await room.p.evaluate(() =>
        [...document.querySelectorAll('#wp-top button, #wp-top a, #wp-top input')]
          .filter(b => b.getClientRects().length && b.getBoundingClientRect().right > innerWidth)
          .map(b => b.id || b.className)
      );
      ok(`...and all of its header is in it (${width} px)`, !out.length, out);
      await room.close();
    }

  // -- the search, and the bar in full screen --
  const at = await inRoom();
  await at.p.evaluate(() => {
    const R = window.__wpRoomApp;
    window.did = [];
    R.startItem = (...a) => void window.did.push(['startItem', ...a]);
    R.openSettings = (...a) => void window.did.push(['openSettings', ...a]);
  });
  const did = () => at.p.evaluate(() => JSON.stringify(window.did.splice(0)));
  const found = () => at.p.$eval('#wp-results', (list: HTMLElement) => !list.hidden);
  await at.p.fill('#wp-search', 'harbor');
  await at.p.waitForSelector('#wp-results .wp-res');
  await at.p.click('#wp-search');
  ok('search: a press on its field leaves the results', await found());
  await at.p.click('#wp-showsbtn');
  ok('search: a press beside the results shuts them', !(await found()));
  const pressed = await did();
  ok('search: ...and is one', /openSettings/.test(pressed), pressed);
  await at.p.fill('#wp-search', 'harbor');
  await at.p.waitForSelector('#wp-results .wp-res');
  await at.p.click('#wp-results .wp-res button');
  const picked = await did();
  ok('search: a press on one plays it', picked === '[["startItem","m1",false]]' && !(await found()), picked);

  await at.p.click('#wp-fs');
  await at.p.waitForSelector('body.wp-fs');
  await at.p.click('#wp-vol');
  const gone = await at.p.waitForSelector('body.wp-idle', { timeout: 6000 }).catch(() => null);
  ok('full screen: the bar goes after a click on the volume, as after any other', !!gone);
  await at.close();

  // -- a phone, by finger --
  if (BROWSER !== 'firefox') {
    const phone: Opened = { size: [390, 700], phone: true },
      mob = await inRoom(phone);
    await mob.p.fill('#wp-search', 'harbor');
    await mob.p.waitForSelector('#wp-results .wp-res');
    const list = await mob.p.locator('#wp-results').boundingBox();
    ok('phone: what a search found is in the window', !!list && list.x >= 0 && list.x + list.width <= 390, list);
    ok('phone: no Fullscreen where there is none', !(await mob.p.isVisible('#wp-fs')));
    await mob.p.evaluate(() => window.__wpOverlay.chat());
    const small = await mob.p.evaluate(() =>
      [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')]
        .filter(
          e => !/^(checkbox|radio|range|color|file)$/.test(e.type) && parseFloat(getComputedStyle(e).fontSize) < 16
        )
        .map(e => e.id || e.className || e.placeholder)
    );
    ok('phone: Safari zooms in on a field of letters under 16 px, and stays there', !small.length, small);
    await mob.close();
    const items = [1, 2, 3, 4, 5, 6].map(n => ({
      Id: 'm' + n,
      Type: 'Movie',
      Name: 'Movie ' + n,
      ProductionYear: 2001
    }));
    const many = await open('/', { ...phone, kept: SIGNED_IN, items });
    await many.p.waitForSelector('.wp-card-pic');
    const wide = await many.p.evaluate(() =>
      [...document.querySelectorAll('.wp-card')].map(c => {
        const pic = c.querySelector('.wp-card-pic')?.getBoundingClientRect().width ?? NaN;
        return Math.round(pic - c.getBoundingClientRect().width);
      })
    );
    ok('phone: a card’s picture is as wide as its card', wide.length > 1 && wide.every(px => px === 0), wide);
    await many.close();
  }

  // -- New room --
  const start = await open('/', { kept: SIGNED_IN }),
    made = () => start.asked.filter(a => a === '/rooms').length;
  // (an address that answers with nothing leaves the page as it is on its way there)
  await start.p.context().route('**/room/' + ROOM, async route => {
    start.asked.push('the room');
    await route.fulfill({ status: 204 });
  });
  await start.p.click('#wp-newroom');
  await start.p.fill('#wp-edit input', 'Friday');
  const create = start.p.locator('#wp-edit .wp-ed-foot .wp-primary');
  await create.click();
  for (let i = 0; i < 100 && !start.asked.includes('the room'); i++) await start.p.waitForTimeout(20);
  ok('New room: on its way there, its button stays off', (await create.getAttribute('aria-disabled')) === 'true');
  await create.click({ force: true });
  await start.p.waitForTimeout(50);
  ok('New room: ...and makes no second one', made() === 1, made());
  // (Back: the browser may still have this page as it was)
  await start.p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await start.p.waitForSelector('#wp-edit', { state: 'detached', timeout: 3000 }).catch(() => {});
  ok('New room: back on this page, the form is done with', (await start.p.locator('#wp-edit').count()) === 0);
  await start.close();

  // -- the tab is closed (what it asks for then gets past no route: it is gone) --
  pages[ROOM] = fs.readFileSync(path.join(WEB_DIST, 'room.html'), 'utf8');
  pages['config.json'] = JSON.stringify({ jellyfinPublicUrl: srv.url + '/jf' });
  const stopped = () => heard.includes('/jf/Sessions/Playing/Stopped'),
    closed = BROWSER === 'firefox' ? 12 : 2; // (Firefox ends a script of a closing tab, not always the same one)
  let missed = 0;
  for (let n = 0; n < closed; n++) {
    heard.length = 0;
    const last = await (await browser.newContext()).newPage();
    await last.goto(srv.url + '/room/' + ROOM);
    await last.waitForFunction(() => window.__wpRoomApp.JF);
    await last.evaluate(() => {
      const P = { reported: true, item: 'm1', ms: { Id: 'm1' }, v: document.createElement('video') };
      Object.assign(window.__wpRoomApp, { P });
    });
    await last.close();
    for (let i = 0; i < 50 && !stopped(); i++) await new Promise(r => setTimeout(r, 20));
    if (!stopped()) missed++;
    await last.context().close();
  }
  ok('a tab closed while it plays: Jellyfin hears Stopped', !missed, `not ${missed} times of ${closed}`);
} catch (e) {
  fails.push('threw ' + String((e instanceof Error && e.stack) || e));
}
await browser.close();
srv.close();
console.log(fails.length ? 'FAIL room page\n  ' + fails.join('\n  ') : 'ok   room page');
process.exit(fails.length ? 1 : 0);
