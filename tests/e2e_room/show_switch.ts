// End-to-end: the room's shows from the main screen (the Show A / Show B room: Show B's
// next stayed S2E19 though it was watched; Show A was paused mid-E8; no way to switch shows on the
// stage). REAL watchparty (its own origin) and the REAL throwaway Jellyfin, one
// headless Chrome signed in as wp-alice with Quick Connect. The room: the WP Show series + the WP Test
// A movie, with the movie loaded and paused.
//   1. healNext: the show's next, marked played in Jellyfin AFTER the room set it, moves on by itself
//      when the page loads; 1b. one picked by hand after it was played (a rewatch) stays
//   2. where an episode was left: the strip's tile says "· at m:ss" (wp-alice's Jellyfin resume point)
//   3. the paused movie's title card has the room's shows in a strip, the movie's tile "On now"; a
//      show's tile looks at it (Switch the room to this, Back to …); Back returns; Switch loads it
//   4. the movie left at 3:00 keeps its place (Jellyfin's resume point, from the page's Stopped), and
//      switching back to it from the show's card starts it there
// Not in run-tests.sh: .github/workflows/e2e.yml runs it (~1 min). By hand, with the throwaway Jellyfin (see room.ts's header):
//   node tests/e2e_room/show_switch.ts        HEADED=1 shows the browser; WP_SHOT=dir saves screenshots.
import type { Page } from 'playwright';
import { readItem, readItems } from '../../web/src/shared/jellyfin.ts';
import * as L from './lib.ts';

const shows = (p: Page) => p.evaluate(() => window.__wpRoomApp.SHOWS);
const tiles = (p: Page) =>
  p.evaluate(() =>
    [...document.querySelectorAll('#wp-info-body .wp-info-tile')].map(b => ({
      name: b.querySelector('.wp-info-tname')?.textContent,
      next: b.querySelector('.wp-info-tnext')?.textContent ?? '',
      on: b.getAttribute('aria-pressed')
    }))
  );
const buttons = (p: Page) =>
  p.evaluate(() =>
    [...document.querySelectorAll('#wp-info-body .wp-info-act button')].map(b =>
      b.textContent.replace(/^\w+(?=[A-Z])/, '')
    )
  );

const srv = await L.serve();
const browser = await L.launch(L.AUTOPLAY);
let tidy = async () => {};
try {
  const ta = await L.login('wp-alice'),
    uid = await L.userId(ta);
  const movie = await L.itemId(ta, 'WP Test A', 'Movie'),
    series = await L.itemId(ta, 'WP Show', 'Series');
  const eps = ((await L.ask(readItems, '/Shows/' + series + '/Episodes?userId=' + uid, ta)).Items || []).map(e => e.Id);
  L.ck('fixtures', movie && series && eps.length >= 2, { eps: eps.length });
  const [e0, e1] = eps;
  if (!movie || !series || !e0 || !e1) throw new Error('no fixtures');
  const unwatch = async () => {
    for (const e of eps) await L.jf('/Users/' + uid + '/PlayedItems/' + e, ta, { method: 'DELETE' });
  };
  tidy = async () => {
    await unwatch();
    for (const item of [e1, movie]) await L.setPlace(ta, item);
  };
  await unwatch();

  const ctx = await browser.newContext({ viewport: { width: 1400, height: 820 } }),
    A = await ctx.newPage();
  await L.signIn(A, ta, srv.url + '/room?item=' + movie, L.NO_SHARE);
  await L.roomId(A);
  await L.until(() => A.evaluate(() => window.__wpRoomApp.TL?.item), 15000);
  await A.evaluate(
    x =>
      window.__wpRoomApp.send({
        type: 'room-meta', // (the whole list)
        shows: [{ series: x.series, next: x.e0 }, { movie: x.movie }]
      }),
    { series, e0, movie }
  );
  const set = await L.until(async () => {
    const l = await shows(A);
    return l.length === 2 && l[0]?.nextAt ? l : null;
  }, 5000);
  L.ck('0 the room lists the show (next E1, stamped) and the movie', !!set && set[0]?.next === e0, set);

  // 1. watched after the room set it (as Jellyfin marks one left at 96%): moves on at the next load
  await L.sleep(1100);
  await L.jf('/Users/' + uid + '/PlayedItems/' + e0, ta, { method: 'POST' });
  await A.reload();
  const healed = await L.until(async () => {
    const l = await shows(A);
    return l[0]?.next === e1 ? l : null;
  }, 15000);
  L.ck('1 a next watched since it was set moves on to the one after it', !!healed, healed || (await shows(A)));
  // 1b. picked again by hand (a rewatch): stays, reload and all
  await A.evaluate(x => window.__wpRoomApp.send({ type: 'shows', op: 'next', series: x.series, next: x.e0 }), {
    series,
    e0
  });
  await L.until(async () => (await shows(A))[0]?.next === e0, 5000);
  await A.reload();
  await L.until(() => A.evaluate(() => window.__wpRoomApp.TL && window.__wpRoomApp.SHOWS.length), 15000);
  await L.sleep(4000);
  L.ck(
    '1b a watched one picked by hand afterwards (a rewatch) stays',
    (await shows(A))[0]?.next === e0,
    await shows(A)
  );
  await A.evaluate(x => window.__wpRoomApp.send({ type: 'shows', op: 'next', series: x.series, next: x.e1 }), {
    series,
    e1
  });

  // (the movie, on now, paused at 3:00: what 4 leaves and comes back to)
  await A.evaluate(() => window.__wpRoomApp.seekRoom(180));
  await L.until(() => A.evaluate(() => Math.abs((window.__wpRoomApp.TL?.pos ?? 0) - 180) < 1), 5000);
  // 2. wp-alice left E2 at 5:00 in Jellyfin
  await L.setPlace(ta, e1, 300);
  await A.reload();
  const t2 = await L.until(async () => {
    const t = await tiles(A);
    return t.length === 2 && /· at 5:00/.test(t[0]?.next ?? '') ? t : null;
  }, 15000);
  const ready = await L.until(
    () =>
      A.evaluate(() => {
        const v = document.querySelector<HTMLVideoElement>('#wp-video video');
        return v && v.readyState >= 3 && Math.abs(v.currentTime - 180) < 1;
      }),
    15000
  );
  L.ck("2 the movie's player is ready at the room's 3:00 behind the card", !!ready);
  L.ck(
    '2-3 the paused movie\'s title card lists the shows; the episode says where it was left; the movie is "On now"',
    !!t2 && /^On now/.test(t2[1]?.next ?? '') && t2[1]?.on === 'true',
    t2 || (await tiles(A))
  );

  const shot = L.camera(process.env.WP_SHOT);
  await shot(A, 'card.png');
  // 3. look at the show, back, look again, switch
  await A.click('#wp-info-body .wp-info-tile[data-k="tile-0"]');
  const b3 = await L.until(async () => {
    const b = await buttons(A);
    return b.some(x => /Switch the room to this/.test(x)) ? b : null;
  }, 5000);
  await shot(A, 'looking.png');
  L.ck(
    "3 a show's tile: Switch the room to this, Back to the movie",
    !!b3 && b3.some(x => /Back to WP Test A/.test(x)),
    b3 || (await buttons(A))
  );
  L.ck("3 the room hasn't changed by looking", (await A.evaluate(() => window.__wpRoomApp.TL?.item)) === movie);
  await A.click('#wp-info-body [data-k="back"]');
  const back = await L.until(async () => {
    const b = await buttons(A);
    return !b.some(x => /Switch/.test(x)) ? b : null;
  }, 5000);
  L.ck("3 Back: the movie's card again", !!back, back);
  await A.click('#wp-info-body .wp-info-tile[data-k="tile-0"]');
  await L.until(async () => (await buttons(A)).some(x => /Switch/.test(x)), 5000);
  await A.click('#wp-info-body [data-k="play"]');
  const sw = await L.until(
    () =>
      A.evaluate(e1 => {
        const tl = window.__wpRoomApp.TL;
        return tl && tl.item === e1 ? { item: tl.item, pos: tl.pos } : null;
      }, e1),
    10000
  );
  L.ck("3 Switch: the room loads the show's next, at wp-alice's place in it", !!sw && Math.abs(sw.pos - 300) < 1, sw);

  // 4. the movie kept its place, and the show's card switches back to it there
  const kept = await L.until(async () => {
    const it = await L.ask(readItem, '/Users/' + uid + '/Items/' + movie, ta);
    const s = (it.UserData?.PlaybackPositionTicks ?? 0) / 1e7;
    return Math.abs(s - 180) < 2 ? s : null;
  }, 8000);
  L.ck("4 Jellyfin kept the movie's place (3:00)", !!kept, kept);
  const t4 = await L.until(async () => {
    const t = await tiles(A);
    return t.length === 2 && /^On now/.test(t[0]?.next ?? '') && /· at 3:00|Movie/.test(t[1]?.next ?? '') ? t : null;
  }, 15000);
  L.ck("4 the show's card: its tile On now, the movie beside it", !!t4, t4 || (await tiles(A)));
  await A.click('#wp-info-body .wp-info-tile[data-k="tile-1"]');
  await L.until(async () => (await buttons(A)).some(x => /Switch/.test(x)), 5000);
  await A.click('#wp-info-body [data-k="play"]');
  const back4 = await L.until(
    () =>
      A.evaluate(m => {
        const tl = window.__wpRoomApp.TL;
        return tl && tl.item === m ? { item: tl.item, pos: tl.pos } : null;
      }, movie),
    10000
  );
  L.ck('4 Switch back: the movie again, at 3:00', !!back4 && Math.abs(back4.pos - 180) < 2, back4);
} catch (e) {
  L.crashed(e);
} finally {
  await tidy().catch(() => {});
  await browser.close();
  srv.stop();
}
L.finish('show_switch', srv);
