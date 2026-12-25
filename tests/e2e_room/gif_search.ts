// End-to-end: GIF search on KLIPY, against the REAL watchparty server and a REAL Jellyfin sign-in (the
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
//   node tests/e2e_room/gif_search.ts [screenshot-dir]
import fs from 'node:fs';
import path from 'node:path';
import type { Page, Route, WebSocketRoute } from 'playwright';
import * as L from './lib.ts';

const SHOTS = process.argv[2]; // a folder: picker.png, chat.png, settings.png… go there
const KEYS = ['MADEUPkey-one_111', 'MADEUPkey-two_222'] as const;

// ---- KLIPY, as its docs have it: 24 GIFs named after the words, then 6 more ----
interface Heard {
  headers: Record<string, string>;
}
interface Search extends Heard {
  key: string | undefined;
  q: string;
  page: number;
  filter: string | null;
  params: string;
}
const asked: Search[] = [];
const pictures: (Heard & { url: string })[] = [];
const strays: string[] = []; // any other request to KLIPY
let mood: 'well' | 'many' | 'away' = 'well'; // 'many': 429; 'away': no answer
const WIDTHS = { hd: 640, md: 498, sm: 220, xs: 90 };
type Size = keyof typeof WIDTHS;
const isSize = (s: string | undefined): s is Size => s !== undefined && s in WIDTHS;
/** How large the nth GIF is in a size. */
const sized = (n: number, size: Size) => ({
  width: WIDTHS[size],
  height: Math.round(WIDTHS[size] * ([0.56, 0.75, 1, 0.56, 1.3][n % 5] ?? NaN))
});
function items(q: string, page: number) {
  return Array.from({ length: page === 1 ? 24 : 6 }, (_, i) => {
    const n = (page - 1) * 24 + i + 1,
      slug = q.replace(/[^a-z0-9]+/gi, '-') + '-' + n;
    const files = (s: Size) => {
      const as = (f: string) => ({
        url: 'https://static.klipy.com/ii/' + slug + '/' + s + '.' + f,
        ...sized(n, s),
        size: 1000
      });
      return { gif: as('gif'), webp: as('webp'), jpg: as('jpg'), mp4: as('mp4'), webm: as('webm') };
    };
    const file = { hd: files('hd'), md: files('md'), sm: files('sm'), xs: files('xs') };
    return { id: 1000 + n, slug, title: q + ' ' + n, type: 'gif', tags: [], blur_preview: '', file };
  });
}
async function klipy(route: Route) {
  const r = route.request(),
    u = new URL(r.url()),
    headers = await r.allHeaders(),
    api = /^\/api\/v1\/([^/]+)\/gifs\/search$/.exec(u.pathname);
  const pic = /^\/ii\/.*-(\d+)\/(hd|md|sm|xs)\.webp$/.exec(u.pathname);
  if (u.host === 'static.klipy.com' && pic && isSize(pic[2])) {
    pictures.push({ url: u.href, headers });
    const it = sized(Number(pic[1]), pic[2]);
    const hue = (Number(pic[1]) * 47) % 360;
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
  const page = Number(u.searchParams.get('page')),
    q = u.searchParams.get('q') ?? '';
  asked.push({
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

const srv = await L.serve({ sevenTv: { enabled: false, setIds: ['global'] } });
const browser = await L.launch();
try {
  const [ta, tb] = [await L.login('wp-alice'), await L.login('wp-bob')];
  // what the pages say, but to KLIPY
  const told: { frames: string[]; requests: string[]; console: string[] } = { frames: [], requests: [], console: [] };
  let online = true; // is he?
  const sockets: WebSocketRoute[][] = []; // his: the page's end and the server's
  const newPage = async (his: boolean) => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    await ctx.route(
      u => /(^|\.)klipy\.com$/i.test(u.hostname),
      route => klipy(route)
    );
    // her /admin page is where a key is typed: what it sends isn't looked at
    ctx.on('request', r => {
      const u = new URL(r.url());
      if (!/(^|\.)klipy\.com$/i.test(u.hostname) && !/^\/admin/.test(u.pathname))
        told.requests.push(r.url() + ' ' + (r.postData() || ''));
    });
    // (Playwright's offline leaves an open socket open, so his goes through here)
    await ctx.routeWebSocket(srv.url.replace('http', 'ws') + '/ws', ws => {
      if (his && !online) {
        void ws.close({ code: 1001 });
        return;
      }
      const server = ws.connectToServer();
      ws.onMessage(m => {
        told.frames.push(String(m));
        server.send(m);
      });
      if (his) sockets.push([ws, server]);
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(10000);
    p.on('console', m => told.console.push(m.text()));
    return p;
  };
  const A = await newPage(false),
    B = await newPage(true),
    pages = [A, B];
  await L.signIn(A, ta, srv.url + '/');
  await L.signIn(B, tb, srv.url + '/');
  const rid = await L.makeRoom(srv, ta, { name: 'gif search' });
  // into the room, with its chat open (it starts closed)
  const enter = async (p: Page) => {
    await p.goto(srv.url + '/room/' + rid);
    await p.waitForSelector('.wp-dock .wp-btn', { timeout: 15000 });
    if (!(await p.evaluate(() => window.__wpHost && document.body.classList.contains('wp-chat-docked'))))
      await p.click('.wp-dock .wp-btn');
    await p.waitForSelector('.wp-panel [data-wp="emotebtn"]', { state: 'visible', timeout: 8000 });
  };
  for (const p of pages) await enter(p);
  const drawn = (p: Page, sel: string) =>
    p.evaluate(
      s =>
        [...document.querySelectorAll<HTMLImageElement>(s)]
          .filter(i => i.naturalWidth > 0)
          .map(i => ({ url: i.src, w: i.offsetWidth, h: i.offsetHeight })),
      sel
    );
  const shot = L.camera(SHOTS);
  const OPEN = '.wp-gs-btn:text-is("More GIFs")',
    WORDS = '.wp-gs input[placeholder="Search KLIPY"]';
  // both rooms' pickers open: is "More GIFs" there?
  const offered = () =>
    Promise.all(
      pages.map(async p => {
        if (!(await p.isVisible('.wp-panel [data-wp="emotepicker"]'))) await p.click('.wp-panel [data-wp="emotebtn"]');
        return p.isVisible('.wp-panel ' + OPEN);
      })
    ).then(x => x.join());
  // `q` in the box of `box`, and what came of it
  const search = async (p: Page, box: string, q: string) => {
    const n = asked.length;
    await p.fill(box + ' ' + WORDS, q);
    await p.press(box + ' ' + WORDS, 'Enter');
    await L.until(() => asked.length > n, 5000);
    const note = async () => (await p.textContent(box + ' .wp-gs [role="status"]')) ?? '';
    await L.until(async () => (await note()) !== 'Searching…', 5000);
    return { asks: asked.slice(n), note: await note() };
  };

  // 1. the key
  L.ck('1 no key: no search', (await offered()) === 'false,false');
  const admin = await A.context().newPage();
  await admin.goto(srv.url + '/admin#chat');
  const saveKey = async (k: string) => {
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
  L.ck(
    '1 saved in /admin: both open rooms have it',
    !!(await L.until(async () => (await offered()) === 'true,true', 8000))
  );
  await shot(admin, 'admin.png');
  await shot(B, 'picker.png');

  // 2. from the picker
  await B.bringToFront();
  await B.click('.wp-panel ' + OPEN);
  await shot(B, 'search-empty.png');
  const s2 = await search(B, '.wp-panel', 'happy dance'),
    q2 = s2.asks[0];
  L.ck(
    '2 KLIPY is told the words, the page and the filter',
    s2.asks.length === 1 &&
      q2?.params === 'content_filter,format_filter,page,per_page,q' &&
      JSON.stringify([q2.key, q2.q, q2.page, q2.filter]) === JSON.stringify([KEYS[0], 'happy dance', 1, 'medium']),
    s2.asks.map(x => [x.params, x.q, x.page, x.filter])
  );
  const small = await L.until(async () => {
    const x = await drawn(B, '.wp-panel .wp-gs .wp-gif-pick img');
    return x.length >= 6 ? x : null;
  }, 8000);
  L.ck(
    '2 small pictures of what it found',
    !!small && small.every(x => /\/sm\.webp$/.test(x.url)),
    small && small.length
  );
  await shot(B, 'search.png');
  await B.click('.wp-panel .wp-gs-more');
  const all = await L.until(
    () => B.evaluate(() => document.querySelectorAll('.wp-panel .wp-gs .wp-gif-pick').length === 30),
    5000
  );
  L.ck('2 More: the next page after the first', !!all && !(await B.isVisible('.wp-panel .wp-gs-more')));
  await B.click('.wp-panel .wp-gs .wp-gif-pick[title="happy dance 3"]');
  const URL3 = 'https://static.klipy.com/ii/happy-dance-3/md.webp',
    inChat = (p: Page) => L.until(async () => (await drawn(p, '.wp-msg--gif img.wp-gif'))[0], 8000);
  const chat = [await inChat(A), await inChat(B)];
  L.ck(
    '2 a click posts it: large in both chats',
    chat.every(x => x && x.url === URL3 && x.h >= 120 && x.h <= 160),
    chat
  );
  await shot(A, 'chat.png');
  await L.sleep(1200); // (history.json is written a second after the last change)
  await enter(A);
  const old = await inChat(A);
  L.ck('2 ...and in hers from the history', !!old && old.url === URL3, old);

  // 3. from the tray
  await B.bringToFront();
  await B.click('[data-wp="stickbtn"]');
  await B.click('.wp-stktray ' + OPEN);
  const s3 = await search(B, '.wp-stktray', 'cat');
  await L.until(async () => (await drawn(B, '.wp-stktray .wp-gs .wp-gif-pick img')).length >= 4, 8000);
  await shot(B, 'tray.png');
  const from = await B.locator('.wp-stktray .wp-gs .wp-gif-pick').nth(1).boundingBox();
  if (!from) throw new Error('no GIF in the tray');
  await B.mouse.move(from.x + 20, from.y + 20);
  await B.mouse.down();
  await B.mouse.move(300, 300, { steps: 5 });
  await B.mouse.up();
  const stuck = [];
  for (const p of pages) stuck.push(await L.until(async () => (await drawn(p, '.wp-stk .wp-stk-img'))[0], 8000));
  L.ck(
    '3 dragged from the tray: over the picture on both screens',
    s3.asks.length === 1 && stuck.every(x => x && x.url === 'https://static.klipy.com/ii/cat-2/md.webp'),
    stuck
  );
  await shot(A, 'sticker.png');

  // 4. the room's filter
  await A.bringToFront();
  await A.evaluate(() => window.__wpHost.openSettings('room'));
  await A.selectOption('.wp-ed-filter', 'high');
  const gone = await L.until(
    () =>
      B.evaluate(() =>
        /filter changed/.test(document.querySelector('.wp-stktray .wp-gs [role="status"]')?.textContent ?? '')
      ),
    8000
  );
  L.ck('4 she changes the filter: what he had found goes', !!gone);
  await A.locator('.wp-ed-filter').scrollIntoViewIfNeeded();
  await shot(A, 'settings.png');
  await A.click('#wp-settings-close');
  await shot(B, 'filter-changed.png');
  const s4 = await search(B, '.wp-stktray', 'cat');
  L.ck('4 his next search carries it', s4.asks.length === 1 && s4.asks[0]?.filter === 'high', s4.asks[0]?.filter);

  // 5. no answer
  mood = 'many';
  const many = await search(B, '.wp-stktray', 'many');
  mood = 'away';
  const away = await search(B, '.wp-stktray', 'away');
  mood = 'well';
  L.ck(
    '5 he is told why there are none',
    /used up its searches/.test(many.note) && /Can't reach KLIPY/.test(away.note),
    [many.note, away.note]
  );
  await shot(B, 'away.png');

  // 6. another key, while he is offline
  const before = sockets.length;
  online = false;
  await B.context().setOffline(true);
  for (const [ws, server] of sockets) {
    await ws?.close({ code: 1001 }).catch(() => {});
    await server?.close().catch(() => {});
  }
  await saveKey(KEYS[1]);
  const heardNothing = sockets.length === before;
  online = true;
  await B.context().setOffline(false);
  await B.bringToFront();
  // (the chat comes back a while after the page's socket: its own next try)
  const back = await L.until(() => B.evaluate(() => window.__WATCHPARTY_TEST__.state.ws?.readyState === 1), 20000);
  const s6 = await search(B, '.wp-stktray', 'dog');
  L.ck(
    '6 the key changed while he was offline: his next search uses the new one, and only that',
    heardNothing && !!back && s6.asks.length === 1 && s6.asks[0]?.key === KEYS[1],
    { back: !!back, keys: s6.asks.map(x => KEYS.findIndex(k => k === x.key) + 1) }
  );

  // 7. the keys are nowhere else
  const hasKey = (s: string) => KEYS.some(k => s.includes(k));
  const inPages: string[] = [];
  for (const p of pages)
    inPages.push(
      await p.evaluate(() => {
        const T = window.__WATCHPARTY_TEST__,
          held: unknown[] = [...Object.values<unknown>({ ...T }), ...Object.values<unknown>({ ...T.state })];
        return [
          document.documentElement.outerHTML,
          JSON.stringify(localStorage),
          JSON.stringify(sessionStorage),
          document.cookie,
          ...Object.getOwnPropertyNames(window).map(k => {
            try {
              const v: unknown = Reflect.get(window, k);
              return typeof v === 'string' ? v : '';
            } catch {
              return '';
            }
          }),
          ...held.filter(x => typeof x === 'string')
        ].join('\n');
      })
    );
  L.ck(
    '7 in neither page nor its storage',
    inPages.every(s => s.length > 5000 && !hasKey(s))
  );
  L.ck(
    '7 in no chat frame, no request to this server, no console line',
    told.frames.length > 5 && told.requests.length > 20 && !hasKey(Object.values(told).flat().join('\n')),
    { frames: told.frames.length, requests: told.requests.length, console: told.console.length }
  );
  await enter(B); // (a page that goes sends what telemetry it still has)
  await L.sleep(1200);
  const files = fs
      .readdirSync(srv.dir, { recursive: true, encoding: 'utf8' })
      .filter(f => fs.statSync(path.join(srv.dir, f)).isFile()),
    holding = files.filter(f => hasKey(fs.readFileSync(path.join(srv.dir, f), 'latin1')));
  L.ck(
    '7 in no file but config.json (the history, the log and the telemetry were read)',
    holding.join() === 'config.json' &&
      ['history.json', 'telemetry.jsonl', 'watchparty.log'].every(f => files.includes(f)) &&
      !hasKey(srv.lines.join('\n')),
    { holding, files }
  );
  const all7: Heard[] = [...asked, ...pictures],
    ours = new RegExp('wp-(alice|bob)|gif search|' + new URL(srv.url).port + '.*room');
  L.ck(
    '7 KLIPY hears no name, no cookie and no page of this server',
    pictures.length > 20 && all7.every(x => !x.headers.referer && !x.headers.cookie && !ours.test(JSON.stringify(x))),
    { searches: asked.length, pictures: pictures.length }
  );
  L.ck('7 no other request to KLIPY', !strays.length, strays);

  // 8. no key any more
  L.ck('8 (it was still there)', !!(await L.until(async () => (await offered()) === 'true,true', 8000)));
  await saveKey('');
  L.ck('8 cleared: gone from both pages', !!(await L.until(async () => (await offered()) === 'false,false', 8000)));
  const still = [await inChat(A), await inChat(B)];
  L.ck(
    '8 what was posted stays',
    still.every(x => x && x.url === URL3)
  );
  await shot(B, 'cleared.png');
} catch (e) {
  L.crashed(e);
  if (SHOTS)
    for (const [i, c] of browser.contexts().entries())
      await c.pages()[0]?.screenshot({ path: path.join(SHOTS, 'failed-' + 'AB'[i] + '.png') });
} finally {
  await browser.close();
  srv.stop();
}
L.finish('gif_search', srv);
