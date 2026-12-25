// End-to-end: movies in pieces.
// REAL watchparty (its copy cache on) and the REAL throwaway Jellyfin (throwaway_jellyfin.sh).
// Movie C there is an mkv with AC3 first, so its party copy is Jellyfin's conversion -- the one
// kind that comes in pieces. Small parts (4 MiB) and a small budget (32 MB = 8 parts) make the 73 MB,
// 10-minute movie roll the way a 4 GB one does with 32 MiB parts and 10 GB.
//   1. A opens a room on movie C: it plays from pieces (hls.js, the roll's loaders), not a stream
//   2. while it plays, what's held stays within the budget, and parts the room is past are deleted
//   3. a seek far ahead plays at once (fetched from the server's cache), and the window moves there;
//      3b. a call begins during a burst: from then on it is paced while plenty is here
//   4. B joins: pieces too (the server's cache, no second conversion); Settings, Shows lists who holds what
//   5. the room's list takes the movie (+ Movie); a third browser, quiet, downloads its first window
//      ahead, and stops once full
//   6. a link that slows down (Chrome's network throttling), in a call: the pace follows it -- half
//      what the parts at full speed brought, not a fixed ceiling
//   7. Smaller (a re-encode, ~7x real time in production): a fourth browser's copy is still converting
//      when the room seeks past it -- that browser streams the rest, the movie doesn't end, and the
//      server goes on converting
// Not in run-tests.sh: .github/workflows/e2e.yml runs it. By hand, with Docker:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh
//   node tests/e2e_room/movie_pieces.ts;   afterwards: bash tests/e2e_jellyfin/throwaway_jellyfin.sh down
// HEADED=1 shows the browsers.
import type { BrowserContext, Page } from 'playwright';
import type { RollInfo } from '../../web/src/copies/app.ts';
import { PIECES_SAFE_S } from '../../web/src/shared/buffer.ts';
import * as L from './lib.ts';

declare global {
  interface Window {
    /** recordParts: every part since, with its bytes a second. */
    __parts: (NonNullable<RollInfo['last']> & { rate: number })[];
  }
}
const PART = 4 * 1048576,
  BUDGET_GB = 0.03; // 32 MB: 7 parts and a bit
const HELD_MAX = BUDGET_GB * 1073741824 + PART;
const { player, playing } = L;
// the movie's part files in this browser's private storage (OPFS)
const partFiles = (p: Page) =>
  p.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('watchparty-copies');
    const out: string[] = [];
    for await (const [name, h] of root.entries()) {
      if (!(h instanceof FileSystemDirectoryHandle) || !/\(in pieces\)/.test(name)) continue;
      for await (const [f] of h.entries()) out.push(f);
    }
    return out
      .filter(f => /^p\d+$/.test(f))
      .map(f => +f.slice(1))
      .sort((a, b) => a - b);
  });
// The room moved to s seconds, and there. Without the wait a seek made right after is dropped: the server
// takes none made before it had the last one.
async function seekTo(p: Page, s: number) {
  await L.slideTo(p, s, 600);
  const there = await playing(p, x => Math.abs(x.t - s) < 20, 30000, 100);
  if (!there) throw new Error('the room is not at ' + s + ' s: ' + JSON.stringify(await player(p)));
}
/** The first part of what is here, unless nothing is. */
const from = (files: number[]) => files[0] ?? NaN;
// Every part that comes in from here on, in window.__parts: the player only tells the last one, and
// several can come in between two looks at it. The page hears of each as it is in (onChange).
const recordParts = (p: Page) =>
  p.evaluate(() => {
    let last = window.__wpRoom._debug.player()?.roll?.last;
    window.__parts = [];
    window.__wpLocalCopy.onChange(() => {
      const l = window.__wpRoom._debug.player()?.roll?.last;
      if (!l || l === last) return;
      last = l;
      window.__parts.push({ ...l, rate: Math.round((l.bytes / Math.max(1, l.ms)) * 1000) });
    });
  });
const partsIn = (p: Page) => p.evaluate(() => window.__parts);
const setPrefs = (ctx: BrowserContext) =>
  ctx.addInitScript(
    ({ part, gb }) => {
      if (location.origin === 'null') return; // (a new page's about:blank has no storage)
      // (the rooms' settings are each room's own: seeded from these, as for a room from before that)
      localStorage.setItem('wp_room_sets_at', '9e15');
      localStorage.setItem('wp_lc_partsize', String(part));
      localStorage.setItem('wp_lc_budget_gb', String(gb));
      localStorage.setItem('wp_lc_quality', 'full'); // Jellyfin's remux: seconds, not minutes, on the throwaway
      localStorage.setItem('wp_lc_room_quiet_ms', '3000');
    },
    { part: PART, gb: BUDGET_GB }
  );

const srv = await L.serve();
const browser = await L.launch(L.AUTOPLAY);
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  const movieC = await L.itemId(ta, 'WP Test C', 'Movie'),
    movieA = await L.itemId(ta, 'WP Test A', 'Movie');
  L.ck('fixtures', !!movieC && !!movieA, { movieC, movieA });
  if (!movieC) throw new Error('no movie to play');
  // a room opened on a movie starts where its opener left it: from the start, every run
  await L.setPlace(ta, movieC);
  const newPage = async (name: string) => {
    const c = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    await setPrefs(c);
    const p = await c.newPage();
    L.logErrors(p, name);
    return p;
  };
  const A = await newPage('A'),
    B = await newPage('B'),
    C = await newPage('C'),
    D = await newPage('D');
  // D: Smaller, capped so low that Jellyfin re-encodes (the throwaway's movies are ~1 Mbps)
  await D.addInitScript(() => {
    if (location.origin === 'null') return;
    localStorage.setItem('wp_lc_quality', 'small');
    localStorage.setItem('wp_lc_cap', '150000');
  });

  // 1. the movie plays from pieces
  await L.signIn(A, ta, srv.url + '/room?item=' + movieC, L.NO_SHARE);
  const room = await L.roomId(A);
  const p1 = await playing(A, x => x.roll, 45000);
  L.ck(
    '1 movie C plays from pieces (hls.js over the roll), DirectPlay',
    p1 && p1.kind === 'hls' && p1.method === 'DirectPlay',
    p1 || (await player(A))
  );
  L.ck('1 the title says so', /in pieces/.test(await L.textOf(A, '#wp-title')));
  await A.click('#wp-pp');
  await L.until(async () => {
    const t = (await player(A))?.t;
    return t !== undefined && t > 2;
  }, 15000);

  // 2. the window rolls: within the budget; parts the room is past go
  const full = await L.until(
    async () => {
      const roll = (await player(A))?.roll;
      return roll?.done && !roll.fetching && roll.held > 5 * PART ? roll : null;
    },
    60000,
    500
  );
  L.ck('2 a window came in (the server converted it all), within the budget', full && full.held <= HELD_MAX, full);
  // (the room may start where wp-alice left it last run: the window starts at the room's part, never behind)
  const files2 = await partFiles(A),
    at2 = Math.floor((((await player(A))?.t ?? NaN) * 73.6e6) / 600 / PART);
  L.ck(
    "2 the parts are the ones from the room's on, unbroken",
    files2.length >= 5 && from(files2) <= at2 && files2.every((x, i) => x === from(files2) + i),
    { files2, at2 }
  );
  // seek to 200 s: 120 s behind it is ~ byte 14.7 MB, part 3 -- parts 0-2 go
  await seekTo(A, 200);
  const moved = await L.until(
    async () => {
      const f = await partFiles(A);
      return from(f) >= 3 ? f : null;
    },
    30000,
    500
  );
  L.ck('2 the parts the room is past are deleted', !!moved, moved || (await partFiles(A)));
  const p2 = await playing(A, x => x.t > 201, 15000, 100);
  L.ck('2 ... and it plays on from 200 s', !!p2, p2 || (await player(A)));
  // the room's telemetry on a real movie in pieces: what the call reads, and what lands in telemetry.jsonl
  const health = await L.until(
    () =>
      A.evaluate(() => {
        const h = window.__wpPlayHealth;
        return h?.srcKind === 'pieces' && typeof h.hereS === 'number' && Date.now() - h.t < 15000
          ? { kind: h.srcKind, hereS: h.hereS }
          : null;
      }),
    15000
  );
  L.ck(
    '2 the page reports it as pieces, with the seconds on disk',
    !!health,
    health || (await A.evaluate(() => window.__wpPlayHealth || null))
  );
  const rows = (type: string) => L.rowsOf(srv, type);
  const played = await L.until(() => rows('play').find(r => r.srcKind === 'pieces' && r.trigger === 'item'), 15000);
  L.ck(
    '2 a play row says it came from pieces, with no reason',
    !!played && !played.reason && played.action === 'ok',
    played || rows('play').slice(-3)
  );
  const traced = await L.until(
    () => rows('startup').find(r => r.srcKind === 'pieces' && r.trigger === 'room-item'),
    15000
  );
  L.ck(
    "2 a startup row for the room, under the room's device",
    !!traced && /^wproom-/.test(traced.deviceId || ''),
    traced || rows('startup').slice(-3)
  );
  const sampled = await L.until(() => rows('sample').find(r => r.srcKind === 'pieces'), 45000);
  L.ck(
    '2 sample rows from the room, with hereS',
    !!sampled && typeof sampled.hereS === 'number',
    sampled || rows('sample').slice(-2)
  );

  // 3. a seek far out of the window: plays at once (the server's cache), the window follows
  const t3 = Date.now();
  await seekTo(A, 520);
  const p3 = await playing(A, x => x.t > 520.5, 15000, 200);
  L.ck('3 a seek out of the window plays within 5 s', p3 && Date.now() - t3 < 5000, { ms: Date.now() - t3, p: p3 });
  const w3 = await L.until(
    async () => {
      const f = await partFiles(A);
      return from(f) >= 12 ? f : null;
    },
    30000,
    500
  );
  L.ck('3 the window moved there', !!w3, w3 || (await partFiles(A)));
  const roll3 = (await player(A))?.roll;
  L.ck('3 still within the budget', !!roll3 && roll3.held <= HELD_MAX, roll3);
  // back near the start, its window all in
  await seekTo(A, 30);
  const back = await L.until(async () => {
    const r = (await player(A))?.roll;
    return r?.win && r.win.at < 3 && !r.win.want.length && !r.fetching ? r : null;
  }, 30000);
  L.ck('3 back near the start, the window is there again', !!back, back || (await player(A)));

  // 3b. a call begins while parts come in (as the first one is here): from then on, those that start with
  // plenty here are paced (the call's pace: 2 MB/s at most), those that start nearly out aren't.
  // (The call stubbed: callOn() asks window.__wpCall.inCall().)
  // (a bigger budget for this step: 64 MB, ~6 min ahead, so a window gets well past PIECES_SAFE_S)
  await recordParts(A);
  await A.evaluate(() => {
    window.__wpHost.setPref('wp_lc_budget_gb', '0.06');
    window.__wpCall.inCall = () => window.__parts.length > 0;
  });
  await seekTo(A, 300);
  const filled = await L.until(
    async () => {
      const r = (await player(A))?.roll;
      return r?.win && !r.fetching && !r.win.want.length && r.aheadS > 250 ? r : null;
    },
    60000,
    200
  );
  L.ck('3b the window there came in', !!filled, filled || (await player(A)));
  const seen = await partsIn(A),
    inCall = seen.slice(1), // (the call began once the first was here)
    plenty = inCall.filter(x => x.ahead0 >= PIECES_SAFE_S),
    nearlyOut = inCall.filter(x => x.ahead0 < PIECES_SAFE_S);
  L.ck(
    '3b in a call, with plenty here: paced (<= ~2 MB/s)',
    plenty.length > 0 && plenty.every(x => x.paced && x.rate < 2.4e6),
    seen
  );
  L.ck(
    '3b ... and at full speed while nearly out',
    nearlyOut.length > 0 && nearlyOut.every(x => !x.paced) && Math.max(...nearlyOut.map(x => x.rate)) > 4e6,
    seen
  );
  await A.evaluate(gb => {
    window.__wpCall.inCall = () => false;
    window.__wpHost.setPref('wp_lc_budget_gb', String(gb));
  }, BUDGET_GB);

  // 4. B joins: pieces from the server's cache; Settings, Shows says who holds what
  await L.signIn(B, tb, srv.url + '/room/' + room, L.NO_SHARE);
  const p4 = await playing(B, x => x.roll && x.t >= 30, 45000);
  L.ck('4 B plays from pieces too', !!p4, p4 || (await player(B)));
  const conv = srv.grep(/copy cache: fetching/);
  L.ck("4 Jellyfin converted it once (B got the server's cache)", conv.length === 1, conv);
  await A.click('#wp-showsbtn');
  const holders = await L.until(
    async () => {
      const t = await L.textOf(A, '#wp-holders');
      return /wp-alice: .*downloaded ahead/.test(t) && /wp-bob: .*downloaded ahead/.test(t) ? t : null;
    },
    25000,
    500
  );
  L.ck('4 Settings, Shows lists who holds how much', !!holders, holders || (await L.textOf(A, '#wp-holders')));

  await A.click('#wp-settings-close');

  // 5. the movie on the room's list: a third browser downloads its first window while quiet
  await A.fill('#wp-search', 'WP Test C');
  await A.waitForSelector('#wp-results .wp-add', { timeout: 8000 });
  await A.click('#wp-results .wp-add:text-is("+ Movie")');
  const listed = await L.until(() => A.evaluate(() => window.__wpRoom._debug.shows()?.some(x => x.movie)), 5000);
  L.ck('5 the room lists it', !!listed);
  await A.click('#wp-settings-close'); // (+ Movie leads to Settings, Shows)
  await A.click('#wp-pp'); // paused: the third page is quiet
  await L.signIn(C, ta, srv.url + '/room/' + room + '?nothing=1', L.NO_SHARE);
  await C.evaluate(() => document.querySelector<HTMLVideoElement>('#wp-video video')?.pause());
  const pre = await L.until(
    async () => {
      const f = await partFiles(C);
      return f.length >= 3 ? f : null;
    },
    60000,
    1000
  );
  L.ck('5 the third browser downloads parts of the listed movie ahead', !!pre, pre || (await partFiles(C)));
  await C.click('#wp-showsbtn');
  const list = await L.until(
    async () => {
      const t = await L.textOf(C, '#wp-showlist');
      return /In parts · \d+ MB of it here/.test(t) ? t : null;
    },
    10000,
    500
  );
  L.ck(
    '5 its Settings, Shows has the movie and how much of it is here',
    !!list,
    list || (await L.textOf(C, '#wp-showlist'))
  );
  const stopped = await L.until(
    async () => {
      const a = await partFiles(C);
      await L.sleep(4000);
      const b = await partFiles(C);
      return a.length && JSON.stringify(a) === JSON.stringify(b) ? b : null;
    },
    40000,
    500
  );
  L.ck('5 ... and it stops once its window is full', !!stopped, stopped);
  const used = await C.evaluate(() => window.__wpLocalCopy.usedBytes());
  L.ck('5 within the budget', used <= HELD_MAX, used);
  await C.close();

  // 6. the link slows to ~600 kB/s, in a call (stubbed), a big budget: the parts the movie needs at
  // once come at the link's speed, and once plenty is here the pace is half of it
  // (the parts at 100 s, 2 to 4, must come over the slow link: nothing else measures it)
  const gone = await L.until(async () => {
    const f = await partFiles(A);
    return f.length && !f.some(i => i >= 2 && i <= 4) ? f : null;
  }, 30000);
  L.ck("6 the parts it will need aren't here before the link slows", !!gone, gone || (await partFiles(A)));
  const cdp = await A.context().newCDPSession(A);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 20,
    downloadThroughput: 600000,
    uploadThroughput: 600000
  });
  await A.evaluate(() => {
    window.__parts = [];
    window.__wpHost.setPref('wp_lc_budget_gb', '0.06');
    window.__wpCall.inCall = () => true;
  });
  await seekTo(A, 100);
  await L.until(async () => (await partsIn(A)).filter(x => x.paced).length >= 2, 150000, 500);
  const seen6 = await partsIn(A),
    slow = seen6.filter(x => !x.paced && x.rate < 9e5),
    paced6 = seen6.filter(x => x.paced);
  L.ck('6 the link measured slow from the parts at full speed', slow.length > 0, seen6);
  L.ck(
    '6 ... and the pace followed: about half of it (its pace, give or take 10%), far under the 2 MB/s ceiling',
    paced6.length >= 2 && paced6.every(x => x.lim < 4e5 && x.rate < x.lim * 1.1),
    seen6
  );
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1
  });
  await A.evaluate(gb => {
    window.__wpCall.inCall = () => false;
    window.__wpHost.setPref('wp_lc_budget_gb', String(gb));
  }, BUDGET_GB);

  // 7. D (Smaller: a re-encode) joins the playing room; then the room seeks past what its conversion has
  await seekTo(A, 40);
  if (await A.$eval('#wp-video video', (v: HTMLVideoElement) => v.paused)) await A.click('#wp-pp');
  await L.signIn(D, ta, srv.url + '/room/' + room, L.NO_SHARE);
  const d7 = await playing(D, x => x.t > 40, 60000);
  L.ck('7 D plays (in pieces while its re-encode is ahead, or streamed)', !!d7, d7 || (await player(D)));
  const conv7 = d7?.roll && !d7.roll.done;
  L.log(
    '7 D is ' +
      (d7?.roll ? 'in pieces, its conversion ' + (conv7 ? 'at ' + d7.roll.frontS + ' s' : 'done') : 'streaming')
  );
  await seekTo(A, 570);
  const d7b = await playing(D, x => x.t > 570.5, 30000);
  L.ck('7 after a seek past what it has converted, D plays on at 570 s', !!d7b, d7b || (await player(D)));
  if (conv7) L.ck('7 ... streamed, not in pieces', d7b && !d7b.roll && d7b.method !== 'DirectPlay', d7b);
  const tl7 = await A.evaluate(() => window.__wpRoom._debug.tl());
  L.ck(
    "7 the movie didn't end for the room",
    tl7 && tl7.phase === 'playing' && tl7.why !== 'ended',
    tl7 && { phase: tl7.phase, why: tl7.why, pos: tl7.pos }
  );
  if (conv7) {
    // (the first end there was is the first copy's, for the others)
    const first = srv.lines.findIndex(l => /copy cache: (have|fetching .* failed)/.test(l));
    const done7 =
      first >= 0 &&
      (await L.until(() => srv.lines.slice(first + 1).some(l => /copy cache: have WP Test C/.test(l)), 120000, 1000));
    L.ck(
      '7 the server went on converting it after D streamed (its booking held)',
      !!done7,
      srv.grep(/copy (cache|slot)/).slice(-6)
    );
  }
} catch (e) {
  L.crashed(e);
} finally {
  await browser.close();
  srv.stop();
}
L.finish('movie_pieces', srv);
