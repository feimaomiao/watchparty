// End-to-end: how the room changes episodes, as two people in a video call see it (2026-12-15: the call
// jumped to half the stage and back at every slower change, over a cut to black). REAL watchparty
// (its own origin) and the REAL throwaway Jellyfin, two headless Chromes (wp-alice, wp-bob).
//   1. an episode plays; the room moves on to the next: on both pages the call keeps its place
//      (body.wp-callslot never comes on, the cameras never move), the last picture is held until the title
//      card is up, the short card names the episode and offers nothing to press, and its words stay a
//      moment over the new picture
//   2. the same where the next one is slow to come (its PlaybackInfo held 6 s on one page): still no
//      jump, and the card says who the room waits for
//   3. paused on a card, the call takes its half after a moment, and keeps it until the picture plays
//   5. (before 4) one viewer's stream comes in slower than it plays: they're told before it stops, the other is
//      told too, then about how long the wait is, and nothing once it's over
//   4. "Ends at": the bar says when the episode ends, later by as long as the room stays paused
// Not in run-tests.sh: .github/workflows/e2e.yml runs it (~3 min). By hand, with the throwaway Jellyfin (see room.ts's header):
//   node tests/e2e_room/episode_change.ts        HEADED=1 shows the browsers; WP_SHOT=dir saves screenshots.
import path from 'node:path';
import type { Page } from 'playwright';
import * as L from './lib.ts';

/** What's on screen for a while: t, ms since watch(). */
interface Shown {
  slot: boolean;
  card: boolean;
  words: string;
  buttons: number;
  frame: boolean;
  pic: boolean;
  play: boolean;
  cam: string;
}
type Row = Shown & { t: number };
declare global {
  interface Window {
    /** Each change of what's on screen since watch(). */
    __seen: { rows: Row[]; on: boolean };
  }
}
// What's on screen, every animation frame, from now until read() is called
const watch = (p: Page) =>
  p.evaluate(() => {
    const w: Window['__seen'] = (window.__seen = { rows: [], on: true });
    const t0 = performance.now();
    let last = '';
    (function look() {
      if (!w.on) return;
      const v = document.querySelector<HTMLVideoElement>('#wp-video video'),
        info = document.getElementById('wp-info'),
        body = document.getElementById('wp-info-body'),
        tile = document.querySelector('.wp-tile:not(.wp-tile--self) video'),
        r = tile && tile.getBoundingClientRect();
      if (!info || !body) throw new Error('no title card');
      const row: Shown = {
        slot: document.body.classList.contains('wp-callslot'),
        card: !info.hidden && !info.classList.contains('wp-info-out'),
        words: !info.hidden && +getComputedStyle(body).opacity > 0.5 ? body.textContent : '',
        buttons: info.hidden ? 0 : body.querySelectorAll('button').length,
        frame: !!document.querySelector('.wp-frame:not(.wp-out)'),
        pic: !!(v && v.readyState >= 2 && !v.seeking),
        play: !!(v && !v.paused && v.readyState >= 3),
        cam: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width)].join() : ''
      };
      const k = JSON.stringify(row);
      if (last !== k) w.rows.push({ t: Math.round(performance.now() - t0), ...row });
      last = k;
      requestAnimationFrame(look);
    })();
  });
const seen = (p: Page) =>
  p.evaluate(() => {
    window.__seen.on = false;
    return window.__seen.rows;
  });
const itemOf = (p: Page) => p.evaluate(() => window.__wpRoomApp.TL?.item);
const playing = (p: Page) =>
  p.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('#wp-video video');
    return !!v && !v.paused && v.readyState >= 3 && !!document.getElementById('wp-info')?.hidden;
  });
// What the bar says, and what it may: it keeps its answer until that is 5 s off (endsAt, room.js), so on either
// side of the end, and a second for the bar's own clock
const ends = (p: Page) =>
  p.evaluate(() => {
    const R = window.__wpRoomApp,
      end = Date.now() + (R.itemEnd() - R.curPos()) * 1000,
      at = (ms: number) => 'Ends at ' + new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      said = document.getElementById('wp-ends')?.textContent || '',
      right = [...new Set([-6000, 0, 6000].map(off => at(end + off)))];
    return { said, right, ok: right.includes(said) };
  });

const srv = await L.serve();
const browser = await L.launch(L.AUTOPLAY, ...L.FAKE_CAMERA);
const shot = async (p: Page, n: string) => {
  if (process.env.WP_SHOT) await p.screenshot({ path: path.join(process.env.WP_SHOT, n + '.png') });
};
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  const eps = await L.itemIds('Recursive=true&IncludeItemTypes=Episode&SortBy=IndexNumber&searchTerm=WP%20Show', ta);
  L.ck('fixtures', eps.length >= 4, { eps: eps.length });
  const open = async () => {
    const c = await browser.newContext({ viewport: { width: 1400, height: 820 }, deviceScaleFactor: 2 });
    const p = await c.newPage();
    return p;
  };
  const A = await open(),
    B = await open();
  await L.signIn(A, ta, srv.url + '/room?item=' + eps[0], L.NO_SHARE);
  const room = await L.roomId(A);
  await L.signIn(B, tb, srv.url + '/room/' + room, L.NO_SHARE);
  for (const p of [A, B]) await L.until(() => p.evaluate(() => !!window.__wpOverlay), 10000);
  for (const p of [A, B]) await p.evaluate(() => window.__wpOverlay.call(true));
  const cams = await L.until(async () => {
    for (const p of [A, B])
      if (!(await p.evaluate(() => Object.values(window.__wpCall.snapshot().peers).some(x => x.hasVideo))))
        return false;
    return true;
  }, 30000);
  L.ck('a video call between the two', !!cams);
  const slot = (p: Page) => p.evaluate(() => document.body.classList.contains('wp-callslot'));
  L.ck('3 paused on the card, the call has its half', await L.until(() => slot(A), 6000));
  await shot(A, '1-paused-card');

  await A.evaluate(() => window.__wpRoomApp.togglePlay());
  const on = async () => (await playing(A)) && (await playing(B));
  L.ck('both play', await L.until(on, 30000));
  L.ck('3 the call gave the half back', !(await slot(A)) && !(await slot(B)));
  await L.sleep(3000);
  await shot(A, '2-playing');

  const change = async (n: string, slow: boolean) => {
    if (slow)
      await B.route('**/PlaybackInfo*', async r => {
        await L.sleep(6000);
        await r.continue().catch(() => {}); // (that load may be gone by then)
      });
    for (const p of [A, B]) await watch(p);
    const was = await itemOf(A);
    await A.evaluate(() => window.__wpRoomApp.playNext());
    await L.sleep(250);
    await shot(A, n + '-a-250ms');
    if (slow) {
      await L.sleep(3200);
      await shot(A, n + '-b-waiting');
    }
    L.ck(
      n + ' the next one plays for both',
      await L.until(async () => (await itemOf(A)) !== was && (await on()), 40000)
    );
    await L.sleep(400);
    await shot(A, n + '-c-after');
    await L.sleep(500);
    if (slow) await B.unroute('**/PlaybackInfo*');
    const out = { A: await seen(A), B: await seen(B) };
    for (const [page, rows] of Object.entries(out)) {
      const who = n + ' ' + page + ': ';
      L.ck(who + 'the call never took the half', !rows.some(r => r.slot));
      L.ck(who + 'the cameras stayed put', new Set(rows.map(r => r.cam).filter(Boolean)).size === 1, [
        ...new Set(rows.map(r => r.cam))
      ]);
      const black = rows.filter(r => !r.card && !r.frame && !r.pic && !r.words);
      L.ck(who + 'never a bare black stage', !black.length, black.slice(0, 3));
      const card = rows.filter(r => r.card && r.words);
      L.ck(who + 'the card named it, with nothing to press', card.length && !card.some(r => r.buttons), card[0]);
      const over = rows.filter(r => r.play && !r.card && r.words);
      const first = card[0]?.t,
        end = rows.filter(r => r.words).pop();
      L.log('     ' + who, {
        changes: rows.length,
        cardAt: first,
        wordsTill: end && end.t,
        overPicture: over.length > 0
      });
    }
    return out;
  };
  await change('1', false);
  const late = await change('2', true);
  L.ck(
    '2 A was told who the room waited for',
    late.A.some(r => /wp-bob/.test(r.words)),
    late.A.map(r => r.words).pop()
  );

  // 5. B's stream slows to a crawl: A hears of it before it stops, while it's stopped, and once it's over
  const line = (p: Page) => L.textOf(p, '#wp-status');
  const said: { A: string[]; B: string[] } = { A: [], B: [] };
  let slow = false,
    pieces = 0;
  await B.route(/\/hls1\//, async r => {
    if (slow && ++pieces > 2) await L.sleep(7500); // (3 s of video each)
    await r.continue().catch(() => {});
  });
  slow = true;
  await A.evaluate(() => window.__wpRoomApp.playNext());
  const t5 = Date.now();
  let shown = false;
  while (Date.now() - t5 < 45000) {
    for (const [n, p] of [
      ['A', A],
      ['B', B]
    ] as const) {
      const l = await line(p);
      if (l && l !== said[n][said[n].length - 1]) said[n].push(l);
      if (n === 'A' && /buffering.*about/.test(l) && !shown) {
        shown = true;
        await shot(A, '5-a-waiting');
      }
    }
    await L.sleep(200);
  }
  slow = false;
  L.ck(
    '5 B was told its stream is slow before it stopped',
    said.B.some(l => /slower than it plays/.test(l)),
    said.B
  );
  L.ck(
    "5 A was told B's is running low",
    said.A.some(l => /^wp-bob's video is running low/.test(l)),
    said.A
  );
  L.ck(
    '5 A was told about how long the wait would be',
    said.A.some(l => /^Waiting for wp-bob \(buffering\)… about \d+ s$/.test(l))
  );
  L.ck(
    '5 over: both play on with nothing said',
    await L.until(async () => (await on()) && !(await line(A)), 40000),
    await line(A)
  );
  const e1 = await L.until(async () => ((await ends(A)).said ? ends(A) : null), 5000);
  L.ck('4 the bar says when it ends, and is right', !!e1 && e1.ok, e1);
  await A.evaluate(() => window.__wpRoomApp.togglePlay());
  // (over a minute: what it says may be 5 s early now and 5 s late then)
  const e2 = e1 && (await L.until(async () => ((await ends(A)).said !== e1.said ? ends(A) : null), 80000, 500));
  L.ck('4 a minute of pause later, it ends later', !!e2 && e2.ok, e2 || (await ends(A)));
} catch (e) {
  L.crashed(e);
} finally {
  await browser.close();
  srv.stop();
}
L.finish('episode_change', srv);
