// End-to-end: a room created on the homepage downloads its movies (in parts, or whole), and each room
// keeps its own settings. REAL watchparty (its copy cache on) and the REAL throwaway Jellyfin
// (throwaway_jellyfin.sh). Movie C is an mkv with AC3 first (a conversion, so it comes in
// pieces: 73 MB, 4 MiB parts here), movie A an mp4 that plays as it is (no pieces: it comes whole).
//   1. A creates a room on the homepage: C as Whole movie, A as it comes. Episodes ahead is Off in it,
//      and both still come down; C's pieces become a whole copy, A's original is one
//   2. nothing about Whole movie goes to the server; B, in the same room, has C in parts
//   3. C plays from A's disk with the server's copies cut off
//   4. a second room: its settings are the defaults, whatever the first one's are, and the other way; the
//      storage is one for the browser, and what it can use and has used is logged (telemetry storage)
//   4b. the whole copy the player has ready deleted by hand: it loads again by itself
//   5. partial: C in parts stays within a small storage; Whole movie in it says it doesn't fit; more
//      storage and all of it comes, the parts already here kept
//   6. Download now starts a movie with no quiet wait; a movie deleted here doesn't come back by itself
//   10. a stream whose first loads fail (Jellyfin restarting its encode) recovers with no Retry
//   9. resumed mid-way before the conversion got there (2026-11-25): it streams, the conversion goes on for the download
//   8. Whole movie at Smaller, a room's default quality: a re-encode, coming in as it converts
//   7. Whole movie while it plays: nothing behind the room is dropped, and leaving it makes it a whole copy
// Not in run-tests.sh: .github/workflows/e2e.yml runs it. By hand, with Docker:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh
//   node tests/e2e_room/room_downloads.ts;   afterwards: bash tests/e2e_jellyfin/throwaway_jellyfin.sh down
// HEADED=1 shows the browsers; SHOTS=dir saves screenshots.
import type { BrowserContext, Page } from 'playwright';
import { flaky } from '../e2e_sim/flaky.ts';
import * as L from './lib.ts';

const { player, playing } = L;
const shot = L.camera(process.env.SHOTS);
const PART = 4 * 1048576;
// the test's own knobs (the browser's, not a room's): small parts, a short quiet wait
const knobs = (ctx: BrowserContext, quiet: number) =>
  ctx.addInitScript(
    ({ part, q }) => {
      if (location.origin === 'null') return; // (a new page's about:blank has no storage)
      localStorage.setItem('wp_lc_partsize', String(part));
      if (localStorage.getItem('wp_lc_room_quiet_ms') === null) localStorage.setItem('wp_lc_room_quiet_ms', String(q));
    },
    { part: PART, q: quiet }
  );
// a room made on the homepage (New room, the room editor in its dialog): movies [[title, whole]]
async function create(page: Page, name: string, movies: [title: string, whole: boolean][], server = srv) {
  await page.goto(server.url + '/');
  await page.click('#wp-newroom', { timeout: 15000 });
  await page.waitForSelector('#wp-editor .wp-ed-find input', { timeout: 15000 });
  await page.fill('#wp-editor .wp-ed-name', name);
  for (const [title, whole] of movies) {
    await page.fill('#wp-editor .wp-ed-find input', title);
    await page.waitForSelector('#wp-editor .wp-ed-res [role=option]');
    await page.click('#wp-editor .wp-ed-res [role=option]');
    const row = page.locator('#wp-editor .wp-ed-movie').last();
    await row.waitFor();
    if (whole) await row.locator('select').selectOption('whole');
  }
  await shot(page, 'create-' + name.replace(/\W/g, '') + '.png');
  await page.click('#wp-editor .wp-primary');
  await page.waitForURL(/\/room\/[a-z0-9]+/);
  await joined(page);
  return L.roomId(page);
}
// in the room, its copies part up; the movies here are ~1 Mbps: the original quality, so C is a remux
const joined = (page: Page) =>
  page.waitForFunction(() => window.__wpLocalCopy?.enabled() && window.__wpHost.streamOnly() !== undefined, null, {
    timeout: 20000
  });
const set = (page: Page, k: string, v: string) => page.evaluate(x => window.__wpHost.setPref(x.k, x.v), { k, v });
// Settings at Shows, over the page (Play in it closes it)
const openPanel = (page: Page) => page.evaluate(() => window.__wpHost.openSettings('shows'));
const line = (page: Page, i: number) =>
  page.evaluate(
    n => document.querySelectorAll('#wp-showlist .wp-show')[n]?.querySelector('.wp-show-n')?.textContent ?? '',
    i
  );
const seekTo = (p: Page, s: number) => L.slideTo(p, s, 600);
const status = (page: Page, id: string) =>
  page.evaluate(m => ({ copy: window.__wpLocalCopy.status(m), roll: window.__wpLocalCopy.rollStatus(m) }), id);
// the item's status, once all of it is here as one copy
const whole = (page: Page, id: string, ms: number, step = 1000) =>
  L.until(
    async () => {
      const s = await status(page, id);
      return s.copy.state === 'done' ? s : null;
    },
    ms,
    step
  );
// what's in this browser's private storage: each folder and its files
const disk = (p: Page) =>
  p.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('watchparty-copies'),
      out: { folder: string; files: string[] }[] = [];
    for await (const [folder, h] of root.entries()) {
      if (!(h instanceof FileSystemDirectoryHandle)) continue;
      const files: string[] = [];
      for await (const [f] of h.entries()) files.push(f);
      out.push({ folder, files });
    }
    return out;
  });
// this browser's download settings: Settings at its Downloads (web/src/home/side.tsx; copies/window/ draws
// them), opened, read or changed, and closed again (the sheet would lie over the room)
// (or left up at Shows, if it was)
const withDownloads = async <T>(p: Page, use: () => Promise<T>): Promise<T> => {
  const shows = await p.evaluate(() => !!document.querySelector('.wp-settings-open #wp-set-shows.wp-set-on'));
  await p.evaluate(() => window.__wpHost.openSettings('downloads'));
  await p.waitForSelector('#wp-dlsettings [name="wp-lc-ahead"]', { timeout: 15000 });
  const r = await use();
  if (shows) await openPanel(p);
  else await p.click('#wp-settings-close');
  return r;
};
const controls = (p: Page) =>
  withDownloads(p, () =>
    p.evaluate(() => {
      const select = (sel: string) => document.querySelector<HTMLSelectElement>(sel)?.value;
      return {
        ahead: select('#wp-dlsettings [name="wp-lc-ahead"]'),
        share: document.querySelector<HTMLInputElement>('#wp-dlsettings [name="wp-lc-stream-share"]')?.checked,
        budget: select('#wp-dlsettings [name="wp-lc-budget"]'),
        quality: select('#wp-quality')
      };
    })
  );
// {name: value} for Settings' controls (a tick: true/false), one after the other
interface Downloads {
  'wp-lc-ahead'?: string;
  'wp-lc-budget'?: string;
  'wp-lc-stream-share'?: boolean;
}
const setDownloads = (p: Page, vals: Downloads) =>
  withDownloads(p, async () => {
    for (const [name, value] of Object.entries<string | boolean>({ ...vals })) {
      const control = `#wp-dlsettings [name="${name}"]`;
      if (typeof value === 'boolean') await p.setChecked(control, value);
      else await p.selectOption(control, value);
    }
  });

const srv = await L.serve();
const browser = await L.launch(L.AUTOPLAY);
const stops: (() => void)[] = [];
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  const movieC = await L.itemId(ta, 'WP Test C', 'Movie'),
    movieA = await L.itemId(ta, 'WP Test A', 'Movie');
  L.ck('fixtures', !!movieC && !!movieA, { movieC, movieA });
  if (!movieC || !movieA) throw new Error('no movies to download');
  for (const m of [movieC, movieA]) await L.setPlace(ta, m);
  const page = async (n: string, quiet: number) => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    await knobs(ctx, quiet);
    const p = await ctx.newPage();
    L.logErrors(p, n);
    return p;
  };
  const A = await page('A', 6000); // (time to set the room's quality before it starts)

  // 1. create a room: C whole, A as it comes
  const posted: string[] = [];
  A.on('request', q => {
    if (q.method() === 'POST' && /\/rooms$/.test(q.url())) posted.push(q.postData() ?? '');
  });
  await L.signIn(A, ta, srv.url + '/');
  const room1 = await create(A, 'Movie night', [
    ['WP Test C', true],
    ['WP Test A', false]
  ]);
  await set(A, 'wp_lc_quality', 'full');
  await set(A, 'wp_lc_ahead', '0');
  await openPanel(A);
  const shows = await L.until(
    () =>
      A.evaluate(() => {
        const s = window.__wpRoom._debug.shows();
        return s?.length === 2 ? s : null;
      }),
    10000
  );
  L.ck('1 the room lists both movies', !!shows, shows);
  L.ck(
    '1 Whole movie was kept for C, not for A',
    JSON.stringify(await A.evaluate(ids => ids.map(i => window.__wpLocalCopy.whole(i)), [movieC, movieA])) ===
      '[true,false]'
  );
  const c1 = await whole(A, movieC, 90000);
  L.ck(
    '1 C: the whole movie came down and is a whole copy (Episodes ahead Off)',
    !!c1,
    c1 || [await status(A, movieC), await line(A, 0)]
  );
  const a1 = await whole(A, movieA, 90000);
  L.ck('1 A (plays as it is): its original came down, whole', !!a1, a1 || [await status(A, movieA), await line(A, 1)]);
  const d1 = await disk(A);
  L.log('  disk', JSON.stringify(d1.map(d => [d.folder, d.files.length])));
  const dc = d1.filter(d => /in pieces/.test(d.folder));
  L.ck(
    '1 C is here once: one folder, its parts and nothing else',
    dc.length === 1 && dc.every(d => d.files.length === 18 && d.files.every(f => /^p\d+$/.test(f))),
    dc.map(d => d.files)
  );
  L.ck(
    '1 the panel says so',
    /whole movie is downloaded/.test(await line(A, 0)) && /whole movie is downloaded/.test(await line(A, 1)),
    [await line(A, 0), await line(A, 1)]
  );
  await shot(A, 'panel-whole.png');

  // 2. whole is this browser's, not the room's
  L.ck(
    '2 nothing of it was sent to the server',
    /"Movie night"/.test(posted.join()) && !/whole/i.test(posted.join()),
    posted
  );
  const B = await page('B', 600000);
  await L.signIn(B, tb, srv.url + '/room/' + room1);
  await joined(B);
  L.ck(
    '2 B, in the same room, has C in parts',
    (await B.evaluate(i => window.__wpLocalCopy.whole(i), movieC)) === false
  );
  const b2 = await controls(B);
  L.ck("2 B's settings are B's: the defaults", b2.ahead === '2' && b2.budget === '10' && b2.share === true, b2);
  await B.close();

  // 3. it plays from the disk, the server's copies cut off
  await A.route(/\/copies\//, r => r.abort());
  await A.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
  const p3 = await playing(A, x => x.item === movieC, 30000);
  L.ck(
    "3 C plays from this browser's whole copy, with no server",
    p3 && p3.kind === 'file' && p3.method === 'DirectPlay' && !p3.roll,
    p3 || (await player(A))
  );
  L.ck('3 the title says your copy', /· your copy$/.test(await L.textOf(A, '#wp-title')));
  await seekTo(A, 400);
  const p3b = await playing(A, x => x.t >= 399, 15000, 300);
  L.ck('3 a seek in it plays', !!p3b, p3b || (await player(A)));
  await A.unroute(/\/copies\//);

  // 4. a second room has its own settings
  await setDownloads(A, { 'wp-lc-ahead': '5', 'wp-lc-budget': '40', 'wp-lc-stream-share': false });
  await A.$eval('#wp-quality', (e: HTMLSelectElement) => {
    e.value = '4000000';
    e.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const set1 = await controls(A);
  await A.reload();
  await joined(A);
  L.ck(
    "4 a reload keeps the room's settings",
    JSON.stringify(await controls(A)) === JSON.stringify(set1) &&
      set1.ahead === '5' &&
      set1.budget === '40' &&
      set1.share === false,
    [set1, await controls(A)]
  );
  const room2 = await create(A, 'Another night', [['WP Test C', false]]);
  const s4 = await controls(A);
  L.ck(
    '4 another room starts with the defaults',
    room2 !== room1 && s4.ahead === '2' && s4.share === true && s4.quality === '0',
    s4
  );
  L.ck('4 ... and C in parts there', (await A.evaluate(i => window.__wpLocalCopy.whole(i), movieC)) === false);
  const used4 = await L.until(
    () =>
      A.evaluate(() => {
        const n = window.__wpLocalCopy.usedBytes();
        return n > 100e6 ? n : null;
      }),
    10000
  ); // (once the index is read)
  L.ck(
    "4 the storage is the browser's: the same limit, and the first room's copies in it",
    s4.budget === '40' && !!used4,
    [s4.budget, used4]
  );
  await openPanel(A);
  await setDownloads(A, { 'wp-lc-budget': '20', 'wp-lc-ahead': '3' });
  await A.goto(srv.url + '/room/' + room1);
  await joined(A);
  L.ck(
    '4 the first room is as it was, but for the storage',
    JSON.stringify(await controls(A)) === JSON.stringify({ ...set1, budget: '20' }),
    await controls(A)
  );
  const used1 = await L.until(
    () =>
      A.evaluate(() => {
        const n = window.__wpLocalCopy.usedBytes();
        return n > 0 ? n : null;
      }),
    10000
  ); // (once the index is read)
  L.ck('4 ... its copies counted in the storage', !!used1 && used1 > 100e6, used1);
  const stor = await L.until(() => {
    const l = srv.grep(/telemetry storage user=wp-alice /);
    return l.length ? l : null;
  }, 15000);
  // 4b. 2026-11-25: the whole copy the player has ready, deleted by hand: it loads again (pieces or a stream), no failure
  const p4b = await playing(A, x => x.item === movieC && x.kind === 'file', 30000);
  L.ck("4b the room's player has the whole copy ready", !!p4b, p4b || (await player(A)));
  await A.evaluate(m => window.__WP_LC_TEST__.removeMany([m]), movieC);
  const g4b = await playing(A, x => x.item === movieC && x.kind !== 'file', 45000);
  L.ck(
    '4b deleted under it: the player loads again by itself, from pieces or a stream',
    !!g4b && !(await A.evaluate(() => window.__wpRoom._debug.sent().failed)),
    g4b || (await player(A))
  );
  L.ck(
    '4b ... as a fallback, from its pieces',
    L.rowsOf(srv, 'play').some(r => r.srcKind === 'pieces' && r.trigger === 'fallback' && r.action === 'ok'),
    L.rowsOf(srv, 'play')
      .slice(-3)
      .map(r => [r.srcKind, r.reason, r.action])
  );
  L.ck(
    '4 the server logged what the browser can use and has used',
    stor?.some(l => /can=\d+MB used=\d+MB free=\d+MB copies=1\d\dMB limit=\d+MB left=\d+MB.* reason=start/.test(l)),
    stor?.slice(-2)
  );
  await A.close();

  // 5. in parts, in a small storage; then whole
  const C = await page('C', 5000);
  await L.signIn(C, ta, srv.url + '/');
  await create(C, 'Small disk', [['WP Test C', false]]);
  await set(C, 'wp_lc_quality', 'full');
  await set(C, 'wp_lc_budget_gb', '0.03'); // 32 MB
  await openPanel(C);
  const p5 = await L.until(
    async () => {
      const s = await status(C, movieC);
      return s.roll && !s.roll.open && s.roll.held > 4 * PART ? s : null;
    },
    60000,
    1000
  );
  L.ck(
    '5 in parts: a window, within the storage',
    p5?.roll && p5.roll.held <= 0.03 * 1073741824 + PART && p5.copy.state === 'none',
    p5 || (await status(C, movieC))
  );
  await shot(C, 'panel-parts.png');
  await C.locator('#wp-showlist .wp-whole').selectOption('whole');
  const no5 = await L.until(
    async () => {
      const l = await line(C, 0);
      return /needs .* more than Storage/.test(l) ? l : null;
    },
    40000,
    1000
  );
  L.ck(
    "5 Whole movie that doesn't fit: the panel says what it needs",
    !!no5,
    no5 || [await line(C, 0), await status(C, movieC)]
  );
  const w5 = await status(C, movieC);
  L.ck(
    '5 ... and it stays in parts',
    w5.roll && w5.roll.held <= 0.03 * 1073741824 + PART && w5.copy.state === 'none',
    w5
  );
  const fetched: number[] = [];
  C.on('request', q => {
    const m = /\/copies\/file\?.*&from=(\d+)&to=/.exec(q.url());
    if (m) fetched.push(Number(m[1]));
  });
  await setDownloads(C, { 'wp-lc-budget': '10' });
  const f5 = await whole(C, movieC, 60000);
  L.ck('5 more storage: all of it, a whole copy', !!f5, f5 || [await line(C, 0), await status(C, movieC)]);
  L.ck(
    "5 the parts already here weren't fetched again",
    f5 && fetched.length > 5 && Math.min(...fetched) >= 7 * PART,
    fetched.slice(0, 5)
  );

  // 6. deleted here: not by itself again; Download now brings it
  await C.evaluate(m => window.__WP_LC_TEST__.removeMany([m]), movieC);
  await L.sleep(12000);
  const g6 = await status(C, movieC);
  L.ck("6 deleted here: it doesn't come back by itself", g6.copy.state === 'none' && !g6.roll, g6);
  await C.evaluate(() => localStorage.setItem('wp_lc_room_quiet_ms', '600000'));
  const n6 = await C.evaluate(() => ({
    dis: document.querySelector('#wp-dlnow')?.matches(':disabled, [aria-disabled="true"]'),
    now: window.__wpLocalCopy.nowState()
  }));
  L.ck('6 Download now can', n6.dis === false && n6.now.can, n6);
  await C.click('#wp-dlnow');
  const f6 = await whole(C, movieC, 60000);
  L.ck('6 ... and it all comes, with no quiet wait', !!f6, f6 || [await line(C, 0), await status(C, movieC)]);
  await C.close();

  // 7. whole, while it plays: parts behind stay; leaving it, it's a whole copy
  const D = await page('D', 600000);
  await L.signIn(D, tb, srv.url + '/');
  await create(D, 'Right now', [['WP Test C', true]]);
  await set(D, 'wp_lc_quality', 'full');
  await openPanel(D);
  await D.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
  const p7 = await playing(D, x => x.roll, 45000);
  L.ck('7 it plays at once, in pieces', !!p7, p7 || (await player(D)));
  await seekTo(D, 420);
  const all7 = await L.until(
    async () => {
      const x = await player(D);
      return x?.roll?.done && x.roll.win && !x.roll.win.want.length && !x.roll.fetching ? { ...x, roll: x.roll } : null;
    },
    60000,
    500
  );
  L.ck("7 all of it came, what's behind the room too", all7 && all7.roll.held > 73e6, all7 || (await player(D)));
  await openPanel(D);
  L.ck(
    '7 ... the panel says so',
    /Whole movie · .* all of it/.test(
      (await L.until(async () => {
        const l = await line(D, 0);
        return /all of it/.test(l) ? l : '';
      }, 8000)) ?? ''
    ),
    await line(D, 0)
  );
  const d7 = await player(D);
  L.ck('7 ... and it plays on', d7?.t && d7.t > 419, d7);
  await D.reload();
  await joined(D);
  const f7 = await playing(D, x => x.kind === 'file', 15000);
  L.ck(
    '7 reloaded with the room on it: a whole copy now, where the room was',
    f7 && f7.method === 'DirectPlay' && !f7.roll && f7.t > 419,
    f7 || (await player(D))
  );
  const g7 = await status(D, movieC);
  L.ck('7 ... saved as one, nothing left in pieces', g7.copy.state === 'done' && !g7.roll, g7);
  await D.close(); // (its player goes on telling Jellyfin that wp-bob is at 7:00, and step 9 has him at 8:20)
  // and the other way out: let go of by the room moving on, with no reload
  const E = await page('E', 600000);
  await L.signIn(E, ta, srv.url + '/');
  await create(E, 'Moves on', [['WP Test C', true]]);
  await set(E, 'wp_lc_quality', 'full');
  await openPanel(E);
  await E.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
  const e7 = await L.until(
    async () => {
      const x = await player(E);
      return x?.roll?.done && x.roll.win && !x.roll.win.want.length && !x.roll.fetching && x.roll.held > 73e6
        ? x
        : null;
    },
    60000,
    500
  );
  L.ck('7 E: all of it came while it was on', !!e7, e7 || (await player(E)));
  await E.fill('#wp-search', 'WP Test A');
  await E.waitForSelector('#wp-results .wp-res button');
  await E.click('#wp-results .wp-res button');
  const h7 = await whole(E, movieC, 20000, 500);
  L.ck('7 the room on another movie: C is a whole copy', !!h7, h7 || (await status(E, movieC)));

  // 8. Smaller (a room's default quality, a re-encode: ~7x real time in production), whole, the storage
  // only just over its estimate: it comes while it converts, nothing dropped on the way
  const F = await page('F', 4000);
  await F.addInitScript(() => localStorage.setItem('wp_lc_cap', '600000'));
  await L.signIn(F, ta, srv.url + '/');
  await create(F, 'Smaller', [['WP Test C', true]]);
  const est = await F.evaluate(
    m =>
      window.__WP_LC_TEST__
        .getPlan(m)
        .then(p => (p.how === 'convert' ? { cap: p.cap, estimate: p.estimate } : { cap: null, estimate: null })),
    movieC
  );
  L.ck('8 it is a re-encode, with an estimate', est.cap && est.estimate && est.estimate > 0, est);
  if (!est.estimate) throw new Error('no estimate to make room for');
  await set(F, 'wp_lc_budget_gb', String((est.estimate * 1.02) / 1073741824));
  await openPanel(F);
  let most = 0,
    dropped = 0,
    conv = 0;
  const f8 = await L.until(
    async () => {
      const s = await status(F, movieC);
      if (s.roll) {
        if (s.roll.held < most) dropped++;
        most = Math.max(most, s.roll.held);
        if (s.roll.open && !s.roll.size) conv++;
      }
      return s.copy.state === 'done' ? s : null;
    },
    240000,
    500
  );
  L.log('  Smaller:', JSON.stringify({ estimate: est.estimate, most, dropped, whileConverting: conv }));
  L.ck('8 parts came and none were dropped', most > 0 && dropped === 0, { most, dropped });
  const l8 = await line(F, 0),
    w8 = await status(F, movieC);
  L.ck(
    '8 whole, or (the conversion outgrew the storage) the panel says what it needs',
    !!f8 || /needs .* more than Storage/.test(l8),
    [l8, w8]
  );
  if (!f8) {
    // the storage raised: the rest comes
    await setDownloads(F, { 'wp-lc-budget': '10' });
    L.ck(
      '8 more storage: the rest comes',
      !!(await L.until(async () => (await status(F, movieC)).copy.state === 'done', 90000, 1000)),
      await status(F, movieC)
    );
  }
  await F.route(/\/copies\//, r => r.abort());
  await F.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
  const p8 = await playing(F, x => x.kind === 'file', 30000);
  L.ck(
    "8 plays from the disk, the server's copies cut off",
    p8 && p8.method === 'DirectPlay' && !p8.roll,
    p8 || (await player(F))
  );

  // 9. 2026-11-25 in production: the room resumes a movie mid-way, Smaller (a re-encode), Whole movie.
  // The player can't play it in pieces yet (not converted that far) and streams; the conversion must go
  // on for the download -- it was stopped, booked again with the same Jellyfin session, came back short,
  // and the server refused the movie (logging "no room"), so the tab converted it from Jellyfin itself
  await L.setPlace(tb, movieC, 500);
  // (the throwaway converts this 10-minute movie in seconds: a second server, its link to Jellyfin's
  // conversions slowed to 150 kB/s, so it's behind the room as a 4K movie's was)
  const slow = await flaky(L.JF, { rate: 150000, isDl: u => /^\/videos\/[0-9a-f-]+\/stream/i.test(u) });
  stops.push(() => slow.close());
  const srv9 = await L.serve({ jellyfinServerUrl: slow.url });
  stops.push(() => srv9.stop());
  const G = await page('G', 4000);
  await G.addInitScript(() => localStorage.setItem('wp_lc_cap', '150000'));
  await L.signIn(G, tb, srv9.url + '/');
  await create(G, 'Resumed', [['WP Test C', true]], srv9);
  await G.evaluate(m => window.__wpRoomApp.startItem(m, true), movieC);
  const p9 = await playing(G, x => x.item === movieC && x.t > 490, 60000);
  const rows9 = L.rowsOf(srv9, 'play').filter(r => r.user === 'wp-bob' && /Test C/.test(r.item || ''));
  L.ck(
    '9 resumed at 8:20 before the conversion got there: it streams',
    p9 && !p9.roll && rows9.some(r => r.reason === 'not-converted'),
    [p9, rows9.map(r => r.reason)]
  );
  await G.click('#wp-pp'); // paused: the download goes on
  // (all here: a whole copy once the player lets go of it -- it holds the parts while the movie is on)
  const f9 = await L.until(
    async () => {
      const s = await status(G, movieC);
      return s.copy.state === 'done' || s.roll?.all ? s : null;
    },
    240000,
    1000
  );
  L.ck('9 the whole movie came down', !!f9, f9 || [await line(G, 0), await status(G, movieC)]);
  const l9 = [...srv9.lines];
  const fetched9 = l9.filter(x => /copy cache: fetching WP Test C from Jellyfin/.test(x));
  L.ck(
    "9 the server converted it once, and kept it (the player's fallback didn't stop it)",
    fetched9.length === 1 && l9.some(x => /copy cache: have WP Test C/.test(x)),
    l9.filter(x => /copy (cache|slot)/.test(x))
  );
  const swaps9 = l9.filter(x => /copy slot (replaced|taken over)/.test(x));
  L.ck('9 the download took the booking over once, and kept it', swaps9.length <= 2, swaps9);
  L.ck(
    '9 no short fetch, no refusal, no tab converting it itself',
    !l9.some(x => /failed after|not fetching .* again|no room|fetches it from Jellyfin itself/.test(x)),
    l9.filter(x => /copy cache/.test(x))
  );

  // 10. 2026-11-25: a stream whose loads fail for a while (Jellyfin restarting its encode): it comes
  // back by itself -- tries spaced out, then one fresh load -- with no Retry to press
  const H = await page('H', 600000);
  await L.signIn(H, ta, srv.url + '/');
  await create(H, 'Shaky stream', [['WP Test C', false]]);
  await H.evaluate(() => window.__wpHost.setStreamOnly(true)); // (nothing from copies: Jellyfin's stream)
  // (the playlist fails for 4 s from the first ask: past hls.js's own retry, so the player's fresh load
  // takes over; hls.js rides out failing segments by itself -- 20 over 45 s, tried here first)
  let bad10 = 0,
    from10 = 0;
  await H.route(/\/videos\/[0-9a-f-]+\/(master|main)\.m3u8/i, r => {
    from10 = from10 || Date.now();
    if (Date.now() - from10 < 4000) {
      bad10++;
      return r.fulfill({ status: 500, body: 'canceled' });
    }
    return r.continue();
  });
  await openPanel(H);
  await H.click('#wp-showlist .wp-show:nth-child(1) .wp-play');
  const p10 = await playing(H, x => x.item === movieC, 120000);
  // (the rows reach the server a moment after the page plays)
  const mine10 = () =>
    L.rowsOf(srv, 'play').filter(
      r => r.srcKind === 'transcode' && /Test C/.test(r.item || '') && r.user === 'wp-alice'
    );
  await L.until(() => mine10().some(r => r.action === 'ok'), 15000);
  const rows10 = mine10().map(r => ({ action: r.action, trigger: r.trigger, detail: r.detail }));
  L.ck(
    '10 the stream plays in the end, by itself, after ' + bad10 + ' failed loads',
    !!p10 && bad10 > 0 && !(await H.evaluate(() => window.__wpRoom._debug.sent().failed)),
    [p10, rows10]
  );
  L.log('  10 rows', JSON.stringify(rows10));
  L.ck(
    "10 ... the player's own fresh load did it, and its row says what stopped the first",
    rows10.some(r => r.trigger === 'retry' && r.action === 'ok') &&
      rows10.some(r => r.action === 'failed' && /500/.test(r.detail || '')),
    rows10
  );
} catch (e) {
  L.crashed(e);
} finally {
  await browser.close();
  srv.stop();
  for (const stop of stops) stop();
}
L.finish('room_downloads', srv);
