// 2026-12-10 14:55: pure call on in a party room, the call's video out in its own tab (the dock's ↗,
// a tab in the same window: the room tab really is hidden while it's in front), and when that tab
// was closed the cameras came back to the side, not to the pure-call stage, while the call was
// still in pure call (the ⛶ button showed on; off + on brought the stage back).
//   alice and bob in a video call in a room, alice floating chat + video (as one viewer had them); then
//   order "pop-first" (what the log shows: ↗ at 14:55:44, ⛶ at 14:55:47), "pure-first", or "night"
//   (pop-first, then bob presses play during pure call, as a viewer did at 14:57:27): the tab
//   closed, alice's cameras must be on the stage over the room.
//   node tests/e2e_sim/pure_popout.ts [pop-first|pure-first|night]      (lib.ts has the setup)
import * as L from './lib.ts';
import { everyOf, shape, text } from '../../web/src/shared/shape.ts';
import { Browser, type Tab } from './cdp.ts';

const order = process.argv[2] || 'pop-first',
  port = L.freePort();
// where alice's pictures are, and what her page thinks
const where = (tab: Tab) =>
  tab.eval(() => {
    const tiles = [...document.querySelectorAll('.wp-tile')];
    const snap = window.__wpCall && window.__wpCall.snapshot();
    return {
      hidden: document.hidden,
      body: document.body.className,
      pure: !!(snap && snap.roomPure && snap.roomPure.on),
      purePressed: document.querySelector('[data-wp="callpure"]')?.ariaPressed || null,
      tiles: tiles.map(t => {
        const p = t.parentElement,
          r = t.getBoundingClientRect();
        return (
          (t.classList.contains('wp-tile--self') ? 'self' : 'cam') +
          '@' +
          (p ? p.getAttribute('data-wp') || p.className || p.id || p.tagName : 'none') +
          ' ' +
          [r.left, r.top, r.width, r.height].map(Math.round).join(',')
        );
      })
    };
  });
const onStage = (w: Awaited<ReturnType<typeof where>>) =>
  w.pure && w.tiles.some(t => /^cam@stage /.test(t)) && w.tiles.every(t => /@stage /.test(t));
const readTargets = shape({ targetInfos: everyOf(shape({ targetId: text, type: text }, {})) }, {});
const srv = await L.startServer(port);
const brA = await Browser.launch({ headless: true, size: '1400,900' }),
  brB = await Browser.launch({ headless: true });
let bad = 1;
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  const movie = await L.itemId(ta, 'WP Test A', 'Movie');
  const A = await brA.newTab('about:blank');
  await L.openRoom(A, ta, srv.url + '/room?item=' + movie);
  const room = await L.roomId(A);
  const B = await brB.newTab('about:blank');
  await L.openRoom(B, tb, srv.url + '/room/' + room);
  await A.eval(() => {
    localStorage.setItem('wp_dock_hide', '0');
    localStorage.setItem('wp_chat_mode', 'float');
    localStorage.setItem('wp_video_mode', 'float');
  });
  await L.until(async () => ((await L.state(A)).rs ?? 0) >= 3 && ((await L.state(B)).rs ?? 0) >= 3, 30000);
  for (const t of [A, B]) await L.until(() => t.eval(() => !!(window.__wpCall && window.__wpCall.join)), 15000);
  await Promise.all([A, B].map(t => t.eval(() => window.__wpCall.join({ cam: true }).then(() => true))));
  const cams = await L.until(async () => {
    const w = await where(A);
    return w.tiles.some(t => /^cam@/.test(t)) ? w : null;
  }, 20000);
  L.ck("alice sees bob's camera", !!cams, cams || (await where(A)));
  await A.click('#wp-pp'); // the movie plays (pure call then pauses it)
  await L.until(async () => !(await L.state(A)).paused, 30000);
  await L.sleep(1500);
  const targets = async () => {
    const got = readTargets(await brA.send('Target.getTargets'));
    if (!got) throw new Error('Chrome names its tabs in another way');
    return got.targetInfos;
  };
  const tabsBefore = (await targets()).map(t => t.targetId);
  const pure = async () => {
    await A.click('[data-wp="callpure"]');
    await L.until(async () => (await where(A)).pure, 8000);
  };
  if (order === 'pure-first') await pure();
  await A.click('[data-wp="callpop"]');
  const pop = await L.until(
    async () => (await targets()).find(t => t.type === 'page' && !tabsBefore.includes(t.targetId)),
    8000
  );
  L.ck('↗ opened the video tab', !!pop);
  if (!pop) throw new Error('no video tab');
  await L.sleep(1500);
  L.note('alice with the video tab in front', await where(A));
  if (order === 'pop-first' || order === 'night') {
    await A.activate(); // back to the room tab to press ⛶
    await L.sleep(800);
    await pure();
    await L.sleep(1500);
    L.note('pure on, tab still open', await where(A));
    await brA.send('Target.activateTarget', { targetId: pop.targetId });
    await L.sleep(3000);
  }
  if (order === 'night') {
    // 14:57:27 bob pressed play during pure call (alice's room tab behind the video tab)
    // (with the space bar: pure call lies over the player's bar)
    await B.press(' ');
    await L.until(async () => !(await L.state(B)).paused, 20000);
    await L.sleep(5000);
    L.note('bob played during pure call', { a: await L.state(A), b: await L.state(B) });
  }
  L.note('before closing the tab', await where(A));
  await brA.send('Target.closeTarget', { targetId: pop.targetId });
  await L.sleep(500);
  L.note('just closed', await where(A));
  await L.sleep(4000);
  const w = await where(A);
  L.ck('still pure call (the call never left it)', w.pure, w);
  L.ck('tab closed: the cameras are back on the pure-call stage', onStage(w), w);
  await L.sleep(1000); // the tab's pictures are reported 1.5 s after it closed
  const pops = srv.grep(/ call pop /);
  L.ck('the server log has the video tab opening and closing', pops.length >= 2, pops);
  bad = 0;
} catch (e) {
  L.ck('ran without an error', false, String((e instanceof Error && e.stack) || e));
} finally {
  await brA.close();
  await brB.close();
  srv.stop();
}
process.exit(L.summary('pure_popout ' + order) || bad ? 1 : 0);
