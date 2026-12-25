// The episode changes while a viewer is in another tab (over the credits, say): the next one is made ready in a
// <video> created in a hidden tab (room/player/ahead.ts, 2026-12-16), and Chrome loads no media in a hidden
// tab that never played any (2026-11-09). The room must start the next episode with them still away.
//   1. both play; bob goes to another tab before anything is made ready, and stays there
//   2. near the end, alice presses Next: it starts for both, bob's tab hidden all along
//   3. bob comes back: in step
//   off: the same with nothing made ready, to compare.      real: Chrome's own autoplay rules, one click each
//   node tests/e2e_sim/hidden_next.ts [off] [real]      (lib.ts has the setup)
import * as L from './lib.ts';
import { Browser } from './cdp.ts';

declare global {
  interface Window {
    /** Every <video> made since we began to count. */
    __vids: HTMLVideoElement[];
  }
}
const off = process.argv.includes('off'),
  real = process.argv.includes('real'),
  port = L.freePort();
const srv = await L.startServer(port);
const brA = await Browser.launch({ headless: true, realAutoplay: real }),
  brB = await Browser.launch({ headless: true, realAutoplay: real });
let bad = 1;
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  await L.clearPlayed([ta, tb]);
  const eps = await L.itemIds('Recursive=true&IncludeItemTypes=Episode&SortBy=IndexNumber&searchTerm=WP%20Plain', ta);
  const A = await brA.newTab('about:blank'),
    B = await brB.newTab('about:blank');
  await L.openRoom(A, ta, srv.url + '/room?item=' + eps[0]);
  const room = await L.until(() => A.eval(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 8000);
  await L.openRoom(B, tb, srv.url + '/room/' + room);
  for (const t of [A, B]) {
    await L.until(async () => ((await L.state(t)).rs ?? 0) >= 3, 30000);
    await t.eval((no: boolean) => {
      const R = window.__wpRoomApp,
        make = document.createElement.bind(document),
        made: HTMLVideoElement[] = [];
      R.link = () => ({ usual: 60e6, now: 0, n: 5, fits: 4e7, auto: 5e6 }); // (as measured on other nights)
      if (no) R.aheadTick = () => {};
      window.__vids = made;
      document.createElement = (n: string, o?: ElementCreationOptions) => {
        const e = make(n, o);
        if (e instanceof HTMLVideoElement) made.push(e);
        return e;
      };
    }, off);
  }
  if (real) await B.touch('#wp-status');
  await A.click('#wp-pp');
  const both = async () => {
    const a = await L.state(A),
      b = await L.state(B);
    if (a.paused || b.paused || a.t === null || b.t === null) return null;
    return a.t > 0.5 && b.t > 0.5 && Math.abs(a.t - b.t) < 0.6 ? { a: a.t, b: b.t } : null;
  };
  L.ck('1 both play', !!(await L.until(both, 30000)), { a: await L.state(A), b: await L.state(B) });
  const other = await brB.newTab('about:blank');
  await other.activate();
  L.ck("1 bob's tab is hidden", !!(await L.until(async () => (await L.state(B)).hidden, 5000)));
  const end = await A.eval(() => window.__wpRoomApp.itemEnd());
  await A.eval(t => window.__wpRoomApp.seekRoom(t), end - 30);
  await L.sleep(1500);
  L.ck('1 they play on near the end', !!(await L.until(both, 30000)), { a: await L.state(A), b: await L.state(B) });
  await L.sleep(6000);
  const made = await B.eval(() =>
    window.__vids.filter(v => v.src).map(v => ({ rs: v.readyState, net: v.networkState }))
  );
  L.ck(
    off ? '1 nothing made ready' : "1 the next one is under way in bob's hidden tab",
    made.length === (off ? 0 : 1),
    made
  );
  const t0 = Date.now();
  await A.eval(() => window.__wpRoomApp.playNext());
  const went = await L.until(
    async () => ((await A.eval(() => window.__wpRoomApp.TL?.item)) === eps[1] ? await both() : null),
    45000,
    100
  );
  const b = await L.state(B);
  L.ck('2 the next one starts for both, bob still away', !!went && b.hidden, {
    ms: Date.now() - t0,
    went,
    bob: b,
    early: await B.eval(() => window.__wpRoomApp.P?.early)
  });
  await L.sleep(3000);
  await B.activate();
  await L.sleep(1500);
  L.ck('3 back in the tab: in step', !!(await L.until(both, 10000)) && !(await L.state(B)).hidden, await L.state(B));
  bad = L.summary('hidden_next ' + process.argv.slice(2).join(' '));
} catch (e) {
  console.error('ERROR', e);
} finally {
  await brA.close();
  await brB.close();
  srv.stop();
}
process.exit(bad ? 1 : 0);
