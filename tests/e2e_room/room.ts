// End-to-end: the party room.
// REAL watchparty (watchparty_server.py, its own origin, as in production) serving
// web/room.html, and the REAL throwaway Jellyfin (throwaway_jellyfin.sh) — another
// origin, so every Jellyfin call, stream, segment and subtitle crosses origins like production.
// Two headless Chromes (separate profiles): wp-alice (A) and wp-bob (B), each signing in with Quick
// Connect (the code approved through Jellyfin's API as that user, what jellyfin-web's Quick Connect
// page does). Then:
//   1. A opens a new room with ?item= (a direct-play mp4): both load it paused, together
//   2. A presses play: both start from the shared instant; after 20 s the two players agree
//   3. B pauses (keyboard): A shows "Bob paused at …"; B seeks +10 s: both move
//   4. a converted movie (mkv with AC3 + embedded subrip -> since 11-02 in pieces, hls.js over the
//      server's conversion: tests/e2e_room/movie_pieces.ts; + VTT): plays in step, its text
//      subtitles show and follow the room's offset and look (4a); 4b. ASS with an attached font, drawn by libass
//   5. B reloads: back in the room at the room's position, playing
//   6. an episode near its end: the room moves on to the next one by itself; 6b. ▶ from the very end
//      of an HLS episode; 6c. ▶ on a finished movie starts it over; 6d. a failed player doesn't hold
//      the start, and Retry brings it back; 6e. chat, who-did-what lines, a call and pure call's
//      pause, all inside the room (chat-overlay.js in room mode), and the movie ducking under a voice
//   6f. (before 7) Skip and up next, in a second
//      room, with Jellyfin's MediaSegments stubbed: Skip Intro, the countdown on both, Cancel, Play next;
//      then auto at 95/120 marks the episode Played for both
//   9. (before 7) the room's shows: + Show from search, both browsers download its next episodes while
//      paused (9b. one deleted by hand comes back with Download now, Streaming only too: warned, then off), ▶ plays them from each one's copy
//      in step, and the show follows the room along
//   10. (before 7) a third browser with no copies, "also while streaming" on: it downloads the next episode
//      alongside the room's stream, and its bar shows it
//   7. Jellyfin saw both devices; Stopped when B closes its tab
//   11. the homepage: the rooms listed, New room (a show, a chosen start), Settings (rename, a
//       new start), Delete room
//   12. who can join: an invite-only room is hidden from and closed to others; the creator ticks someone
//       in (they can join; no guest list or Delete for them) and off again (let go on the spot)
// Not in run-tests.sh: .github/workflows/e2e.yml runs it (~4 min). By hand, with Docker:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh
//   node tests/e2e_room/room.ts;   afterwards: bash tests/e2e_jellyfin/throwaway_jellyfin.sh down
// HEADED=1 shows the browsers; SHOTS=dir gets a picture of the chat.
import type { Locator, Page } from 'playwright';
import { readItem } from '../../web/src/shared/jellyfin.ts';
import { flag, number, shape, text } from '../../web/src/shared/shape.ts';
import * as L from './lib.ts';

const readConfig = shape({}, {}),
  readSignedIn = shape({ AccessToken: text }, {}),
  readStopped = shape({ ItemId: text }, { PositionTicks: number }),
  readSeen = shape({ UserData: shape({ Played: flag }, {}) }, {});

// the page's player, as the room page sees it
const state = (p: Page) =>
  p.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('#wp-video video'),
      says = (id: string) => document.getElementById(id)?.textContent ?? '';
    return {
      t: v ? v.currentTime : null,
      paused: v ? v.paused : null,
      rs: v ? v.readyState : 0,
      now: Date.now(),
      status: says('wp-status'),
      title: says('wp-title'),
      subs: says('wp-textsubs'),
      msg: says('wp-msg'),
      src: v ? (v.currentSrc || '').slice(0, 5) : ''
    };
  });
// the two players' positions at one instant (same machine, same clock); NaN without one
async function gap(a: Page, b: Page) {
  const [x, y] = await Promise.all([state(a), state(b)]);
  const at = Math.max(x.now, y.now),
    pa = (x.t ?? NaN) + (x.paused ? 0 : (at - x.now) / 1000),
    pb = (y.t ?? NaN) + (y.paused ? 0 : (at - y.now) / 1000);
  return {
    gap: Number((pa - pb).toFixed(3)),
    a: Number(pa.toFixed(2)),
    b: Number(pb.toFixed(2)),
    paused: [x.paused, y.paused]
  };
}
type Gap = Awaited<ReturnType<typeof gap>>;
// a text subtitle of the fixtures says when it starts: "line N at m:ss" is there from a second after that
const cueStart = (subs: string) => {
  const m = /at (\d):(\d\d)/.exec(subs);
  return m ? Number(m[1]) * 60 + Number(m[2]) + 1 : null;
};

// the bar's settings popover (sound, subtitles, timing, quality): open, for the controls inside
async function openAv(p: Page) {
  if (await p.evaluate(() => document.getElementById('wp-avpop')?.hidden)) await p.click('#wp-avbtn');
}

const srv = await L.serve();
const browser = await L.launch(L.AUTOPLAY, ...L.FAKE_CAMERA);
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  const movieA = await L.itemId(ta, 'WP Test A', 'Movie'),
    movieC = await L.itemId(ta, 'WP Test C', 'Movie');
  const eps = await L.itemIds('Recursive=true&IncludeItemTypes=Episode&SortBy=IndexNumber&searchTerm=WP%20Show', ta);
  const [ep1, ep2, ep3] = eps;
  L.ck('fixtures', movieA && movieC && eps.length >= 2, { movieA, movieC, eps: eps.length });
  if (!movieA || !ep1 || !ep2 || !ep3) throw new Error('not the films this needs');
  const ctxA = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
    ctxB = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  const A = await ctxA.newPage(),
    B = await ctxB.newPage();
  L.logErrors(A, 'A');
  L.logErrors(B, 'B');
  const onBoth = <T>(f: (p: Page) => Promise<T>): Promise<[T, T]> => Promise.all([f(A), f(B)]);
  // both play, and as `is` wants them
  const playing = (ms: number, is: (g: Gap) => boolean = () => true, a = A, b = B) =>
    L.until(async () => {
      const g = await gap(a, b);
      return g.paused.every(x => x === false) && is(g) ? g : null;
    }, ms);
  const pause = async () => {
    if ((await state(A)).paused) return;
    await A.click('#wp-pp');
    await L.until(async () => (await state(A)).paused, 8000);
  };

  // 1. A opens a new room for the movie; B follows the link
  await L.signIn(A, ta, srv.url + '/room?item=' + movieA, L.NO_SHARE);
  const room = await L.roomId(A);
  L.ck('1 a new room got an id in the URL', !!room, room);
  await L.signIn(B, tb, srv.url + '/room/' + room, L.NO_SHARE);
  const loaded = await L.until(async () => {
    const [x, y] = await onBoth(state);
    return x.rs >= 3 && y.rs >= 3 && /Paused/.test(x.status) && /Paused/.test(y.status) ? ([x, y] as const) : null;
  }, 30000);
  L.ck(
    '1 both loaded it, paused, as direct play',
    loaded && loaded[0].paused && loaded[1].paused && loaded[0].src === 'http:',
    loaded
  );
  L.ck('1 the title shows', loaded && /WP Test A/.test(loaded[1].title));

  // 2. A presses play
  await A.click('#wp-pp');
  const both = await playing(15000);
  L.ck('2 both playing after A pressed play', !!both, both);
  await L.sleep(20000);
  const g2 = await gap(A, B);
  L.ck('2 in step after 20 s (< 100 ms apart)', Math.abs(g2.gap) < 0.1 && g2.a > 15, g2);

  // 3. B pauses with the keyboard, then seeks +10 s
  await B.focus('body');
  await B.keyboard.press(' ');
  const p3 = await L.until(async () => {
    const x = await state(A);
    return x.paused && /^wp-bob paused at/.test(x.status) ? x : null;
  }, 5000);
  L.ck(
    '3 B paused for both; A reads "wp-bob paused at …" (no nickname set: the account name)',
    !!p3,
    p3 || (await state(A))
  );
  const before = (await state(A)).t ?? NaN;
  await B.keyboard.press('ArrowRight');
  const s3 = await L.until(async () => {
    const g = await gap(A, B);
    return Math.abs(g.a - (before + 10)) < 0.6 && Math.abs(g.gap) < 0.3 ? g : null;
  }, 8000);
  L.ck('3 B moved it 10 s on for both', !!s3, s3 || (await gap(A, B)));
  const st3 = await state(A);
  L.ck('3 A reads "wp-bob moved to …"', /^wp-bob moved to/.test(st3.status), st3.status);

  // 4. a transcoded item with text subtitles, picked from the search
  await A.fill('#wp-search', 'WP Test C');
  await A.waitForSelector('#wp-results button', { timeout: 8000 });
  await A.click('#wp-results button');
  const l4 = await L.until(async () => {
    const [x, y] = await onBoth(state);
    return /WP Test C/.test(x.title) && /WP Test C/.test(y.title) && x.rs >= 3 && y.rs >= 3 && /Paused/.test(y.status)
      ? ([x, y] as const)
      : null;
  }, 40000);
  L.ck(
    '4 the new item loaded for both (HLS)',
    l4 && l4[0].src === 'blob:' && l4[1].src === 'blob:',
    l4 ? l4.map(x => x.src) : await onBoth(async p => Object.assign(await state(p), { p: await L.player(p) }))
  );
  const subIdx = await A.evaluate(
    () => [...document.querySelectorAll<HTMLOptionElement>('#wp-sub option')].find(x => x.value !== '-1')?.value
  );
  if (!subIdx) throw new Error('no subtitle to pick');
  for (const p of [A, B]) {
    await openAv(p);
    await p.selectOption('#wp-sub', subIdx);
  }
  await A.click('#wp-pp');
  await playing(20000);
  await L.sleep(12000);
  const g4 = await gap(A, B);
  L.ck('4 HLS in step after 12 s (< 150 ms apart)', Math.abs(g4.gap) < 0.15 && g4.a > 8, g4);
  const sub4 = await L.until(
    async () => {
      const x = await state(B);
      return /^line \d+ at \d:\d\d$/.test(x.subs) ? x : null;
    },
    12000,
    200
  );
  L.ck('4 B shows the text subtitle', !!sub4, sub4 && { t: sub4.t, subs: sub4.subs });
  if (sub4) {
    // (a line of theirs stays 7 s)
    const cueAt = cueStart(sub4.subs) ?? NaN,
      t = sub4.t ?? NaN;
    L.ck('4 ... at the right time', t >= cueAt - 0.3 && t <= cueAt + 7.3, { t, cueAt });
  }
  // +3 s offset for everyone (B's buttons): A's subtitle moves early by 3 s
  await openAv(B);
  for (let i = 0; i < 6; i++) await B.click('#wp-off button[data-d="0.5"]');
  const off = await L.until(() => A.evaluate(() => document.getElementById('wp-offv')?.textContent === '+3.0 s'), 5000);
  L.ck('4 the offset reached A', !!off);
  // the first moment a NEW line shows on A: with +3 s it comes 3 s before its own time
  const was = (await state(A)).subs;
  const shifted = await L.until(
    async () => {
      const x = await state(A),
        cueAt = cueStart(x.subs);
      if (cueAt === null || x.t === null || x.subs === was) return null;
      return { t: Number(x.t.toFixed(2)), cueAt, early: Number((cueAt - x.t).toFixed(2)), subs: x.subs };
    },
    15000,
    100
  );
  L.ck(
    '4 ... and A shows a new line 3 s early (video + offset)',
    shifted && Math.abs(shifted.early - 3) <= 0.5,
    shifted
  );

  // 4a. the subtitles' look is the room's: B sets it under tune, A's lines take it
  const look = (p: Page) =>
    p.evaluate(() => {
      const box = document.getElementById('wp-subbox'),
        line = document.getElementById('wp-textsubs'),
        stage = document.getElementById('wp-stage')?.getBoundingClientRect(),
        sample = document.getElementById('wp-subsample');
      if (!box || !line || !stage || !sample) throw new Error('no place for subtitles');
      const c = getComputedStyle(box);
      return {
        size: parseFloat(c.fontSize),
        weight: c.fontWeight,
        color: c.color,
        bg: getComputedStyle(line).backgroundColor,
        up: Number(((parseFloat(c.bottom) / stage.height) * 100).toFixed(1)),
        sample: getComputedStyle(sample).display !== 'none',
        line: line.textContent
      };
    });
  const plain = await look(A);
  await openAv(B);
  await B.click('#wp-substyle summary');
  const sample = await L.until(
    async () => {
      const x = await look(B);
      return !x.line && x.sample ? x : null;
    },
    15000,
    100
  );
  L.ck('4a a sample stands in between lines while the style is open', !!sample, sample);
  L.ck('4a ... only for whoever has it open', !(await look(A)).sample);
  await B.selectOption('#wp-ss-font', 'bold');
  await B.fill('#wp-ss-size', '150');
  await B.fill('#wp-ss-pos', '20');
  await B.fill('#wp-ss-color', '#ffe27a');
  await B.fill('#wp-ss-opacity', '75');
  const styled = await L.until(async () => {
    const x = await look(A);
    return x.bg === 'rgba(0, 0, 0, 0.75)' && x.up > 19.5 ? x : null;
  }, 8000);
  L.ck(
    '4a A has the style B set: bold, half as big again, yellow, a box, 20% up',
    styled &&
      styled.weight === '700' &&
      styled.color === 'rgb(255, 226, 122)' &&
      Math.abs(styled.size / plain.size - 1.5) < 0.02 &&
      styled.up < 20.5,
    { plain, styled: styled || (await look(A)) }
  );

  // 4b. ASS with an attached font (libass), A only: subtitle picks are each viewer's own
  await openAv(B);
  for (let i = 0; i < 6; i++) await B.click('#wp-off button[data-d="-0.5"]'); // back to 0 for D's check
  await A.fill('#wp-search', 'WP Test D');
  await A.waitForSelector('#wp-results button', { timeout: 8000 });
  await A.click('#wp-results button');
  await L.until(async () => {
    const x = await state(A);
    return /WP Test D/.test(x.title) && x.rs >= 3;
  }, 30000);
  const assIdx = await A.evaluate(
    () =>
      [...document.querySelectorAll<HTMLOptionElement>('#wp-sub option')].find(
        x => /ass|eng/i.test(x.textContent) && x.value !== '-1'
      )?.value
  );
  if (!assIdx) throw new Error('no ASS subtitle to pick');
  await openAv(A);
  await A.selectOption('#wp-sub', assIdx);
  await L.slideTo(A, 20.5, 60);
  // opaque pixels on libass's canvas = something drawn; A's room is paused at 20.5 s
  const inked = () =>
    A.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('canvas.libassjs-canvas');
      if (!c?.width) return -1;
      const d = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
      if (!d) throw new Error('the canvas has no pixels to read');
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if ((d[i] ?? 0) > 128) n++;
      return n;
    });
  const ink = await L.until(
    async () => {
      const n = await inked();
      return n > 200 ? n : null;
    },
    15000,
    300
  );
  L.ck(
    '4b no style to set for ASS, which brings its own',
    await A.evaluate(() => document.getElementById('wp-substyle')?.hidden)
  );
  L.ck('4b the room draws ASS subtitles (libass canvas has ink)', !!ink, {
    ink: ink || (await inked()),
    player: await L.player(A)
  });
  // the bar's CC button: off, then back on to the same track; m mutes the movie and gives it back
  const cc = () =>
    A.evaluate(() => {
      const b = document.getElementById('wp-cc');
      return {
        shown: b?.hidden === false,
        on: b?.getAttribute('aria-pressed'),
        sub: window.__wpRoom._debug.player()?.sub,
        list: document.querySelector<HTMLSelectElement>('#wp-sub')?.value
      };
    });
  L.ck('4b CC shows lit with a subtitle on', (await cc()).shown && (await cc()).on === 'true', await cc());
  await A.click('#wp-cc');
  const ccOff = await L.until(async () => {
    const x = await cc();
    return x.on === 'false' && x.sub === -1 && x.list === '-1' && (await inked()) <= 0 ? x : null;
  }, 5000);
  L.ck('4b CC turns the subtitles off (the list follows)', !!ccOff, ccOff || (await cc()));
  await A.click('#wp-cc');
  const ccOn = await L.until(
    async () => {
      const x = await cc();
      return x.on === 'true' && String(x.sub) === assIdx && x.list === assIdx && (await inked()) > 200 ? x : null;
    },
    15000,
    300
  );
  L.ck('4b ... and back on to the same track', !!ccOn, ccOn || (await cc()));
  const vol = () =>
    A.evaluate(() => ({
      slider: document.querySelector<HTMLInputElement>('#wp-vol')?.value,
      mute: document.getElementById('wp-mute')?.getAttribute('aria-pressed'),
      v: document.querySelector<HTMLVideoElement>('#wp-video video')?.volume ?? NaN
    }));
  await A.keyboard.press('m');
  const muted = await L.until(async () => {
    const x = await vol();
    return x.slider === '0' && x.mute === 'true' && x.v === 0 ? x : null;
  }, 3000);
  L.ck('4b m mutes the movie', !!muted, muted || (await vol()));
  await A.click('#wp-mute');
  const unmuted = await L.until(async () => {
    const x = await vol();
    return x.slider === '60' && x.mute === 'false' && Math.abs(x.v - 0.6) < 0.01 ? x : null;
  }, 3000);
  L.ck('4b ... and the speaker button gives it back', !!unmuted, unmuted || (await vol()));
  await openAv(A);
  await A.selectOption('#wp-sub', '-1');
  L.ck('4b ... and stops when turned off', !!(await L.until(async () => (await inked()) <= 0, 5000)));
  await A.click('#wp-pp');
  await playing(20000);

  // 5. B reloads
  await B.reload();
  const back = await playing(30000, g => Math.abs(g.gap) < 0.3);
  L.ck('5 B is back in the room, playing in step', !!back, back || (await gap(A, B)));
  L.ck("5 ... with the room's subtitle style", (await look(B)).weight === '700', await look(B));

  // 6. an episode near its end moves on by itself
  await A.fill('#wp-search', 'WP Show');
  await A.waitForSelector('#wp-results button', { timeout: 8000 });
  await A.click('#wp-results button:has-text("E1 ")');
  await L.until(async () => {
    const [x, y] = await onBoth(state);
    return /E1 /.test(x.title) && /E1 /.test(y.title) && x.rs >= 3 && y.rs >= 3;
  }, 40000);
  await A.click('#wp-pp');
  L.ck('6 playing', !!(await playing(20000)));
  // seek to 6 s before the end (episodes are 120 s)
  await L.slideTo(A, 114, 120);
  const next = await L.until(
    async () => {
      const [x, y] = await onBoth(state);
      return /E2 /.test(x.title) && /E2 /.test(y.title) ? [x.title, y.title] : null;
    },
    40000,
    500
  );
  L.ck(
    '6 the room moved on to episode 2 for both',
    !!next,
    next ||
      (await onBoth(p =>
        p.evaluate(() => {
          const d = window.__wpRoom._debug,
            tl = d.tl();
          return {
            phase: tl?.phase,
            why: tl?.why,
            queue: tl?.queue.length,
            p: d.player(),
            sent: d.sent()
          };
        })
      ))
  );
  const p6 = await playing(30000);
  L.ck('6 ... and it plays', !!p6, p6);

  // 6b. the slider dragged to the very end of an HLS episode while paused, then ▶: no hang at the
  // start gate (the seek stops a second short of the end; the tail needs less buffered), and it ends
  await A.click('#wp-pp');
  await L.until(async () => {
    const g = await gap(A, B);
    return g.paused[0] && g.paused[1];
  }, 8000);
  await L.slideTo(A, 120, 120);
  await L.sleep(1500);
  await A.click('#wp-pp');
  const e3 = await L.until(
    async () => {
      const [x, y] = await onBoth(state);
      return /E3 /.test(x.title) && /E3 /.test(y.title) ? [x.title, y.title] : null;
    },
    30000,
    500
  );
  L.ck(
    '6b ▶ from the very end of an HLS episode plays it out and moves on',
    !!e3,
    e3 || (await A.evaluate(() => window.__wpRoom._debug.tl()))
  );

  // 6c. ▶ on a finished movie starts it over for both
  await A.fill('#wp-search', 'WP Test D');
  await A.waitForSelector('#wp-results button', { timeout: 8000 });
  await A.click('#wp-results button');
  await L.until(async () => {
    const [x, y] = await onBoth(state);
    return /WP Test D/.test(x.title) && /WP Test D/.test(y.title) && x.rs >= 3 && y.rs >= 3;
  }, 30000);
  await L.slideTo(A, 60, 60);
  await L.sleep(1000);
  await A.click('#wp-pp');
  const fin = await L.until(
    async () => {
      const x = await state(B);
      return x.status === 'Finished.' ? x : null;
    },
    20000,
    300
  );
  L.ck('6c the movie finished for both ("Finished.")', !!fin, fin || (await state(B)));
  await B.click('#wp-pp');
  const again = await playing(20000, g => g.a < 10);
  L.ck('6c ▶ after "Finished." starts it over for both', !!again, again || (await gap(A, B)));

  // 6d. B's player gives up: A can still start; Retry brings B back in step
  await B.evaluate(() => window.__wpRoom._debug.fail('Test failure.'));
  await pause();
  await A.click('#wp-pp');
  const solo = await L.until(async () => {
    const x = await state(A);
    return !x.paused ? x : null;
  }, 10000);
  L.ck(
    "6d with B failed, A still starts (B doesn't hold the gate)",
    !!solo,
    solo || (await A.evaluate(() => window.__wpRoom._debug.tl()))
  );
  await B.click('#wp-msg button');
  const rejoined = await playing(30000, g => Math.abs(g.gap) < 0.3);
  L.ck('6d Retry: B plays in step again', !!rejoined, rejoined || (await gap(A, B)));

  // 6e. the chat in the room (chat-overlay.js in room mode): messages, who-did-what notices (pop-ups),
  // a call, and pure call's pause going through the room's timeline
  const chatText = (p: Page) =>
    p.evaluate(() => document.querySelector<HTMLElement>('.wp-panel [data-wp="msgs"]')?.textContent ?? '');
  L.ck(
    '6e the overlay is in the room (chat panel built, room mode)',
    await L.until(() => A.evaluate(() => !!document.querySelector('.wp-panel') && !!window.__wpNotice), 10000)
  );
  await A.$eval('.wp-panel [data-wp="input"]', (box: HTMLTextAreaElement) => {
    box.value = 'hello from the room';
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  const got = await L.until(async () => /hello from the room/.test(await chatText(B)), 8000);
  L.ck('6e a chat message reaches B', !!got, (await chatText(B)).slice(-200));
  // one socket per tab (review S6): the overlay rides the room page's socket, so two tabs are two clients
  const joins = srv.lines.filter(l => l.includes('join group=room:' + room + ' '));
  L.ck(
    '6e one socket per tab: the room never held more clients than tabs',
    joins.length >= 2 && !joins.some(l => / clients=([3-9]|\d\d)/.test(l)),
    joins.slice(-4)
  );
  if (!(await state(A)).paused) await A.click('#wp-pp');
  const noticeText = (p: Page) =>
    p.evaluate(() => (window.__WATCHPARTY_TEST__.notices ?? []).map(n => n.text).join('\n'));
  const line = await L.until(async () => /wp-alice paused at \d/.test(await noticeText(B)), 8000);
  L.ck('6e B gets the notice "wp-alice paused at …"', !!line, (await noticeText(B)).slice(-300));
  L.ck(
    '6e A\'s own notice says "You paused at …"',
    /You paused at \d/.test(await noticeText(A)),
    (await noticeText(A)).slice(-300)
  );
  await A.click('#wp-pp');
  await playing(15000);
  // (the dock takes no click for 0.6 s after it comes back over the movie, chat-overlay.js DOCK_SHOW_GUARD_MS, and
  // the message above or the mouse just brought it back: pressed again until it did something, as a person would)
  const press = async (p: Page, name: string, did: string) => {
    const done = () => p.locator(did).isVisible();
    await L.until(async () => {
      if (await done()) return true;
      await p.click(`[data-wp="${name}"]`);
      return done();
    }, 10000);
  };
  for (const p of [A, B]) {
    await press(p, 'callbtn', '[data-wp="callbtnvoice"]'); // Call, then Voice only
    await p.click('[data-wp="callbtnvoice"]');
  }
  const call = await L.until(
    async () => {
      const s = await onBoth(p =>
        p.evaluate(() => {
          const x = window.__wpCall.snapshot();
          return Object.values(x.peers).map(y => y.state);
        })
      );
      return s[0].includes('connected') && s[1].includes('connected') ? s : null;
    },
    25000,
    500
  );
  L.ck('6e A and B are in a call in the room (peers connected)', !!call, call);
  await A.evaluate(() => window.__WATCHPARTY_TEST__.setPureCall(true));
  const purePause = await L.until(async () => {
    const g = await gap(A, B);
    const x = await state(B);
    return g.paused[0] && g.paused[1] && /wp-alice paused/.test(x.status) ? x.status : null;
  }, 8000);
  L.ck('6e pure call paused the movie for both, through the room', !!purePause, purePause || (await state(B)));
  await A.evaluate(() => window.__WATCHPARTY_TEST__.setPureCall(false));
  // the movie ducks under the partner's voice (A's fake mic beeps inside the hold, so the depth stays
  // up): only the <video>'s own volume moves, a new <video> picks it up, and leaving gives it back
  const duckB = () =>
    B.evaluate(() => {
      const v = document.querySelector<HTMLVideoElement>('#wp-video video');
      return {
        item: window.__wpRoom._debug.tl()?.item,
        vol: v ? v.volume : null,
        slider: document.querySelector<HTMLInputElement>('#wp-vol')?.value,
        pref: localStorage.getItem('wp_room_vol')
      };
    });
  const VOL0 = 0.6; // the movie's default volume (room/player/volume.ts VOL_DEFAULT)
  const dip = await L.until(
    async () => {
      const x = await duckB();
      return x.vol !== null && x.vol < VOL0 * 0.4 ? x : null;
    },
    8000,
    200
  );
  L.ck("6e A's voice lowers B's movie: .volume dips", !!dip, dip || (await duckB()));
  L.ck("6e the slider and wp_room_vol don't see it", !!dip && dip.slider === '60' && dip.pref === null, dip);
  await A.fill('#wp-search', 'WP Test A'); // (direct play: no roll to hold step 9's download slot)
  await A.waitForSelector('#wp-results button', { timeout: 8000 });
  await A.click('#wp-results button');
  const dip2 = await L.until(
    async () => {
      const x = await duckB();
      return dip && x.item !== dip.item && x.vol !== null && x.vol < VOL0 * 0.4 ? x : null;
    },
    30000,
    200
  );
  L.ck('6e the duck survives an item change (the new <video> starts lowered)', !!dip2, dip2 || (await duckB()));
  for (const p of [A, B]) await press(p, 'callleave', '[data-wp="callbtn"]');
  const undip = await L.until(
    async () => {
      const x = await duckB();
      return x.vol !== null && Math.abs(x.vol - VOL0) < 0.01 ? x : null;
    },
    5000,
    200
  );
  L.ck('6e after leaving the call .volume is back (to the 60% default)', !!undip, undip || (await duckB()));
  await L.camera(process.env.SHOTS)(A, 'room-chat.png');

  // 6f. Skip and up next on the 120 s WP Show episodes, in a second room on pages
  // of their own: a page keeps an item's segments for its life, and A and B already asked Jellyfin (none).
  // The throwaway's MinResumeDurationSeconds goes to 0 for it: Jellyfin marks anything under it (300 s)
  // Played at any stop past 5%, so with the default these episodes come out Played with or without
  // report()'s fix. Played is cleared afterwards, or repeat runs fail steps 9 and 10.
  await pause();
  const SEGS = JSON.stringify({
    Items: [
      { Type: 'Intro', StartTicks: 5e7, EndTicks: 40e7 },
      { Type: 'Outro', StartTicks: 80e7, EndTicks: 100e7 },
      { Type: 'Preview', StartTicks: 101e7, EndTicks: 120e7 }
    ],
    TotalRecordCount: 3,
    StartIndex: 0
  });
  const sysConfig = await L.ask(readConfig, '/System/Configuration', ta);
  const A2 = await ctxA.newPage(),
    B2 = await ctxB.newPage(),
    stops: NonNullable<ReturnType<typeof readStopped>>[] = [];
  for (const p of [A2, B2]) {
    await p.route('**/MediaSegments/*', r =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: SEGS
      })
    );
    p.on('request', q => {
      const said = /\/Sessions\/Playing\/Stopped/.test(q.url()) && readStopped(q.postDataJSON());
      if (said) stops.push(said);
    });
  }
  const box = (p: Page) =>
    p.evaluate(() => {
      const shown = (id: string) => {
          const e = document.getElementById(id);
          return e?.hidden === false ? e : null;
        },
        tl = window.__wpRoom._debug.tl(),
        v = document.querySelector<HTMLVideoElement>('#wp-video video');
      return {
        item: tl?.item,
        phase: tl?.phase,
        why: tl?.why,
        nextAt: tl ? tl.nextAt : undefined,
        stay: tl?.stay,
        t: v ? v.currentTime : null,
        skip: shown('wp-skip')?.textContent,
        up: shown('wp-upnext')?.innerText
      };
    });
  const bothPages = (is: (x: Awaited<ReturnType<typeof box>>) => unknown, ms: number) =>
    L.until(async () => {
      const [x, y] = await Promise.all([box(A2), box(B2)]);
      return is(x) && is(y) ? ([x, y] as const) : null;
    }, ms);
  const seekPage = (p: Page, s: number) => L.slideTo(p, s, 120);
  const clearPlayed = async () => {
    for (const tok of [ta, tb]) for (const e of eps) await L.jf('/UserPlayedItems/' + e, tok, { method: 'DELETE' });
  };
  try {
    await clearPlayed();
    await A2.goto(srv.url + '/room?item=' + ep1);
    const room6f = await L.roomId(A2);
    await B2.goto(srv.url + '/room/' + room6f);
    L.ck(
      '6f both on episode 1, paused',
      !!(await bothPages(x => x.item === ep1 && x.phase === 'paused' && x.t !== null, 40000))
    );
    await A2.click('#wp-pp');
    L.ck('6f playing', !!(await playing(20000, () => true, A2, B2)));
    await seekPage(A2, 6);
    const intro = await bothPages(x => x.skip === 'Skip Intro', 15000);
    L.ck('6f Skip Intro shows on both with no mouse movement', !!intro, intro || [await box(A2), await box(B2)]);
    await B2.click('#wp-skip');
    const at40 = await playing(20000, g => Math.abs(g.gap) < 0.3 && g.a >= 40 && g.a < 46, A2, B2);
    L.ck("6f B's Skip puts both at 40 s, in step", !!at40, at40 || (await gap(A2, B2)));
    await seekPage(A2, 79);
    const count = await bothPages(x => typeof x.nextAt === 'number' && x.up, 15000);
    L.ck(
      '6f both show the same nextAt',
      count && count[0].nextAt === 95 && count[1].nextAt === 95,
      count || [await box(A2), await box(B2)]
    );
    await B2.click('#wp-upnext-cancel');
    const cancel = await bothPages(x => x.nextAt === null && x.stay, 5000);
    L.ck("6f B's Cancel clears it on A", !!cancel, cancel || (await box(A2)));
    await seekPage(A2, 117);
    const stop = await bothPages(x => x.why === 'ended' && x.up, 30000);
    L.ck(
      '6f the room stops at the end, Play next offered',
      stop && stop[0].item === ep1 && /Play next/.test(stop[1].up ?? ''),
      stop || [await box(A2), await box(B2)]
    );
    await B2.click('#wp-upnext-go');
    L.ck(
      '6f Play next moves both',
      !!(await bothPages(x => x.item === ep2 && x.why === 'next' && x.phase === 'playing', 30000))
    );

    await L.jf('/System/Configuration', ta, {
      method: 'POST',
      body: JSON.stringify({ ...sysConfig, MinResumeDurationSeconds: 0 })
    });
    await seekPage(A2, 79);
    L.ck('6f armed again on episode 2', !!(await bothPages(x => x.nextAt === 95, 15000)));
    stops.length = 0; // (a jump ahead loads a Jellyfin stream again: a Stopped of its own, where it was)
    let last = 0;
    const auto = await L.until(
      async () => {
        const x = await box(A2);
        if (x.item === ep2 && x.t !== null) last = x.t;
        return x.item === ep3 ? x : null;
      },
      30000,
      100
    );
    L.ck('6f auto moved the room at 95/120', !!auto && last > 93.5 && last < 97, { last, item: auto?.item });
    L.ck('6f ... both', !!(await bothPages(x => x.item === ep3, 10000)));
    const runtime = (await L.ask(readItem, '/Items/' + ep2 + '?userId=' + (await L.userId(ta)), ta)).RunTimeTicks;
    const atRuntime = await L.until(() => stops.filter(s => s.ItemId === ep2).length >= 2, 8000);
    L.ck(
      '6f Stopped at the full runtime from both',
      atRuntime && runtime && stops.filter(s => s.ItemId === ep2).every(s => s.PositionTicks === runtime),
      stops
    );
    for (const [n, tok] of [
      ['A', ta],
      ['B', tb]
    ] as const) {
      const me = await L.userId(tok);
      const played = await L.until(
        async () => (await L.ask(readSeen, '/Items/' + ep2 + '?userId=' + me, tok)).UserData.Played,
        8000
      );
      L.ck('6f UserData.Played true for ' + n, !!played);
    }
  } finally {
    await A2.close();
    await B2.close();
    await L.sleep(1500); // (their tabs' Stopped lands first)
    await L.jf('/System/Configuration', ta, { method: 'POST', body: JSON.stringify(sysConfig) });
    await clearPlayed();
  }

  // 9. the room's shows: added from search, both browsers download the next episodes while the room
  // is paused, ▶ plays from each one's copy, in step, and the show follows the room along
  for (const p of [A, B])
    await p.evaluate(() => {
      localStorage.setItem('wp_lc_room_quiet_ms', '1000');
      window.__wpHost.setPref('wp_lc_ahead', '2');
    });
  await pause();
  // (B's downloads get no further than their booking until 9 has used the bar's chip, there only while one is
  // under way: here they take a second or two)
  let onWithIt = () => {};
  const held9 = new Promise<void>(res => {
    onWithIt = res;
  });
  await B.route('**/copies/slot', r => held9.then(() => r.continue()));
  await A.fill('#wp-search', 'WP Show');
  await A.waitForSelector('#wp-results .wp-add', { timeout: 8000 });
  await A.click('#wp-results .wp-res:has-text("(show)") .wp-add');
  const listed = await L.until(
    () =>
      B.evaluate(() => {
        const sh = window.__wpRoom._debug.shows();
        return sh?.length === 1 && sh[0]?.next ? { next: sh[0].next } : null;
      }),
    8000
  );
  L.ck("9 B's room has the show, with a start episode (A's Next Up)", !!listed, listed);
  L.ck(
    '9 ... and leads to Settings, Shows',
    await A.evaluate(() => !!document.querySelector('#wp-set-shows.wp-set-on'))
  );
  await A.click('#wp-settings-close'); // (over the page)
  await B.click('#wp-showsbtn');
  const panel = await L.until(
    () =>
      B.evaluate(() => {
        const row = document.querySelector<HTMLElement>('#wp-showlist .wp-show'),
          ep = row?.querySelectorAll('select')[1];
        return ep && /WP Show/.test(row.textContent) && ep.value === window.__wpRoom._debug.shows()?.[0]?.next
          ? row.innerText
          : null;
      }),
    8000
  );
  L.ck("9 B's Settings, Shows lists it at its next episode", !!panel, panel);
  // the other ways there: the bar's download chip, and a show added from the search that the list already has
  const atShows = () => B.evaluate(() => !!document.querySelector('#wp-set-shows.wp-set-on:not([hidden])'));
  await B.click('#wp-settings-close');
  L.ck(
    '9 closed: the keyboard is back on the Shows button',
    (await B.evaluate(() => document.activeElement?.id)) === 'wp-showsbtn'
  );
  await B.click('#wp-dl');
  L.ck("9 the bar's download chip leads to Shows", await atShows());
  onWithIt();
  await B.click('#wp-copies');
  await B.waitForSelector('.wp-lc-dlg', { timeout: 8000 });
  await B.keyboard.press('Escape');
  await B.waitForSelector('.wp-lc-dlg', { state: 'detached', timeout: 8000 });
  L.ck(
    '9 Copies… opens over it; Escape closes the copies alone, the keyboard back on Copies…',
    (await atShows()) &&
      (await B.evaluate(() => !document.querySelector('.wp-lc-dlg') && document.activeElement?.id === 'wp-copies'))
  );
  await B.click('#wp-settings-close');
  await B.fill('#wp-search', 'WP Show');
  await B.waitForSelector('#wp-results .wp-add', { timeout: 8000 });
  await B.click('#wp-results .wp-res:has-text("(show)") .wp-add');
  L.ck('9 + Show on a show the list already has: Shows, with it', !!(await L.until(atShows, 3000)));
  const dl9 = await L.until(
    async () => {
      const s2 = await onBoth(p =>
        p.evaluate(() => {
          const next = window.__wpRoom._debug.shows()?.[0]?.next;
          return next ? window.__wpLocalCopy.status(next).state : null;
        })
      );
      return s2[0] === 'done' && s2[1] === 'done' ? s2 : null;
    },
    240000,
    2000
  );
  L.ck(
    "9 both browsers downloaded the show's next episode while the room was paused",
    !!dl9,
    dl9 || (await onBoth(p => p.evaluate(() => document.getElementById('wp-showlist')?.innerText)))
  );
  const nextId = listed?.next;
  if (!nextId) throw new Error('no show to go on with');
  // a copy deleted here by hand isn't fetched ahead again, but Download now fetches it (10-31: the
  // room's episodes, deleted while not wanting copies, stayed blocked and the button said "all downloaded")
  const del9 = await B.evaluate(
    id => window.__WP_LC_TEST__.remove(id).then(() => window.__wpLocalCopy.nowState()),
    nextId
  );
  L.ck('9b B deletes its copy: Download now can fetch it again', del9 && del9.can === true, del9);
  await B.click('#wp-dlnow');
  const back9 = await L.until(
    () => B.evaluate(id => window.__wpLocalCopy.status(id).state === 'done', nextId),
    120000,
    1000
  );
  L.ck(
    '9b Download now brought the deleted episode back',
    !!back9,
    back9 || (await B.evaluate(id => window.__wpLocalCopy.status(id), nextId))
  );
  // with Streaming only on, Download now still downloads: a first click warns it turns Streaming only
  // off (nothing changes), the second does that and downloads
  const so9 = await B.evaluate(id => {
    window.__WP_LC_TEST__.setStreamOnly(true);
    return window.__WP_LC_TEST__.remove(id).then(() => window.__wpLocalCopy.nowState());
  }, nextId);
  L.ck('9b Streaming only on: Download now is still offered', so9 && so9.can === true && so9.why === 'streamonly', so9);
  await B.click('#wp-dlnow');
  const warn9 = await B.evaluate(() => ({
    text: document.getElementById('wp-dlnow')?.textContent,
    so: window.__wpLocalCopy.streamOnly(),
    job: window.__wpLocalCopy.job()
  }));
  L.ck(
    '9b first click: the button warns, Streaming only still on, nothing downloading',
    /Turn off Streaming only/.test(warn9.text ?? '') && warn9.so && !warn9.job,
    warn9
  );
  await B.click('#wp-dlnow');
  const back9b = await L.until(
    () =>
      B.evaluate(id => !window.__wpLocalCopy.streamOnly() && window.__wpLocalCopy.status(id).state === 'done', nextId),
    120000,
    1000
  );
  L.ck(
    '9b second click: Streaming only off and the episode downloaded',
    !!back9b,
    back9b ||
      (await B.evaluate(id => ({ so: window.__wpLocalCopy.streamOnly(), st: window.__wpLocalCopy.status(id) }), nextId))
  );
  await B.click('#wp-showlist .wp-show .wp-play');
  const fromCopy = await L.until(async () => {
    const x = await onBoth(p =>
      p.evaluate(() => {
        const d = window.__wpRoom._debug.player();
        const v = document.querySelector<HTMLVideoElement>('#wp-video video');
        return d && v
          ? {
              item: d.item,
              src: (v.currentSrc || '').slice(0, 5),
              rs: v.readyState,
              tag: !!document.getElementById('wp-copytag')
            }
          : null;
      })
    );
    return x.every(y => y?.item === nextId && y.src === 'blob:' && y.rs >= 3) ? x : null;
  }, 30000);
  L.ck('9 ▶ on the show: both play its next episode from their own copy ("your copy")', !!fromCopy?.[0]?.tag, fromCopy);
  await A.click('#wp-pp');
  await playing(15000);
  await L.sleep(8000);
  const g9 = await gap(A, B);
  L.ck('9 the copies play in step (< 100 ms)', Math.abs(g9.gap) < 0.1, g9);
  // to the end: the room moves on, and the show's start follows
  await L.slideTo(A, 120, 120);
  const moved = await L.until(
    () =>
      A.evaluate(n => {
        const on = window.__wpRoom._debug.tl()?.item,
          next = window.__wpRoom._debug.shows()?.[0]?.next;
        return on && on !== n && next === on ? { item: on, next } : null;
      }, nextId),
    30000,
    500
  );
  L.ck(
    '9 the room moved to the next episode and the show is up to it',
    !!moved,
    moved || (await A.evaluate(() => window.__wpRoom._debug.tl()))
  );

  // 9c. (2026-11-11) the room leaves an episode at 95% for a movie: the show moves on past it (it had
  // stayed on Show B S2E19, left at 96% for another show), then ▶ on the show plays where it is now
  await pause();
  await L.slideTo(A, 114, 120);
  await L.until(
    async () => {
      const tl = await A.evaluate(() => window.__wpRoom._debug.tl());
      const p = await L.player(A);
      return p?.end && tl && tl.pos >= p.end * 0.9;
    },
    8000,
    250
  );
  await A.fill('#wp-search', 'WP Test D');
  await A.click('#wp-results .wp-res:has-text("WP Test D") button[title="Play it for the room"]');
  const left9 = await L.until(
    () =>
      B.evaluate(n => {
        const next = window.__wpRoom._debug.shows()?.[0]?.next,
          on = window.__wpRoom._debug.tl()?.item;
        return on && on !== n && next && next !== n ? { next, on } : null;
      }, moved?.item),
    15000,
    500
  );
  L.ck(
    '9c left at 95% for a movie: the show moved on past that episode',
    !!left9 && left9.next !== left9.on,
    left9 || (await B.evaluate(() => window.__wpRoom._debug.shows()))
  );
  await B.click('#wp-showsbtn').catch(() => {});
  await B.click('#wp-showlist .wp-show .wp-play');
  const back9c = await L.until(
    () =>
      A.evaluate(n => {
        const d = window.__wpRoom._debug.player();
        return !!n && window.__wpRoom._debug.tl()?.item === n && d?.item === n && (d.rs ?? 0) >= 3;
      }, left9?.next),
    30000,
    500
  );
  L.ck('9c ▶ on the show plays the episode after the one left', !!back9c);
  await A.click('#wp-pp');
  await playing(15000);
  // the night's other blind spots, in this run's telemetry: each page, what each browser holds, the
  // copy deleted by hand in 9b
  const pages9 = L.rowsOf(srv, 'page');
  L.ck(
    "9c each room page reported itself, with its device and the server's User-Agent",
    new Set(pages9.map(r => r.user)).size >= 2 && pages9.every(r => r.deviceId && /Chrome/.test(r.ua || '') && r.build),
    pages9
  );
  L.ck('9c what each browser holds reached the server', L.rowsOf(srv, 'copies').length > 0);
  const events9 = L.rowsOf(srv, 'copyevent');
  L.ck(
    '9c the copy B deleted by hand is in it',
    events9.some(r => r.action === 'deleted' && r.reason === 'hand' && r.itemId === nextId),
    events9
  );
  const plays9 = L.rowsOf(srv, 'play').filter(r => r.action === 'ok');
  L.ck(
    '9c play rows say the sound heard',
    plays9.some(r => r.sound !== undefined),
    plays9.slice(-3)
  );

  // 10. a third browser with no copies (D) joins while the room streams an episode, with "also while
  // streaming" on: once its stream holds the rest of the episode it downloads the show's next one
  // alongside, and its bar says so
  const ctxD = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  await ctxD.addInitScript(wp => {
    if (location.origin !== wp) return;
    localStorage.setItem('wp_room_sets_at', '9e15'); // (the room's settings seed from these)
    localStorage.setItem('wp_lc_stream_share', 'on');
    localStorage.setItem('wp_lc_share_calm_ms', '3000');
    localStorage.setItem('wp_lc_ahead', '2');
    localStorage.setItem('wp_lc_room_quiet_ms', '600000'); // (not the paused kind)
  }, srv.url);
  const D = await ctxD.newPage();
  // D on a ~4 Mbps link: the stream fills its bank in ~30 s, the copy takes ~30 s more
  const cdp = await ctxD.newCDPSession(D);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 20,
    downloadThroughput: 500000,
    uploadThroughput: 500000
  });
  const roomNow = await A.evaluate(() => location.pathname);
  const showsNow = await A.evaluate(() => window.__wpRoom._debug.shows());
  await L.signIn(D, ta, srv.url + roomNow, L.NO_SHARE);
  const want = showsNow?.[0]?.next; // the room is on the show's next episode: D downloads the one after
  const seen = new Set<string>();
  // job.share is only ever set for a download alongside a stream (local-copy.js shareTick), so it alone
  // is the check. It used to also need D's video NOT paused: on 10-31 every sample with a share job
  // had D paused by a room-wide wait (any phase but playing pauses the player), and the step failed
  // although the copy was saved. Paused is kept in the detail instead.
  const shared = await L.until(
    async () => {
      const x = await D.evaluate(() => {
        const j = window.__wpLocalCopy.job(),
          dl = document.getElementById('wp-dl');
        const v = document.querySelector<HTMLVideoElement>('#wp-video video');
        return {
          job: j && { item: j.itemId, share: j.share, mode: j.mode },
          dl: dl && !dl.hidden ? dl.textContent : '',
          src: v ? (v.currentSrc || '').slice(0, 5) : '',
          paused: v ? v.paused : null
        };
      });
      if (x.dl) seen.add(x.dl);
      return x.job?.share && x.job.item !== want ? { ...x, job: x.job } : null;
    },
    90000,
    300
  );
  L.ck(
    '10 D (streaming, no copies) downloads the next episode alongside the stream',
    !!shared,
    shared ||
      (await D.evaluate(() => {
        const { share: sh, st } = window.__WP_LC_TEST__,
          v = document.querySelector<HTMLVideoElement>('#wp-video video'),
          b = v?.buffered;
        return {
          share: {
            mode: sh.mode,
            why: sh.why,
            busy: sh.busy,
            retryIn: sh.retryAt - Date.now(),
            peak: sh.peak,
            pipe: sh.pipe,
            left: sh.left,
            ahead: sh.ahead,
            looked: sh.looked
          },
          note: st.note,
          copies: st.idx && Object.keys(st.idx.copies),
          list: window.__wpRoom._debug.shows(),
          enabled: st.enabled,
          t: v?.currentTime,
          buf: b?.length ? [b.start(0), b.end(b.length - 1)] : null,
          p: window.__wpRoom._debug.player()
        };
      }))
  );
  await L.until(
    async () => {
      // the bar updates once a second: watch it while the download runs
      const t = await D.evaluate(() => {
        const dl = document.getElementById('wp-dl');
        return dl && !dl.hidden ? dl.textContent : '';
      });
      if (t) seen.add(t);
      return [...seen].some(x => /\(alongside\)/.test(x));
    },
    15000,
    250
  );
  L.ck(
    '10 ... and its bar shows the download ("↓ … (alongside)")',
    [...seen].some(t => /^↓ .*\(alongside\)$/.test(t)),
    [...seen].slice(0, 5)
  );
  const done10 = await L.until(
    () => D.evaluate(id => !!id && window.__wpLocalCopy.status(id).state === 'done', shared?.job.item),
    60000,
    500
  );
  L.ck('10 ... which completes', !!done10);
  const spells = () => L.rowsOf(srv, 'copyshare');
  L.ck(
    '10 the server got the spell in its telemetry (copyshare start, tail)',
    !!(await L.until(() => spells().some(r => r.action === 'start' && r.mode === 'tail'), 10000, 500)),
    spells()
  );
  await ctxD.close();

  // 7. Jellyfin's view (this run's devices only: an earlier run's sessions linger in the throwaway)
  const devs = await onBoth(p => p.evaluate(() => localStorage.getItem('wp_room_device')));
  const sessions = (await L.sessions(ta)).filter(
    s => s.Client === 'watchparty-room' && devs.some(d => d !== null && d === s.DeviceId)
  );
  L.ck(
    '7 Jellyfin sees both room devices playing',
    sessions.filter(s => s.NowPlayingItem).length === 2,
    sessions.map(s => ({
      user: s.UserName,
      playing: s.NowPlayingItem?.Name,
      method: s.PlayState?.PlayMethod
    }))
  );
  await B.close();
  const stopped = await L.until(
    async () => {
      const s = (await L.sessions(ta)).filter(x => x.DeviceId === devs[1]);
      return s.every(x => !x.NowPlayingItem);
    },
    10000,
    500
  );
  L.ck('7 B closing its tab reported Stopped', stopped);

  // 11. the homepage: the rooms, New room (a show + a chosen start), Settings (Shows, This room), Delete room
  const thisRoom = async (p: Page) => {
    await p.click('#wp-showsbtn');
    await p.click('.wp-set-go[data-for="wp-set-room"]');
  };
  const ctxE = await browser.newContext({ viewport: { width: 1300, height: 800 } });
  const E = await ctxE.newPage();
  await L.signIn(E, ta, srv.url + '/', L.NO_SHARE);
  const homeList = await L.until(
    () =>
      E.evaluate(() => {
        const t = document.getElementById('wp-roomlist')?.innerText;
        return t && /Unnamed room/.test(t) ? t : null;
      }),
    15000
  );
  L.ck(
    "11 the homepage lists the rooms (the e2e's own, unnamed, with who's in it)",
    !!homeList,
    homeList || (await E.evaluate(() => document.body.innerText.slice(0, 300)))
  );
  await E.click('#wp-newroom'); // (the room editor, in its dialog)
  await E.fill('#wp-editor .wp-ed-name', 'Film Fridays');
  await E.fill('#wp-editor .wp-ed-find input', 'WP Show');
  await E.waitForSelector('#wp-editor .wp-ed-res [role=option]', { timeout: 8000 });
  await E.click('#wp-editor .wp-ed-res [role=option]');
  // the episode a show starts at, once its select has them. -> its id
  const startAt = async (select: Locator, name: string) => {
    await L.until(async () => (await select.locator('option').count()) >= 5, 10000);
    return select.evaluate((x: HTMLSelectElement, start) => {
      const o = [...x.options].find(y => y.textContent.startsWith(start));
      if (!o) throw new Error('no episode ' + start);
      x.value = o.value;
      x.dispatchEvent(new Event('change', { bubbles: true })); // (as a real one does)
      return o.value;
    }, name + ' ');
  };
  const pick2 = await startAt(E.locator('#wp-editor .wp-ed-row select:nth-of-type(2)').first(), 'E2');
  await E.click('#wp-editor .wp-primary');
  await E.waitForURL(/\/room\/[a-z0-9]+$/, { timeout: 10000 });
  const made = await L.until(
    () =>
      E.evaluate(() => {
        const sh = window.__wpRoom._debug.shows();
        const n = document.getElementById('wp-roomname')?.textContent;
        return sh?.length === 1 && n ? { name: n, next: sh[0]?.next } : null;
      }),
    15000
  );
  L.ck(
    '11 Create room: in the new room, named, its show starting at the episode picked',
    !!made && made.name === 'Film Fridays' && made.next === pick2,
    { made, pick2 }
  );
  const newRoom = await L.roomId(E);
  await E.click('#wp-showsbtn');
  const pick3 = await startAt(E.locator('#wp-showlist select').nth(1), 'E3');
  await E.click('.wp-set-go[data-for="wp-set-room"]');
  await E.fill('#wp-set-roomname', 'Movie Saturdays');
  await E.press('#wp-set-roomname', 'Enter');
  const edited = await L.until(
    () =>
      E.evaluate(want => {
        const n = document.getElementById('wp-roomname')?.textContent;
        return n === 'Movie Saturdays' && window.__wpRoom._debug.shows()?.[0]?.next === want ? n : null;
      }, pick3),
    8000
  );
  L.ck(
    '11 Settings: renamed, and the show starts at the new episode',
    !!edited,
    await E.evaluate(() => ({
      n: document.getElementById('wp-roomname')?.textContent,
      shows: window.__wpRoom._debug.shows()
    }))
  );
  // a movie added, moved up over the show, and the show taken off (each a click, saved at once)
  await E.click('.wp-set-go[data-for="wp-set-shows"]');
  await E.fill('#wp-showadd input', 'WP Test A');
  await E.click('#wp-showadd .wp-ed-res [role=option]', { timeout: 8000 });
  const kinds = () =>
    E.evaluate(() =>
      window.__wpRoom._debug
        .shows()
        ?.map(x => (x.movie ? 'movie' : 'show'))
        .join()
    );
  const kindsAre = (want: string) => L.until(async () => (await kinds()) === want, 8000);
  L.ck('11 Shows: a movie added', !!(await kindsAre('show,movie')), await kinds());
  await E.click('#wp-showlist .wp-show:nth-child(2) button[aria-label^="Earlier"]');
  L.ck('11 Shows: moved up', !!(await kindsAre('movie,show')), await kinds());
  const kept = await E.evaluate(() => window.__wpRoom._debug.shows()?.[1]?.next);
  L.ck('11 Shows: ... the show still at its episode', kept === pick3, { kept, pick3 });
  await E.click('#wp-showlist .wp-show:nth-child(1) button[aria-label^="Take it off"]');
  L.ck('11 Shows: the movie taken off', !!(await kindsAre('show')), await kinds());
  await E.click('#wp-settings-close');
  await E.click('#wp-homelink');
  const listed2 = await L.until(
    () =>
      E.evaluate(() => {
        const t = document.getElementById('wp-roomlist')?.innerText;
        return t && /Movie Saturdays/.test(t) && /WP Show/.test(t) ? t : null;
      }),
    15000
  );
  L.ck('11 the homepage shows it, with its show', !!listed2, listed2);
  await E.goto(srv.url + '/room/' + newRoom);
  await E.waitForSelector('#wp-showsbtn', { timeout: 10000 });
  await L.until(
    () => E.evaluate(() => document.getElementById('wp-roomname')?.textContent === 'Movie Saturdays'),
    10000
  );
  await thisRoom(E);
  await E.click('#wp-delroom');
  await E.click('#wp-ask [data-wp=askyes]');
  await E.waitForURL(u => new URL(u).pathname === '/', { timeout: 10000 });
  const gone = await L.until(
    () =>
      E.evaluate(() => {
        const box = document.getElementById('wp-roomlist');
        if (!box || box.querySelector('.wp-hero-wait')) return null; // (not drawn yet)
        return !/Movie Saturdays/.test(box.innerText) ? box.innerText : null;
      }),
    15000
  );
  L.ck(
    "11 Delete room: back on the homepage, and it's gone from the list",
    !!gone,
    gone || (await E.evaluate(() => document.getElementById('wp-roomlist')?.innerText))
  );

  // 12. who can join: Alice (E) creates an invite-only room; Bob (F) can't see or enter it; she ticks
  // him in Settings and he can; his own has no guest list or Delete; taken off, he's let go
  await E.goto(srv.url + '/');
  await E.click('#wp-newroom', { timeout: 10000 });
  await E.waitForSelector('#wp-editor .wp-ed-name', { timeout: 10000 });
  await E.fill('#wp-editor .wp-ed-name', 'Just us');
  await L.until(() => E.evaluate(() => document.querySelectorAll('#wp-editor .wp-ed-people input').length > 0), 10000);
  await E.click('#wp-editor .wp-ed-more > summary');
  await E.click('#wp-editor .wp-ed-access input[data-mode="list"]');
  await E.click('#wp-editor .wp-primary');
  await E.waitForURL(/\/room\/[a-z0-9]+$/, { timeout: 10000 });
  const privUrl = E.url();
  const privMeta = await L.until(
    () =>
      E.evaluate(() => {
        const n = document.getElementById('wp-roomname')?.textContent;
        return n === 'Just us' ? n : null;
      }),
    10000
  );
  L.ck('12 Alice created "Just us", invite-only', !!privMeta);
  const bobTok = await L.ask(readSignedIn, '/Users/AuthenticateByName', null, {
    method: 'POST',
    body: JSON.stringify({ Username: 'wp-bob', Pw: L.PW }),
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'MediaBrowser Client="wp-e2e", Device="bob", DeviceId="wp-e2e-approver-bob", Version="1.0"'
    }
  });
  const ctxF = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  const F = await ctxF.newPage();
  await L.signIn(F, bobTok.AccessToken, srv.url + '/', L.NO_SHARE);
  const bobList = await L.until(
    () =>
      F.evaluate(() => {
        const box = document.getElementById('wp-roomlist');
        return !box || box.querySelector('.wp-hero-wait') ? null : box.innerText;
      }),
    15000
  );
  L.ck("12 Bob's homepage doesn't list it", !!bobList && !/Just us/.test(bobList), bobList);
  await F.goto(privUrl);
  const turned = await L.until(
    () =>
      F.evaluate(() => {
        const t = document.getElementById('wp-info-body')?.innerText;
        return t && /invite-only/.test(t) ? t : null;
      }),
    15000
  );
  L.ck("12 its link tells Bob it's invite-only and whom to ask", !!turned && /Ask wp-alice/.test(turned), turned);
  await thisRoom(E);
  await L.until(
    () =>
      E.evaluate(() =>
        [...document.querySelectorAll<HTMLInputElement>('#wp-roomguests .wp-ed-people input')].some(
          c => c.value === 'wp-bob'
        )
      ),
    10000
  );
  await E.click('#wp-roomguests .wp-ed-people input[value="wp-bob"]');
  await E.click('#wp-guests-save');
  await L.until(() => E.evaluate(() => window.__wpRoomApp.roomMeta.allowed?.includes('wp-bob')), 8000);
  await F.goto(privUrl);
  const bobIn = await L.until(
    () =>
      F.evaluate(() => {
        const said = document.getElementById('wp-info-body');
        return (
          !!said &&
          document.getElementById('wp-roomname')?.textContent === 'Just us' &&
          !/invite-only/.test(said.innerText)
        );
      }),
    15000
  );
  L.ck(
    '12 ticked in Settings, and saved: Bob gets in',
    !!bobIn,
    await F.evaluate(() => ({
      n: document.getElementById('wp-roomname')?.textContent,
      m: document.getElementById('wp-info-body')?.innerText
    }))
  );
  await thisRoom(F);
  const bobEdit = {
    name: await F.inputValue('#wp-set-roomname'),
    owner: await F.$eval('#wp-roomowner', e => e.getClientRects().length > 0)
  };
  L.ck(
    "12 Bob's Settings have the name, but no guest list and no Delete (the creator's)",
    bobEdit.name === 'Just us' && !bobEdit.owner,
    bobEdit
  );
  await L.until(
    () =>
      E.evaluate(() =>
        [...document.querySelectorAll<HTMLInputElement>('#wp-roomguests .wp-ed-people input')].some(
          c => c.value === 'wp-bob' && c.checked
        )
      ),
    10000
  );
  await E.click('#wp-roomguests .wp-ed-people input[value="wp-bob"]');
  await E.click('#wp-guests-save');
  const kicked = await L.until(
    () =>
      F.evaluate(() => {
        const t = document.getElementById('wp-info-body')?.innerText;
        return t && /invite-only/.test(t) ? t : null;
      }),
    10000
  );
  L.ck('12 taken off again, Bob is let go on the spot', !!kicked, kicked);
  await E.click('#wp-delroom');
  await E.click('#wp-ask [data-wp=askyes]');
  await E.waitForURL(u => new URL(u).pathname === '/', { timeout: 10000 });
} catch (e) {
  L.crashed(e);
} finally {
  await browser.close();
  srv.stop();
}
L.finish('room', srv);
