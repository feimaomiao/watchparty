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
// Not in run-tests.sh: .github/workflows/e2e.yml runs it. It needs the throwaway Jellyfin's two accounts and no media:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh   (WP_SPTEST_URL for one somewhere else)
//   node tests/e2e_room/room_colors.ts [screenshot-dir]
import type { Page } from 'playwright';
import { listOf, shape, text } from '../../web/src/shared/shape.ts';
import * as L from './lib.ts';

declare global {
  interface Window {
    /** watchColors: the page's accents and its modes, in the order they came. */
    __accents: string[];
    __modes: string[];
    /** Until the next load: a mark, and what the pop-ups said of colors. */
    __same?: boolean;
    __said: string[];
  }
}

const shot = L.camera(process.argv[2]); // a folder: home.png, newroom.png, settings.png… go there
const readRooms = shape({ rooms: listOf(shape({ name: text }, { theme: (x: unknown) => x })) }, {});

// What a page is drawn in, from its first line on: every accent <html> is given, and every one a frame was
// painted with once the body has something to see
function watchColors() {
  const seen: string[] = (window.__accents = []),
    modes: string[] = (window.__modes = []);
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

const srv = await L.serve({ sevenTv: { enabled: false } });
const browser = await L.launch();
try {
  const [ta, tb] = [await L.login('wp-alice'), await L.login('wp-bob')];
  const newPage = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
      p = await ctx.newPage();
    p.setDefaultTimeout(10000);
    await p.addInitScript(watchColors);
    return p;
  };
  const A = await newPage(),
    B = await newPage();
  const AMBER = '255, 180, 84',
    BLUE = '147, 181, 255',
    ROSE = '247, 161, 207',
    LEMON = '238, 219, 108';
  const accent = (p: Page) =>
    p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--wp-accent-rgb').trim());
  const back = (p: Page) => p.evaluate(() => getComputedStyle(document.body).getPropertyValue('--wp-base-rgb').trim());
  const turns = (p: Page, c: string) => L.until(async () => (await accent(p)) === c, 5000);
  // (what a page is drawn in, once it has drawn a frame: right after a load it may not have)
  const drawn = (p: Page) => p.waitForFunction(() => window.__accents.length && window.__modes.length);
  const accents = (p: Page) => drawn(p).then(() => p.evaluate(() => window.__accents));
  const cards = () =>
    fetch(srv.url + '/rooms.json', { headers: { 'X-Jellyfin-Token': ta } })
      .then(r => r.json())
      .then(r => readRooms(r)?.rooms ?? []);

  // 1. the homepage, and New room's own pick
  await L.signIn(A, ta, srv.url + '/');
  L.ck('1 the sign-in and an empty homepage: amber', (await accents(A)).join('; ') === AMBER, await accents(A));
  await L.makeRoom(srv, ta, { name: 'Plain room' });
  await A.goto(srv.url + '/');
  await A.waitForSelector('.wp-hero-title:has-text("Plain room")');
  L.ck('1 a room nobody picked colors for: amber', (await accent(A)) === AMBER);
  await A.click('#wp-newroom');
  L.ck('1 New room: a color no room has, on the page', await turns(A, BLUE), await accent(A));
  await A.click('#wp-editor .wp-ed-more > summary');
  await shot(A, 'newroom.png');
  await A.click('#wp-editor .wp-ed-foot button:not(.wp-primary)');
  L.ck('1 Cancel puts it back', await turns(A, AMBER), await accent(A));

  // 2. the room opens in it
  await A.click('#wp-newroom');
  await A.fill('#wp-editor .wp-ed-name', 'Color check');
  await A.click('#wp-editor .wp-ed-foot .wp-primary');
  await A.waitForURL(/\/room\//);
  const url = A.url();
  const inRoom = (p: Page) =>
    p.waitForFunction(() => window.__wpRoomApp && window.__wpRoomApp.joined, null, { timeout: 15000 });
  await inRoom(A);
  await L.sleep(500);
  L.ck('2 her new room opens in its color, never amber', (await accents(A)).join('; ') === BLUE, await accents(A));
  const card = (await cards()).find(c => c.name === 'Color check');
  L.ck('2 the server has it', !!card && JSON.stringify(card.theme) === '{"accent":"#93b5ff"}', card && card.theme);
  await L.signIn(B, tb, url);
  await inRoom(B);
  L.ck('2 he comes in: amber to sign in, then the room’s', await turns(B, BLUE), await accents(B));

  // 3. a pick in Settings, live
  for (const p of [A, B]) {
    await p.waitForSelector('.wp-dock .wp-btn', { timeout: 15000 });
    if (!(await p.evaluate(() => document.body.classList.contains('wp-chat-docked'))))
      await p.click('.wp-dock .wp-btn');
    await p.waitForSelector('.wp-panel [data-wp="input"]', { state: 'visible', timeout: 8000 });
    await p.evaluate(() => {
      window.__same = true; // (gone after a reload)
      window.__said = [];
      new MutationObserver(() => {
        const t = document.body.innerText.match(/\S+ changed the room's colors/g);
        if (t) window.__said.push(...t);
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
  }
  const settings = (p: Page) => p.evaluate(() => window.__wpHost.openSettings('room'));
  await settings(A);
  await A.click('#wp-roomcolors .wp-swatch[title="Rose"]');
  L.ck('3 her page: at once', (await accent(A)) === ROSE, await accent(A));
  L.ck('3 his page: by itself', await turns(B, ROSE), await accent(B));
  const chat = await B.$eval('.wp-panel', e => getComputedStyle(e).getPropertyValue('--wp-accent'));
  L.ck('3 ...without a reload, his chat too', !!(await B.evaluate(() => window.__same)) && chat.includes(ROSE), chat);
  const said = await L.until(async () => (await B.evaluate(() => window.__said))[0], 6000);
  L.ck('3 a pop-up says who', said === "wp-alice changed the room's colors", said);
  L.ck('3 ...not on her own page', !(await A.evaluate(() => window.__said.length)));
  await shot(A, 'settings.png');
  await shot(B, 'room.png');

  // 4. his drag, her pick meanwhile
  await settings(B);
  const PICKER = '#wp-roomcolors .wp-swatch-bg input';
  const drag = (hex: string) =>
    B.$eval(
      PICKER,
      (i: HTMLInputElement, v) => {
        i.focus();
        i.value = v;
        i.dispatchEvent(new Event('input', { bubbles: true }));
      },
      hex
    );
  const [hers0, his0] = [await back(A), await back(B)];
  await drag('#103050');
  const his1 = await back(B);
  await L.sleep(500);
  L.ck('4 a drag: on his page only', his1 !== his0 && (await back(A)) === hers0, [his0, his1]);
  await A.click('#wp-roomcolors .wp-swatch[title="Lemon"]');
  L.ck(
    '4 her accent comes in under it, his drag stays',
    (await turns(B, LEMON)) && (await back(B)) === his1,
    await back(B)
  );
  await B.$eval(PICKER, i => i.dispatchEvent(new Event('change', { bubbles: true })));
  const both = await L.until(async () => (await back(A)) === his1 && (await accent(A)) === LEMON, 5000);
  L.ck('4 the picker closed: both have both', both && (await accent(B)) === LEMON && (await back(B)) === his1);
  await shot(B, 'background.png');

  // 5. a reload
  await B.reload();
  await inRoom(B);
  await L.sleep(500);
  L.ck(
    '5 a reload keeps them, never amber',
    (await accents(B)).join('; ') === LEMON && (await back(B)) === his1,
    await accents(B)
  );
  await B.goto(srv.url + '/');
  await B.waitForSelector('.wp-hero-title:has-text("Color check")');
  L.ck('5 the homepage: the featured room’s', (await turns(B, LEMON)) && (await back(B)) === his1, await accent(B));
  await shot(B, 'home.png');

  // 6. light mode
  // what an area is drawn on, light or dark, by the text color it gives what is in it
  const area = (p: Page, sel: string) =>
    p.$eval(sel, e => {
      const [r = NaN, g = NaN, b = NaN] =
          getComputedStyle(e)
            .color.match(/[\d.]+/g)
            ?.map(Number) ?? [],
        sum = r + g + b;
      return sum < 384 ? 'light' : sum >= 384 ? 'dark' : 'no color';
    });
  const areas = async (p: Page) => ({
    header: await area(p, '#wp-top'),
    bar: await area(p, '#wp-bar'),
    chat: await area(p, '.wp-panel'),
    picture: await area(p, '#wp-stage'),
    dock: await area(p, '.wp-dock')
  });
  const LIGHT = JSON.stringify({ header: 'light', bar: 'light', chat: 'light', picture: 'dark', dock: 'dark' }),
    DARK = LIGHT.replace(/light/g, 'dark');
  const shows = async (p: Page) => JSON.stringify(await areas(p));
  const modes = (p: Page) => drawn(p).then(() => p.evaluate(() => window.__modes.join('; ')));
  const lights = (p: Page) => L.until(async () => /light$/.test(await modes(p)), 5000);
  const chatOn = (p: Page) => p.waitForSelector('.wp-panel [data-wp="input"]', { state: 'visible', timeout: 15000 });
  const openAppearance = async () => {
    await settings(B);
    await B.click('.wp-set-go[data-for="wp-set-appearance"]');
  };
  await B.goto(url);
  await inRoom(B);
  await chatOn(B);
  L.ck('6 no choice: dark', (await shows(B)) === DARK, await areas(B));
  await openAppearance();
  await B.click('#wp-mode [data-mode="light"]');
  L.ck('6 Light: his page, but for the picture and the dock', (await shows(B)) === LIGHT, await areas(B));
  L.ck('6 ...not hers', (await shows(A)) === DARK, await areas(A));
  await shot(B, 'light-settings.png');
  const wants = await B.evaluate(() => window.__wpRoomApp.themeColors(window.__wpRoomApp.roomMeta.theme).light);
  await B.reload();
  await inRoom(B);
  await chatOn(B);
  await L.sleep(500);
  L.ck(
    '6 a reload: light from the first frame, in the room’s colors',
    (await modes(B)) === 'light' && (await accents(B)).join('; ') === wants.accent && (await back(B)) === wants.base,
    [await modes(B), await accents(B), wants]
  );
  await B.click('#wp-settings-close'); // (a reload keeps Settings open, and closes the chat)
  await B.click('.wp-dock .wp-btn');
  await A.click('#wp-settings-close');
  const say = async (p: Page, words: string) => {
    await p.fill('.wp-panel [data-wp="input"]', words);
    await p.press('.wp-panel [data-wp="input"]', 'Enter');
    await B.waitForSelector('.wp-panel .wp-msg:has-text("' + words + '")');
  };
  await say(A, 'Dark here.');
  await say(B, 'Light here.');
  await shot(B, 'light-room.png');
  await B.goto(srv.url + '/');
  await B.waitForSelector('.wp-hero-title:has-text("Color check")');
  L.ck('6 the homepage: light', (await lights(B)) && (await modes(B)) === 'light', await modes(B));
  await shot(B, 'light-home.png');
  await B.click('#wp-newroom');
  await B.click('#wp-editor .wp-ed-more > summary');
  await shot(B, 'light-newroom.png');
  await B.goto(srv.url + '/help.html');
  L.ck('6 the guide: light', (await lights(B)) && (await modes(B)) === 'light', await modes(B));
  await shot(B, 'light-help.png');
  await B.emulateMedia({ colorScheme: 'light' });
  await B.goto(url);
  await inRoom(B);
  await chatOn(B);
  await openAppearance();
  await B.click('#wp-mode [data-mode="auto"]');
  L.ck('6 Match my device: a light one', (await shows(B)) === LIGHT, await areas(B));
  await B.emulateMedia({ colorScheme: 'dark' });
  L.ck('6 ...and when it turns dark', !!(await L.until(async () => (await shows(B)) === DARK, 5000)), await areas(B));
  await B.click('#wp-mode [data-mode="light"]');

  // 7. signed out
  await B.evaluate(() => localStorage.removeItem('wp_room_auth'));
  await B.goto(url);
  await B.waitForFunction(() => !document.getElementById('wp-signin')?.hidden);
  L.ck(
    '7 the sign-in: light too, in the default colors',
    (await modes(B)) === 'light' && (await accents(B)).join('; ') === '127, 80, 4',
    [await modes(B), await accents(B)]
  );
  await shot(B, 'light-signin.png');
  await B.evaluate(() => localStorage.removeItem('wp_mode'));
  await B.reload();
  await B.waitForFunction(() => !document.getElementById('wp-signin')?.hidden);
  L.ck('7 the sign-in is amber, whatever the room’s', (await accents(B)).join('; ') === AMBER, await accents(B));
  await shot(B, 'signin.png');
} catch (e) {
  L.crashed(e);
} finally {
  await browser.close();
  srv.stop();
}
L.finish('room_colors', srv);
