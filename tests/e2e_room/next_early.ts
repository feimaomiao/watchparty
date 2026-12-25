// End-to-end: the next episode made ready while the one before it ends (room/player/ahead.ts, 2026-12-16).
// REAL watchparty (its own origin) and the REAL throwaway Jellyfin, two headless Chromes
// (wp-alice, wp-bob), each request 80 ms away at 60 Mbps. The same change of episode with it off, then on:
//   1. a file played directly: ready before the change on both pages, and the change is quicker
//   2. the room's own countdown moves it on: the same
//   3. B has the next one downloaded: ready from its copy
//   4. an episode Jellyfin converts: its questions are asked early, no conversion starts before the change
//   5. a jump back, then Next: nothing stale plays
//   All along: until the change Jellyfin sees the episode that's on, and nothing else, and no page errors.
// Prints how long each change took (the room's frame -> the new picture moving) and each load's own time.
// Not in run-tests.sh: .github/workflows/e2e.yml runs it (~4 min). By hand, with the throwaway Jellyfin (see room.ts's header):
//   node tests/e2e_room/next_early.ts        HEADED=1 shows the browsers
import type { Page } from 'playwright';
import * as L from './lib.ts';

const SEEDS = { ...L.NO_SHARE, wp_lc_room_quiet_ms: '1000' };
interface Change {
  t0?: number;
  ms?: number;
  early?: string;
  src?: string;
  from?: number;
}
declare global {
  interface Window {
    /** The change of episode clock() waits for. */
    __change: Change;
  }
}
const playing = (p: Page) =>
  p.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('#wp-video video');
    return !!v && !v.paused && v.readyState >= 3 && window.__wpRoomApp.TL?.phase === 'playing';
  });
// from the frame that moves the room on to the new picture moving, as this page sees it
const clock = (p: Page) =>
  p.evaluate(() => {
    const RR = window.__wpRoomApp,
      was = RR.TL?.item,
      c: Change = (window.__change = {});
    (function look() {
      const now = performance.now(),
        v = document.querySelector<HTMLVideoElement>('#wp-video video');
      if (!c.t0 && RR.TL?.item !== was) c.t0 = now;
      if (c.t0 && v && RR.P && RR.P.item === RR.TL?.item && v.currentTime > 0.05 && !v.paused) {
        c.ms = Math.round(now - c.t0);
        c.early = RR.P.early || '';
        c.src = RR.P.copy ? 'copy' : RR.P.method;
        c.from = v.currentTime;
        return;
      }
      requestAnimationFrame(look);
    })();
  });
const seekTo = (p: Page, s: number) => p.evaluate(t => window.__wpRoomApp.seekRoom(t), s);

const srv = await L.serve();
// (the machine's own media keys stay out of it: one pressed while this ran paused the room)
const browser = await L.launch(L.AUTOPLAY, '--disable-features=HardwareMediaKeyHandling');
const took = new Map<string, number[]>(); // the slower page's times, ms
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  const eps = (name: string) =>
    L.itemIds('Recursive=true&IncludeItemTypes=Episode&SortBy=IndexNumber&searchTerm=' + encodeURIComponent(name), ta);
  const plain = await eps('WP Plain'),
    show = await eps('WP Show');
  L.ck('fixtures', plain.length >= 2 && show.length >= 2, { plain: plain.length, show: show.length });
  const [, second] = plain,
    [, show2] = show;
  if (!second || !show2) throw new Error('no two episodes of each');
  const open = async () => {
    const c = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const p = await c.newPage();
    const cdp = await c.newCDPSession(p);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 80,
      downloadThroughput: 60e6 / 8,
      uploadThroughput: 20e6 / 8
    });
    p.on('request', r => {
      if (/\/hls1\//.test(r.url())) pieces.push(r.url().toLowerCase().replace(/-/g, ''));
    });
    return p;
  };
  const pieces: string[] = []; // Jellyfin's converted pieces asked for, by either page
  const A = await open(),
    B = await open();
  let first = true;
  const both = async (fn: (p: Page) => Promise<boolean>) => (await fn(A)) && (await fn(B));
  const forget = async () => {
    for (const t of [ta, tb]) for (const id of [...plain, ...show]) await L.setPlace(t, id);
  };
  const room = async (item: string | undefined) => {
    await forget();
    if (first) await L.signIn(A, ta, srv.url + '/room?item=' + item, SEEDS);
    else await A.goto(srv.url + '/room?item=' + item);
    const id = await L.roomId(A);
    if (first) await L.signIn(B, tb, srv.url + '/room/' + id, SEEDS);
    else await B.goto(srv.url + '/room/' + id);
    first = false;
    for (const p of [A, B]) {
      await L.until(() => p.evaluate(() => !!window.__wpRoomApp.P?.meta), 20000);
      // (a connection measured before, as in any browser that has been here)
      await p.evaluate(() => {
        window.__wpRoomApp.link = () => ({ usual: 60e6, now: 0, n: 5, fits: 4e7, auto: 5e6 });
      });
    }
    return id;
  };
  // (each change's pages are loaded anew, the room's own on)
  const aheadOff = (p: Page) =>
    p.evaluate(() => {
      window.__wpRoomApp.aheadTick = () => {};
    });
  // (these two browsers only: one closed mid-episode stays in Jellyfin's list a few minutes)
  const sees = async () => {
    const mine: string[] = [];
    for (const p of [A, B]) mine.push(await p.evaluate(() => window.__wpHost.deviceId()));
    return (await L.sessions(ta)).filter(s => mine.includes(s.DeviceId ?? '')).flatMap(s => s.NowPlayingItem?.Id ?? []);
  };
  // one change of episode, pressed (or by the countdown); -> [A's, B's]
  interface Steps {
    before?: () => Promise<void>;
    check?: () => Promise<void>;
    wait?: boolean;
  }
  const change = async (name: string, items: string[], on: boolean, o: Steps = {}) => {
    await room(items[0]);
    if (!on) for (const p of [A, B]) await aheadOff(p);
    if (o.before) await o.before();
    await A.evaluate(() => window.__wpRoomApp.togglePlay());
    if (!(await L.until(() => both(playing), 30000))) throw new Error(name + ': never played');
    const end = await A.evaluate(() => window.__wpRoomApp.itemEnd());
    await seekTo(A, end - 30);
    await L.sleep(1000);
    // (a conversion's jump can meet a piece Jellyfin cut short restarting its encode: the page sees the hole, or
    // that it never gets ready, and loads again within 25 s)
    if (!(await L.until(() => both(playing), 75000))) throw new Error(name + ': no play after the seek');
    pieces.length = 0;
    await L.sleep(5000);
    if (o.check) await o.check();
    const now = await sees();
    L.ck(name + ': Jellyfin sees only the episode on', now.length === 2 && now.every(x => x === items[0]), now);
    for (const p of [A, B]) await clock(p);
    if (!o.wait) await A.evaluate(() => window.__wpRoomApp.playNext());
    const ok = await L.until(
      async () => (await both(p => p.evaluate(() => (window.__change.ms ?? 0) > 0))) && (await both(playing)),
      60000
    );
    L.ck(name + ': the next one plays', ok);
    const out: Change[] = [];
    for (const p of [A, B]) out.push(await p.evaluate(() => window.__change));
    L.ck(
      name + ': from its start',
      out.every(c => c.from !== undefined && c.from < 2),
      out.map(c => c.from)
    );
    await L.sleep(1500);
    const after = await sees();
    L.ck(name + ': then Jellyfin sees it', after.length === 2 && after.every(x => x === items[1]), after);
    const kind = name.replace(/ #\d+$/, '');
    took.set(kind, [...(took.get(kind) || []), Math.max(...out.map(c => c.ms ?? NaN))]);
    L.log(
      '     ' + name,
      out.map(c => [c.ms, c.src, c.early])
    );
    return out;
  };
  const ready = (p: Page) =>
    p.evaluate(() => ({
      videos: document.querySelectorAll('video').length,
      copy: !!window.__wpRoomApp.P?.copy
    }));

  for (let i = 1; i <= 3; i++) await change('1 direct, off #' + i, plain, false);
  for (let i = 1; i <= 3; i++) {
    const c = await change('1 direct, on #' + i, plain, true, {
      check: async () => {
        L.ck('1 the page holds one <video>', (await ready(A)).videos === 1, await ready(A));
      }
    });
    L.ck(
      '1 ready on both pages',
      c.every(x => x.early === 'media'),
      c.map(x => x.early)
    );
  }
  const c2 = await change('2 countdown, on', plain, true, { wait: true });
  L.ck(
    '2 ready on both pages',
    c2.every(x => x.early === 'media')
  );

  const copied = async () => {
    await B.evaluate(() => {
      window.__wpHost.setPref('wp_lc_quality', 'full');
      window.__wpHost.setPref('wp_lc_ahead', '1');
    });
    const got = await L.until(
      () => B.evaluate(id => window.__wpLocalCopy.status(id).state === 'done', second),
      90000,
      500
    );
    L.ck('3 B has the next one downloaded', got, await B.evaluate(id => window.__wpLocalCopy.status(id), second));
  };
  await change('3 B from a copy, off', plain, false, { before: copied });
  const c3 = await change('3 B from a copy, on', plain, true, { before: copied });
  L.ck('3 ready from its copy', c3[1]?.src === 'copy' && c3[1].early === 'media', c3[1]);

  const streamed = async () => {
    for (const p of [A, B])
      await p.evaluate(() => {
        window.__wpHost.setPref('wp_lc_ahead', '0');
        window.__wpHost.setPref('wp_lc_play', 'stream');
      });
  };
  for (let i = 1; i <= 2; i++) await change('4 converted, off #' + i, show, false, { before: streamed });
  for (let i = 1; i <= 2; i++) {
    const c = await change('4 converted, on #' + i, show, true, {
      before: streamed,
      check: () => {
        L.ck('4 no piece of the next one yet', !pieces.some(u => u.includes(show2)));
        return Promise.resolve();
      }
    });
    L.ck(
      '4 its answers were in',
      c.every(x => x.early === 'info'),
      c.map(x => x.early)
    );
  }

  const c5 = await change('5 a jump back first', plain, true, {
    check: async () => {
      await seekTo(A, 20);
      await L.sleep(2500);
    }
  });
  L.ck(
    '5 let go, and loaded as ever',
    c5.every(x => !x.early),
    c5.map(x => x.early)
  );
  const rows = L.rowsOf(srv, 'play').filter(r => r.trigger === 'item' && (r.itemId === second || r.itemId === show2));
  L.log(
    'load times (ms), by what was ready:',
    rows.map(r => [r.srcKind, r.early || '-', r.durationMs].join(' ')).sort()
  );
  L.ck(
    'no load failed',
    rows.every(r => r.action === 'ok'),
    rows.map(r => r.action).join()
  );
  const mid = (k: string) => {
    const all = (took.get(k) || []).sort((a, b) => a - b);
    return all[Math.floor(all.length / 2)] ?? NaN;
  };
  L.log('change, the slower page (ms):', new Map([...took.keys()].map(k => [k, mid(k)])));
  L.ck('1 the change is quicker', mid('1 direct, on') < mid('1 direct, off'));
} catch (e) {
  L.crashed(e);
} finally {
  await browser.close();
  srv.stop();
}
const keyed = srv.lines.filter(l => /via=media/.test(l));
if (keyed.length) L.log('media keys:', keyed);
L.finish('next_early', srv);
