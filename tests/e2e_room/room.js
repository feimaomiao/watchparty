// End-to-end: the party room (spec `git show 9272cfa:docs/superpowers/specs/2026-10-30-watchparty-party-room-design.md`).
// REAL watchparty (watchparty_server.py on :8798, its own origin, like svc:example) serving
// web/room.html, and the REAL throwaway Jellyfin 10.11 (throwaway_jellyfin.sh) on :18096 — another
// origin, so every Jellyfin call, stream, segment and subtitle crosses origins like production.
// Two headless Chromes (separate profiles): wp-alice (A) and wp-bob (B), each signing in with Quick
// Connect (the code approved through Jellyfin's API as that user, what jellyfin-web's Quick Connect
// page does). Then:
//   1. A opens a new room with ?item= (a direct-play mp4): both load it paused, together
//   2. A presses play: both start from the shared instant; after 20 s the two players agree
//   3. B pauses (keyboard): A shows "Bob paused at …"; B seeks +10 s: both move
//   4. a converted movie (mkv with AC3 + embedded subrip -> since 11-02 in pieces, hls.js over the
//      server's conversion: tests/e2e_room/movie_pieces.js; + VTT): plays in step, its text
//      subtitles show and follow the room's offset; 4b. ASS with an attached font, drawn by libass
//   5. B reloads: back in the room at the room's position, playing
//   6. an episode near its end: the room moves on to the next one by itself; 6b. ▶ from the very end
//      of an HLS episode; 6c. ▶ on a finished movie starts it over; 6d. a failed player doesn't hold
//      the start, and Retry brings it back; 6e. chat, who-did-what lines, a call and pure call's
//      pause, all inside the room (chat-overlay.js in room mode), and the movie ducking under a voice
//   6f. (before 7; UNRUN: written with the feature, it has never been run) Skip and up next, in a second
//      room, with Jellyfin's MediaSegments stubbed: Skip Intro, the countdown on both, Cancel, Play next;
//      then auto at 95/120 marks the episode Played for both
//   9. (before 7) the room's shows: + Show from search, both browsers download its next episodes while
//      paused (9b. one deleted by hand comes back with Download now, Streaming only too: warned, then off), ▶ plays them from each one's copy
//      in step, and the show follows the room along
//   10. (before 7) a third browser with no copies, "also while streaming" on: it downloads the next episode
//      alongside the room's stream, and its bar shows it
//   7. Jellyfin saw both devices; Stopped when B closes its tab
//   8. Watch together from the REAL jellyfin-web (overlay injected): a movie's page and a series' page
//   11. the homepage: the rooms listed, New room (a show, a chosen start), Edit room (rename, a new
//       start), Delete room
//   12. who can join: an invite-only room is hidden from and closed to others; the creator ticks someone
//       in (they can join; no guest list or Delete for them) and off again (let go on the spot)
// Manual, not in run-tests.sh (needs the throwaway server and ~3 min). Run on the laptop's docker:
//   WP_SPTEST_PLATFORM=linux/arm64 bash tests/e2e_syncplay/throwaway_jellyfin.sh
//   node tests/e2e_room/room.js;   afterwards: bash tests/e2e_syncplay/throwaway_jellyfin.sh down
// HEADED=1 shows the browsers.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const JF = 'http://127.0.0.1:18096',
  WP = 'http://127.0.0.1:8798';
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test'; // the throwaway's own test accounts
const AUTH = 'MediaBrowser Client="wp-e2e", Device="approver", DeviceId="wp-e2e-approver", Version="1.0"';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's', ...a);
const fails = [];
const ck = (n, c, info) => {
  log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails.push(n);
};
async function until(fn, ms, step) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try {
      v = await fn();
    } catch (e) {
      v = null;
    }
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step || 250);
  }
}

async function jf(pathq, token, opt) {
  const r = await fetch(
    JF + pathq,
    Object.assign(
      {
        headers: { Authorization: AUTH + (token ? ', Token="' + token + '"' : ''), 'Content-Type': 'application/json' }
      },
      opt || {}
    )
  );
  if (!r.ok) throw new Error(pathq + ' ' + r.status);
  return r.status === 204 ? null : r.json();
}
const login = u =>
  jf('/Users/AuthenticateByName', null, { method: 'POST', body: JSON.stringify({ Username: u, Pw: PW }) }).then(
    r => r.AccessToken
  );
async function itemId(token, term, type) {
  const r = await jf(
    '/Items?Recursive=true&IncludeItemTypes=' + type + '&searchTerm=' + encodeURIComponent(term),
    token
  );
  return r.Items[0] && r.Items[0].Id;
}

// the page's player, as the room page sees it
const state = p =>
  p.evaluate(() => {
    const v = document.querySelector('#wp-video video');
    return {
      t: v ? v.currentTime : null,
      paused: v ? v.paused : null,
      rs: v ? v.readyState : null,
      now: Date.now(),
      status: document.getElementById('wp-status').textContent,
      title: document.getElementById('wp-title').textContent,
      subs: document.getElementById('wp-textsubs').textContent,
      msg: document.getElementById('wp-msg').textContent,
      src: v ? (v.currentSrc || '').slice(0, 5) : ''
    };
  });
// the two players' positions at one instant (same machine, same clock)
async function gap(a, b) {
  const [x, y] = await Promise.all([state(a), state(b)]);
  const at = Math.max(x.now, y.now),
    pa = x.t + (x.paused ? 0 : (at - x.now) / 1000),
    pb = y.t + (y.paused ? 0 : (at - y.now) / 1000);
  return { gap: +(pa - pb).toFixed(3), a: +pa.toFixed(2), b: +pb.toFixed(2), paused: [x.paused, y.paused] };
}

// the bar's settings popover (sound, subtitles, timing, quality): open, for the controls inside
async function openAv(p) {
  if (await p.evaluate(() => document.getElementById('wp-avpop').hidden)) await p.click('#wp-avbtn');
}

async function signIn(page, token, url) {
  await page.goto(url);
  // downloads alongside a stream are on by default (2026-11-14): off unless a step turns them on
  await page.evaluate(() => {
    localStorage.setItem('wp_room_sets_at', '9e15');
    /* (a room's settings seed from these) */ if (localStorage.getItem('wp_lc_stream_share') === null)
      localStorage.setItem('wp_lc_stream_share', 'off');
  });
  const code = await until(
    () =>
      page.evaluate(() => {
        const c = document.getElementById('wp-code').textContent;
        return /^\d{6}$/.test(c) ? c : null;
      }),
    20000
  );
  if (!code) throw new Error('no Quick Connect code');
  await jf('/QuickConnect/Authorize?code=' + code, token, { method: 'POST' });
  await page.waitForFunction(() => document.getElementById('wp-signin').hidden, null, { timeout: 15000 });
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-room-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ jellyfinPublicUrl: JF }));
  const srv = spawn(PY, [path.join(ROOT, 'watchparty_server.py')], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, {
      WATCHPARTY_PORT: '8798',
      WATCHPARTY_CONFIG: path.join(dir, 'config.json'),
      WATCHPARTY_JELLYFIN_URL: JF,
      WATCHPARTY_NET_SAMPLER: 'off',
      WATCHPARTY_FFMPEG: 'none',
      WATCHPARTY_EMOTE_POLL_SEC: '999999'
    })
  });
  const srvLog = [];
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: !process.env.HEADED,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--mute-audio'
    ]
  });
  try {
    await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000);
    const ta = await login('wp-alice'),
      tb = await login('wp-bob');
    const movieA = await itemId(ta, 'WP Test A', 'Movie'),
      movieC = await itemId(ta, 'WP Test C', 'Movie');
    const eps = (
      await jf('/Items?Recursive=true&IncludeItemTypes=Episode&SortBy=IndexNumber&searchTerm=WP%20Show', ta)
    ).Items.map(e => e.Id);
    ck('fixtures', movieA && movieC && eps.length >= 2, { movieA, movieC, eps: eps.length });
    const ctxA = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
      ctxB = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const A = await ctxA.newPage(),
      B = await ctxB.newPage();
    for (const [n, p] of [
      ['A', A],
      ['B', B]
    ]) {
      p.on('pageerror', e => log('pageerror ' + n, String(e).slice(0, 200)));
      p.on('console', m => {
        if (m.type() === 'error' && !/Failed to load resource/.test(m.text()))
          log('console ' + n, m.text().slice(0, 200));
      });
    }

    // 1. A opens a new room for the movie; B follows the link
    await signIn(A, ta, WP + '/room?item=' + movieA);
    const room = await until(() => A.evaluate(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 5000);
    ck('1 a new room got an id in the URL', !!room, room);
    await signIn(B, tb, WP + '/room/' + room);
    const loaded = await until(async () => {
      const [x, y] = await Promise.all([state(A), state(B)]);
      return x.rs >= 3 && y.rs >= 3 && /Paused/.test(x.status) && /Paused/.test(y.status) ? [x, y] : null;
    }, 30000);
    ck(
      '1 both loaded it, paused, as direct play',
      loaded && loaded[0].paused && loaded[1].paused && loaded[0].src === 'http:',
      loaded
    );
    ck('1 the title shows', loaded && /WP Test A/.test(loaded[1].title));

    // 2. A presses play
    await A.click('#wp-pp');
    const both = await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1] ? g : null;
    }, 15000);
    ck('2 both playing after A pressed play', !!both, both);
    await sleep(20000);
    const g2 = await gap(A, B);
    ck('2 in step after 20 s (< 100 ms apart)', Math.abs(g2.gap) < 0.1 && g2.a > 15, g2);

    // 3. B pauses with the keyboard, then seeks +10 s
    await B.focus('body');
    await B.keyboard.press(' ');
    const p3 = await until(async () => {
      const x = await state(A);
      return x.paused && /^wp-bob paused at/.test(x.status) ? x : null;
    }, 5000);
    ck(
      '3 B paused for both; A reads "wp-bob paused at …" (no nickname set: the account name)',
      !!p3,
      p3 || (await state(A))
    );
    const before = (await state(A)).t;
    await B.keyboard.press('ArrowRight');
    const s3 = await until(async () => {
      const g = await gap(A, B);
      return Math.abs(g.a - (before + 10)) < 0.6 && Math.abs(g.gap) < 0.3 ? g : null;
    }, 8000);
    ck('3 B moved it 10 s on for both', !!s3, s3 || (await gap(A, B)));
    const st3 = await state(A);
    ck('3 A reads "wp-bob moved to …"', /^wp-bob moved to/.test(st3.status), st3.status);

    // 4. a transcoded item with text subtitles, picked from the search
    await A.fill('#wp-search', 'WP Test C');
    await A.waitForSelector('#wp-results button', { timeout: 8000 });
    await A.click('#wp-results button');
    const l4 = await until(async () => {
      const [x, y] = await Promise.all([state(A), state(B)]);
      return /WP Test C/.test(x.title) && /WP Test C/.test(y.title) && x.rs >= 3 && y.rs >= 3 && /Paused/.test(y.status)
        ? [x, y]
        : null;
    }, 40000);
    ck(
      '4 the new item loaded for both (HLS)',
      l4 && l4[0].src === 'blob:' && l4[1].src === 'blob:',
      l4
        ? l4.map(x => x.src)
        : await Promise.all(
            [A, B].map(async p =>
              Object.assign(await state(p), { p: await p.evaluate(() => window.__wpRoom._debug.player()) })
            )
          )
    );
    const subIdx = await A.evaluate(() => {
      const o = [...document.querySelectorAll('#wp-sub option')].find(x => x.value !== '-1');
      return o && o.value;
    });
    for (const p of [A, B]) {
      await openAv(p);
      await p.selectOption('#wp-sub', subIdx);
    }
    await A.click('#wp-pp');
    await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1];
    }, 20000);
    await sleep(12000);
    const g4 = await gap(A, B);
    ck('4 HLS in step after 12 s (< 150 ms apart)', Math.abs(g4.gap) < 0.15 && g4.a > 8, g4);
    const sub4 = await until(
      async () => {
        const x = await state(B);
        return /^line \d+ at \d:\d\d$/.test(x.subs) ? x : null;
      },
      12000,
      200
    );
    ck('4 B shows the text subtitle', !!sub4, sub4 && { t: sub4.t, subs: sub4.subs });
    if (sub4) {
      // the cue says when it starts: "line N at m:ss" from N*10-9 s .. N*10-2 s
      const m = /at (\d):(\d\d)/.exec(sub4.subs),
        cueAt = +m[1] * 60 + +m[2] + 1;
      ck('4 ... at the right time', sub4.t >= cueAt - 0.3 && sub4.t <= cueAt + 7.3, { t: sub4.t, cueAt });
    }
    // +3 s offset for everyone (B's buttons): A's subtitle moves early by 3 s
    await openAv(B);
    for (let i = 0; i < 6; i++) await B.click('#wp-off button[data-d="0.5"]');
    const off = await until(() => A.evaluate(() => document.getElementById('wp-offv').textContent === '+3.0 s'), 5000);
    ck('4 the offset reached A', !!off);
    // the first moment a NEW line shows on A: with +3 s it comes 3 s before its own time
    const was = (await state(A)).subs;
    const shifted = await until(
      async () => {
        const x = await state(A);
        const m = /at (\d):(\d\d)/.exec(x.subs);
        if (!m || x.subs === was) return null;
        const cueAt = +m[1] * 60 + +m[2] + 1;
        return { t: +x.t.toFixed(2), cueAt, early: +(cueAt - x.t).toFixed(2), subs: x.subs };
      },
      15000,
      100
    );
    ck(
      '4 ... and A shows a new line 3 s early (video + offset)',
      shifted && Math.abs(shifted.early - 3) <= 0.5,
      shifted
    );

    // 4b. ASS with an attached font (libass), A only: subtitle picks are each viewer's own
    await openAv(B);
    for (let i = 0; i < 6; i++) await B.click('#wp-off button[data-d="-0.5"]'); // back to 0 for D's check
    await A.fill('#wp-search', 'WP Test D');
    await A.waitForSelector('#wp-results button', { timeout: 8000 });
    await A.click('#wp-results button');
    await until(async () => {
      const x = await state(A);
      return /WP Test D/.test(x.title) && x.rs >= 3;
    }, 30000);
    const assIdx = await A.evaluate(() => {
      const o = [...document.querySelectorAll('#wp-sub option')].find(
        x => /ass|eng/i.test(x.textContent) && x.value !== '-1'
      );
      return o && o.value;
    });
    await openAv(A);
    await A.selectOption('#wp-sub', assIdx);
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = String(Math.round((1000 * 20.5) / 60));
      s.dispatchEvent(new Event('change'));
    });
    // opaque pixels on libass's canvas = something drawn; A's room is paused at 20.5 s
    const inked = () =>
      A.evaluate(() => {
        const c = document.querySelector('canvas.libassjs-canvas');
        if (!c || !c.width) return -1;
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 128) n++;
        return n;
      });
    const ink = await until(
      async () => {
        const n = await inked();
        return n > 200 ? n : null;
      },
      15000,
      300
    );
    ck('4b the room draws ASS subtitles (libass canvas has ink)', !!ink, {
      ink: ink || (await inked()),
      player: await A.evaluate(() => window.__wpRoom._debug.player())
    });
    // the bar's CC button: off, then back on to the same track; m mutes the movie and gives it back
    const cc = () =>
      A.evaluate(() => {
        const b = document.getElementById('wp-cc');
        return {
          shown: !b.hidden,
          on: b.getAttribute('aria-pressed'),
          sub: window.__wpRoom._debug.player().sub,
          list: document.getElementById('wp-sub').value
        };
      });
    ck('4b CC shows lit with a subtitle on', (await cc()).shown && (await cc()).on === 'true', await cc());
    await A.click('#wp-cc');
    const ccOff = await until(async () => {
      const x = await cc();
      return x.on === 'false' && x.sub === -1 && x.list === '-1' && (await inked()) <= 0 ? x : null;
    }, 5000);
    ck('4b CC turns the subtitles off (the list follows)', !!ccOff, ccOff || (await cc()));
    await A.click('#wp-cc');
    const ccOn = await until(
      async () => {
        const x = await cc();
        return x.on === 'true' && String(x.sub) === assIdx && x.list === assIdx && (await inked()) > 200 ? x : null;
      },
      15000,
      300
    );
    ck('4b ... and back on to the same track', !!ccOn, ccOn || (await cc()));
    const vol = () =>
      A.evaluate(() => ({
        slider: document.getElementById('wp-vol').value,
        mute: document.getElementById('wp-mute').getAttribute('aria-pressed'),
        v: document.querySelector('#wp-video video').volume
      }));
    await A.keyboard.press('m');
    const muted = await until(async () => {
      const x = await vol();
      return x.slider === '0' && x.mute === 'true' && x.v === 0 ? x : null;
    }, 3000);
    ck('4b m mutes the movie', !!muted, muted || (await vol()));
    await A.click('#wp-mute');
    const unmuted = await until(async () => {
      const x = await vol();
      return x.slider === '60' && x.mute === 'false' && Math.abs(x.v - 0.6) < 0.01 ? x : null;
    }, 3000);
    ck('4b ... and the speaker button gives it back', !!unmuted, unmuted || (await vol()));
    await openAv(A);
    await A.selectOption('#wp-sub', '-1');
    ck('4b ... and stops when turned off', !!(await until(async () => (await inked()) <= 0, 5000)));
    await A.click('#wp-pp');
    await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1];
    }, 20000);

    // 5. B reloads
    await B.reload();
    const back = await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1] && Math.abs(g.gap) < 0.3 ? g : null;
    }, 30000);
    ck('5 B is back in the room, playing in step', !!back, back || (await gap(A, B)));

    // 6. an episode near its end moves on by itself
    await A.fill('#wp-search', 'WP Show');
    await A.waitForSelector('#wp-results button', { timeout: 8000 });
    const first = await A.evaluate(() => {
      const b = [...document.querySelectorAll('#wp-results button')].find(x => /E1 /.test(x.textContent));
      if (b) b.click();
      return !!b;
    });
    ck('6 picked episode 1', first);
    await until(async () => {
      const [x, y] = await Promise.all([state(A), state(B)]);
      return /E1 /.test(x.title) && /E1 /.test(y.title) && x.rs >= 3 && y.rs >= 3;
    }, 40000);
    await A.click('#wp-pp');
    ck(
      '6 playing',
      !!(await until(async () => {
        const g = await gap(A, B);
        return !g.paused[0] && !g.paused[1];
      }, 20000))
    );
    // seek to 6 s before the end (episodes are 120 s)
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = String(Math.round((1000 * 114) / 120));
      s.dispatchEvent(new Event('change'));
    });
    const next = await until(
      async () => {
        const [x, y] = await Promise.all([state(A), state(B)]);
        return /E2 /.test(x.title) && /E2 /.test(y.title) ? [x.title, y.title] : null;
      },
      40000,
      500
    );
    ck(
      '6 the room moved on to episode 2 for both',
      !!next,
      next ||
        (await Promise.all(
          [A, B].map(p =>
            p.evaluate(() => {
              const d = window.__wpRoom._debug,
                tl = d.tl();
              return {
                phase: tl && tl.phase,
                why: tl && tl.why,
                queue: tl && tl.queue.length,
                p: d.player(),
                sent: d.sent()
              };
            })
          )
        ))
    );
    const p6 = await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1] ? g : null;
    }, 30000);
    ck('6 ... and it plays', !!p6, p6);

    // 6b. the slider dragged to the very end of an HLS episode while paused, then ▶: no hang at the
    // start gate (the seek stops a second short of the end; the tail needs less buffered), and it ends
    await A.click('#wp-pp');
    await until(async () => {
      const g = await gap(A, B);
      return g.paused[0] && g.paused[1];
    }, 8000);
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = '1000';
      s.dispatchEvent(new Event('change'));
    });
    await sleep(1500);
    await A.click('#wp-pp');
    const e3 = await until(
      async () => {
        const [x, y] = await Promise.all([state(A), state(B)]);
        return /E3 /.test(x.title) && /E3 /.test(y.title) ? [x.title, y.title] : null;
      },
      30000,
      500
    );
    ck(
      '6b ▶ from the very end of an HLS episode plays it out and moves on',
      !!e3,
      e3 || (await A.evaluate(() => window.__wpRoom._debug.tl()))
    );

    // 6c. ▶ on a finished movie starts it over for both
    await A.fill('#wp-search', 'WP Test D');
    await A.waitForSelector('#wp-results button', { timeout: 8000 });
    await A.click('#wp-results button');
    await until(async () => {
      const [x, y] = await Promise.all([state(A), state(B)]);
      return /WP Test D/.test(x.title) && /WP Test D/.test(y.title) && x.rs >= 3 && y.rs >= 3;
    }, 30000);
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = '1000';
      s.dispatchEvent(new Event('change'));
    });
    await sleep(1000);
    await A.click('#wp-pp');
    const fin = await until(
      async () => {
        const x = await state(B);
        return x.status === 'Finished.' ? x : null;
      },
      20000,
      300
    );
    ck('6c the movie finished for both ("Finished.")', !!fin, fin || (await state(B)));
    await B.click('#wp-pp');
    const again = await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1] && g.a < 10 ? g : null;
    }, 20000);
    ck('6c ▶ after "Finished." starts it over for both', !!again, again || (await gap(A, B)));

    // 6d. B's player gives up: A can still start; Retry brings B back in step
    await B.evaluate(() => window.__wpRoom._debug.fail('Test failure.'));
    if (!(await state(A)).paused) {
      await A.click('#wp-pp');
      await until(async () => (await state(A)).paused, 8000);
    }
    await A.click('#wp-pp');
    const solo = await until(async () => {
      const x = await state(A);
      return !x.paused ? x : null;
    }, 10000);
    ck(
      "6d with B failed, A still starts (B doesn't hold the gate)",
      !!solo,
      solo || (await A.evaluate(() => window.__wpRoom._debug.tl()))
    );
    await B.click('#wp-msg button');
    const rejoined = await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1] && Math.abs(g.gap) < 0.3 ? g : null;
    }, 30000);
    ck('6d Retry: B plays in step again', !!rejoined, rejoined || (await gap(A, B)));

    // 6e. the chat in the room (chat-overlay.js in room mode): messages, who-did-what notices (pop-ups),
    // a call, and pure call's pause going through the room's timeline
    const chatText = p =>
      p.evaluate(() => {
        const b = document.querySelector('.wp-panel [data-wp="msgs"]');
        return b ? b.innerText : '';
      });
    ck(
      '6e the overlay is in the room (chat panel built, room mode)',
      await until(() => A.evaluate(() => !!document.querySelector('.wp-panel') && !!window.__wpNotice), 10000)
    );
    await A.evaluate(() => {
      const ta = document.querySelector('.wp-panel [data-wp="input"]');
      ta.value = 'hello from the room';
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const got = await until(async () => /hello from the room/.test(await chatText(B)), 8000);
    ck('6e a chat message reaches B', !!got, (await chatText(B)).slice(-200));
    // one socket per tab (review S6): the overlay rides the room page's socket, so two tabs are two clients
    const joins = srvLog
      .join('')
      .split('\n')
      .filter(l => l.indexOf('join group=room:' + room + ' ') >= 0);
    ck(
      '6e one socket per tab: the room never held more clients than tabs',
      joins.length >= 2 && !joins.some(l => / clients=([3-9]|\d\d)/.test(l)),
      joins.slice(-4)
    );
    if (!(await state(A)).paused) await A.click('#wp-pp');
    const noticeText = p =>
      p.evaluate(() => ((window.__WATCHPARTY_TEST__ || {}).notices || []).map(n => n.text).join('\n'));
    const line = await until(async () => /wp-alice paused at \d/.test(await noticeText(B)), 8000);
    ck('6e B gets the notice "wp-alice paused at …"', !!line, (await noticeText(B)).slice(-300));
    ck(
      '6e A\'s own notice says "You paused at …"',
      /You paused at \d/.test(await noticeText(A)),
      (await noticeText(A)).slice(-300)
    );
    await A.click('#wp-pp');
    await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1];
    }, 15000);
    await Promise.all([A, B].map(p => p.evaluate(() => window.__wpCall.join({ cam: false }))));
    const call = await until(
      async () => {
        const s = await Promise.all(
          [A, B].map(p =>
            p.evaluate(() => {
              const x = window.__wpCall.snapshot();
              return Object.values(x.peers).map(y => y.state);
            })
          )
        );
        return s[0].includes('connected') && s[1].includes('connected') ? s : null;
      },
      25000,
      500
    );
    ck('6e A and B are in a call in the room (peers connected)', !!call, call);
    await A.evaluate(() => window.__WATCHPARTY_TEST__.setPureCall(true));
    const purePause = await until(async () => {
      const g = await gap(A, B);
      const x = await state(B);
      return g.paused[0] && g.paused[1] && /wp-alice paused/.test(x.status) ? x.status : null;
    }, 8000);
    ck('6e pure call paused the movie for both, through the room', !!purePause, purePause || (await state(B)));
    await A.evaluate(() => window.__WATCHPARTY_TEST__.setPureCall(false));
    // the movie ducks under the partner's voice (A's fake mic beeps inside the hold, so the depth stays
    // up): only the <video>'s own volume moves, a new <video> picks it up, and leaving gives it back
    const duckB = () =>
      B.evaluate(() => {
        const v = document.querySelector('#wp-video video');
        return {
          item: window.__wpRoom._debug.tl().item,
          vol: v ? v.volume : null,
          slider: document.getElementById('wp-vol').value,
          pref: localStorage.getItem('wp_room_vol')
        };
      });
    const VOL0 = 0.6; // the movie's default volume (room-player.js VOL_DEFAULT)
    const dip = await until(
      async () => {
        const x = await duckB();
        return x.vol !== null && x.vol < VOL0 * 0.4 ? x : null;
      },
      8000,
      200
    );
    ck("6e A's voice lowers B's movie: .volume dips", !!dip, dip || (await duckB()));
    ck("6e the slider and wp_room_vol don't see it", !!dip && dip.slider === '60' && dip.pref === null, dip);
    await A.fill('#wp-search', 'WP Test A'); // (direct play: no roll to hold step 9's download slot)
    await A.waitForSelector('#wp-results button', { timeout: 8000 });
    await A.click('#wp-results button');
    const dip2 = await until(
      async () => {
        const x = await duckB();
        return dip && x.item !== dip.item && x.vol !== null && x.vol < VOL0 * 0.4 ? x : null;
      },
      30000,
      200
    );
    ck('6e the duck survives an item change (the new <video> starts lowered)', !!dip2, dip2 || (await duckB()));
    await Promise.all([A, B].map(p => p.evaluate(() => window.__wpCall.leave('test'))));
    const undip = await until(
      async () => {
        const x = await duckB();
        return x.vol !== null && Math.abs(x.vol - VOL0) < 0.01 ? x : null;
      },
      5000,
      200
    );
    ck('6e after leaving the call .volume is back (to the 60% default)', !!undip, undip || (await duckB()));
    await A.screenshot({ path: path.join(os.tmpdir(), 'wp-room-chat.png') });
    log('screenshot', path.join(os.tmpdir(), 'wp-room-chat.png'));

    // 6f. UNRUN (see the header). Skip and up next on the 120 s WP Show episodes, in a second room on pages
    // of their own: a page keeps an item's segments for its life, and A and B already asked Jellyfin (none).
    // The throwaway's MinResumeDurationSeconds goes to 0 for it: Jellyfin marks anything under it (300 s)
    // Played at any stop past 5%, so with the default these episodes come out Played with or without
    // report()'s fix. Played is cleared afterwards, or repeat runs fail steps 9 and 10.
    if (!(await state(A)).paused) {
      await A.click('#wp-pp');
      await until(async () => (await state(A)).paused, 8000);
    }
    const SEGS = JSON.stringify({
      Items: [
        ['Intro', 5, 40],
        ['Outro', 80, 100],
        ['Preview', 101, 120]
      ].map(([Type, a, b]) => ({ Type, StartTicks: a * 1e7, EndTicks: b * 1e7 })),
      TotalRecordCount: 3,
      StartIndex: 0
    });
    const sysConfig = await jf('/System/Configuration', ta);
    const A2 = await ctxA.newPage(),
      B2 = await ctxB.newPage(),
      stops = [];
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
        if (/\/Sessions\/Playing\/Stopped/.test(q.url())) {
          try {
            stops.push(JSON.parse(q.postData()));
          } catch (e) {}
        }
      });
    }
    const box = p =>
      p.evaluate(() => {
        const g = i => document.getElementById(i),
          tl = window.__wpRoom._debug.tl(),
          v = document.querySelector('#wp-video video');
        return {
          item: tl && tl.item,
          phase: tl && tl.phase,
          why: tl && tl.why,
          nextAt: tl && tl.nextAt,
          stay: tl && tl.stay,
          t: v ? v.currentTime : null,
          skip: g('wp-skip').hidden ? null : g('wp-skip').textContent,
          up: g('wp-upnext').hidden ? null : g('wp-upnext').innerText
        };
      });
    const bothPages = (f, ms, step) =>
      until(
        async () => {
          const [x, y] = await Promise.all([box(A2), box(B2)]);
          return f(x) && f(y) ? [x, y] : null;
        },
        ms,
        step
      );
    const seekPage = (p, s) =>
      p.evaluate(x => {
        const e = document.getElementById('wp-seek');
        e.value = String(Math.round((1000 * x) / 120));
        e.dispatchEvent(new Event('change'));
      }, s);
    const clearPlayed = async () => {
      for (const tok of [ta, tb]) for (const e of eps) await jf('/UserPlayedItems/' + e, tok, { method: 'DELETE' });
    };
    try {
      await clearPlayed();
      await A2.goto(WP + '/room?item=' + eps[0]);
      const room6f = await until(
        () => A2.evaluate(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]),
        5000
      );
      await B2.goto(WP + '/room/' + room6f);
      ck(
        '6f both on episode 1, paused',
        !!(await bothPages(x => x.item === eps[0] && x.phase === 'paused' && x.t !== null, 40000))
      );
      await A2.click('#wp-pp');
      ck(
        '6f playing',
        !!(await until(async () => {
          const g = await gap(A2, B2);
          return !g.paused[0] && !g.paused[1];
        }, 20000))
      );
      await seekPage(A2, 6);
      const intro = await bothPages(x => x.skip === 'Skip Intro', 15000);
      ck('6f Skip Intro shows on both with no mouse movement', !!intro, intro || [await box(A2), await box(B2)]);
      await B2.click('#wp-skip');
      const at40 = await until(async () => {
        const g = await gap(A2, B2);
        return !g.paused[0] && !g.paused[1] && Math.abs(g.gap) < 0.3 && g.a >= 40 && g.a < 46 ? g : null;
      }, 20000);
      ck("6f B's Skip puts both at 40 s, in step", !!at40, at40 || (await gap(A2, B2)));
      await seekPage(A2, 79);
      const count = await bothPages(x => x.nextAt !== null && x.up, 15000);
      ck(
        '6f both show the same nextAt',
        count && count[0].nextAt === 95 && count[1].nextAt === 95,
        count || [await box(A2), await box(B2)]
      );
      await B2.click('#wp-upnext-cancel');
      const cancel = await bothPages(x => x.nextAt === null && x.stay, 5000);
      ck("6f B's Cancel clears it on A", !!cancel, cancel || (await box(A2)));
      await seekPage(A2, 117);
      const stop = await bothPages(x => x.why === 'ended' && x.up, 30000);
      ck(
        '6f the room stops at the end, Play next offered',
        stop && stop[0].item === eps[0] && /Play next/.test(stop[1].up),
        stop || [await box(A2), await box(B2)]
      );
      await B2.click('#wp-upnext-go');
      ck(
        '6f Play next moves both',
        !!(await bothPages(x => x.item === eps[1] && x.why === 'next' && x.phase === 'playing', 30000))
      );

      await jf('/System/Configuration', ta, {
        method: 'POST',
        body: JSON.stringify(Object.assign({}, sysConfig, { MinResumeDurationSeconds: 0 }))
      });
      stops.length = 0;
      await seekPage(A2, 79);
      ck('6f armed again on episode 2', !!(await bothPages(x => x.nextAt === 95, 15000)));
      let last = 0;
      const auto = await until(
        async () => {
          const x = await box(A2);
          if (x.item === eps[1] && x.t !== null) last = x.t;
          return x.item === eps[2] ? x : null;
        },
        30000,
        100
      );
      ck('6f auto moved the room at 95/120', !!auto && last > 93.5 && last < 97, { last, item: auto && auto.item });
      ck('6f ... both', !!(await bothPages(x => x.item === eps[2], 10000)));
      const ep2 = await jf('/Items/' + eps[1] + '?userId=' + (await jf('/Users/Me', ta)).Id, ta);
      const atRuntime = await until(() => stops.filter(s => s.ItemId === eps[1]).length >= 2, 8000);
      ck(
        '6f Stopped at the full runtime from both',
        atRuntime && stops.filter(s => s.ItemId === eps[1]).every(s => s.PositionTicks === ep2.RunTimeTicks),
        stops
      );
      for (const [n, tok] of [
        ['A', ta],
        ['B', tb]
      ]) {
        const me = (await jf('/Users/Me', tok)).Id;
        const played = await until(
          async () => (await jf('/Items/' + eps[1] + '?userId=' + me, tok)).UserData.Played,
          8000
        );
        ck('6f UserData.Played true for ' + n, !!played);
      }
    } finally {
      await A2.close();
      await B2.close();
      await sleep(1500); // (their tabs' Stopped lands first)
      await jf('/System/Configuration', ta, { method: 'POST', body: JSON.stringify(sysConfig) });
      await clearPlayed();
    }

    // 9. the room's shows: added from search, both browsers download the next episodes while the room
    // is paused, ▶ plays from each one's copy, in step, and the show follows the room along
    for (const p of [A, B])
      await p.evaluate(() => {
        localStorage.setItem('wp_lc_room_quiet_ms', '1000');
        window.__wpHost.setPref('wp_lc_ahead', '2');
      });
    if (!(await state(A)).paused) {
      await A.click('#wp-pp');
      await until(async () => (await state(A)).paused, 8000);
    }
    await A.fill('#wp-search', 'WP Show');
    await A.waitForSelector('#wp-results .wp-add', { timeout: 8000 });
    const addBtn = await A.evaluate(() => {
      const r = [...document.querySelectorAll('#wp-results .wp-res')].find(x => /\(show\)/.test(x.textContent));
      const b = r && r.querySelector('.wp-add');
      if (b) b.click();
      return !!b;
    });
    ck('9 + Show on the series in the search', addBtn);
    const listed = await until(
      () =>
        B.evaluate(() => {
          const sh = window.__wpRoom._debug.shows();
          return sh.length === 1 && sh[0].next ? sh[0] : null;
        }),
      8000
    );
    ck("9 B's room has the show, with a start episode (A's Next Up)", !!listed, listed);
    await B.click('#wp-showsbtn');
    const panel = await until(
      () =>
        B.evaluate(() => {
          const t = document.getElementById('wp-showlist').innerText;
          return /WP Show/.test(t) && /Next: S1E\d/.test(t) ? t : null;
        }),
      8000
    );
    ck("9 B's Shows panel lists it with its next episode", !!panel, panel);
    // A click elsewhere closes the panel; what opens it from OUTSIDE it (the bar's download chip, a
    // show added from the search that the list already has) must leave it open, not open-then-shut.
    const outside9 = await B.evaluate(() => {
      const shows = document.getElementById('wp-shows'),
        out = {};
      document.body.click();
      out.closed = shows.hidden;
      document.getElementById('wp-dl').click();
      out.chip = !shows.hidden;
      document.body.click();
      out.closedAgain = shows.hidden;
      return out;
    });
    ck('9 a click elsewhere closes the Shows panel', outside9.closed && outside9.closedAgain, outside9);
    ck("9 the bar's download chip opens the Shows panel (and it stays open)", outside9.chip, outside9);
    await B.fill('#wp-search', 'WP Show');
    await B.waitForSelector('#wp-results .wp-add', { timeout: 8000 });
    const addAgain9 = await B.evaluate(() => {
      const r = [...document.querySelectorAll('#wp-results .wp-res')].find(x => /\(show\)/.test(x.textContent));
      const b = r && r.querySelector('.wp-add');
      if (b) b.click();
      return !!b && !document.getElementById('wp-shows').hidden;
    });
    ck('9 + Show on a show the list already has: the Shows panel opens on it', addAgain9);
    const dl9 = await until(
      async () => {
        const s2 = await Promise.all(
          [A, B].map(p =>
            p.evaluate(() => {
              const lc = window.__wpLocalCopy,
                sh = window.__wpRoom._debug.shows();
              if (!lc || !sh[0]) return null;
              return lc.status(sh[0].next).state;
            })
          )
        );
        return s2[0] === 'done' && s2[1] === 'done' ? s2 : null;
      },
      240000,
      2000
    );
    ck(
      "9 both browsers downloaded the show's next episode while the room was paused",
      !!dl9,
      dl9 ||
        (await Promise.all(
          [A, B].map(p =>
            p.evaluate(() => document.getElementById('wp-showlist') && document.getElementById('wp-showlist').innerText)
          )
        ))
    );
    const nextId = listed && listed.next;
    // a copy deleted here by hand isn't fetched ahead again, but Download now fetches it (10-31: the
    // room's episodes, deleted while not wanting copies, stayed blocked and the button said "all downloaded")
    const del9 = await B.evaluate(
      id => window.__wpLocalCopyApp.remove(id).then(() => window.__wpLocalCopy.nowState()),
      nextId
    );
    ck('9b B deletes its copy: Download now can fetch it again', del9 && del9.can === true, del9);
    await B.click('#wp-dlnow');
    const back9 = await until(
      () => B.evaluate(id => window.__wpLocalCopy.status(id).state === 'done', nextId),
      120000,
      1000
    );
    ck(
      '9b Download now brought the deleted episode back',
      !!back9,
      back9 || (await B.evaluate(id => window.__wpLocalCopy.status(id), nextId))
    );
    // with Streaming only on, Download now still downloads: a first click warns it turns Streaming only
    // off (nothing changes), the second does that and downloads
    const so9 = await B.evaluate(id => {
      window.__wpLocalCopyApp.setStreamOnly(true);
      return window.__wpLocalCopyApp.remove(id).then(() => window.__wpLocalCopy.nowState());
    }, nextId);
    ck('9b Streaming only on: Download now is still offered', so9 && so9.can === true && so9.why === 'streamonly', so9);
    await B.click('#wp-dlnow');
    const warn9 = await B.evaluate(() => ({
      text: document.getElementById('wp-dlnow').textContent,
      so: window.__wpLocalCopy.streamOnly(),
      job: window.__wpLocalCopy.job()
    }));
    ck(
      '9b first click: the button warns, Streaming only still on, nothing downloading',
      /Turn off Streaming only/.test(warn9.text) && warn9.so && !warn9.job,
      warn9
    );
    await B.click('#wp-dlnow');
    const back9b = await until(
      () =>
        B.evaluate(
          id => !window.__wpLocalCopy.streamOnly() && window.__wpLocalCopy.status(id).state === 'done',
          nextId
        ),
      120000,
      1000
    );
    ck(
      '9b second click: Streaming only off and the episode downloaded',
      !!back9b,
      back9b ||
        (await B.evaluate(
          id => ({ so: window.__wpLocalCopy.streamOnly(), st: window.__wpLocalCopy.status(id) }),
          nextId
        ))
    );
    await B.evaluate(() => {
      const b = document.querySelector('#wp-showlist .wp-show-h .wp-play');
      if (b) b.click();
    });
    const fromCopy = await until(async () => {
      const x = await Promise.all(
        [A, B].map(p =>
          p.evaluate(() => {
            const d = window.__wpRoom._debug.player();
            const v = document.querySelector('#wp-video video');
            return d && v
              ? {
                  item: d.item,
                  src: (v.currentSrc || '').slice(0, 5),
                  rs: v.readyState,
                  tag: !!document.getElementById('wp-copytag')
                }
              : null;
          })
        )
      );
      return x[0] &&
        x[1] &&
        x[0].item === nextId &&
        x[1].item === nextId &&
        x[0].src === 'blob:' &&
        x[1].src === 'blob:' &&
        x[0].rs >= 3 &&
        x[1].rs >= 3
        ? x
        : null;
    }, 30000);
    ck(
      '9 ▶ on the show: both play its next episode from their own copy ("your copy")',
      !!fromCopy && fromCopy[0].tag,
      fromCopy
    );
    await A.click('#wp-pp');
    await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1];
    }, 15000);
    await sleep(8000);
    const g9 = await gap(A, B);
    ck('9 the copies play in step (< 100 ms)', Math.abs(g9.gap) < 0.1, g9);
    // to the end: the room moves on, and the show's start follows
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = '1000';
      s.dispatchEvent(new Event('change'));
    });
    const moved = await until(
      () =>
        A.evaluate(n => {
          const tl = window.__wpRoom._debug.tl(),
            sh = window.__wpRoom._debug.shows();
          return tl.item && tl.item !== n && sh[0].next === tl.item ? { item: tl.item, next: sh[0].next } : null;
        }, nextId),
      30000,
      500
    );
    ck(
      '9 the room moved to the next episode and the show is up to it',
      !!moved,
      moved || (await A.evaluate(() => window.__wpRoom._debug.tl()))
    );

    // 9c. (2026-11-11) the room leaves an episode at 95% for a movie: the show moves on past it (it had
    // stayed on Show B S2E19, left at 96% for another show), then ▶ on the show plays where it is now
    if (!(await state(A)).paused) {
      await A.click('#wp-pp');
      await until(async () => (await state(A)).paused, 8000);
    }
    await A.evaluate(() => {
      const s = document.getElementById('wp-seek');
      s.value = '950';
      s.dispatchEvent(new Event('change'));
    });
    await until(
      async () => {
        const tl = await A.evaluate(() => window.__wpRoom._debug.tl());
        const p = await A.evaluate(() => window.__wpRoom._debug.player());
        return p && p.end > 0 && tl.pos >= p.end * 0.9;
      },
      8000,
      250
    );
    await A.fill('#wp-search', 'WP Test D');
    const picked9 = await until(
      () =>
        A.evaluate(() => {
          const r = [...document.querySelectorAll('#wp-results .wp-res')].find(x => /WP Test D/.test(x.textContent));
          const b = r && r.querySelector('button[title="Play it for the room"]');
          if (b) b.click();
          return !!b;
        }),
      8000,
      250
    );
    ck('9c the movie picked from the search', !!picked9);
    const left9 = await until(
      () =>
        B.evaluate(n => {
          const sh = window.__wpRoom._debug.shows(),
            tl = window.__wpRoom._debug.tl();
          return tl.item !== n && sh[0] && sh[0].next && sh[0].next !== n ? { next: sh[0].next, on: tl.item } : null;
        }, moved && moved.item),
      15000,
      500
    );
    ck(
      '9c left at 95% for a movie: the show moved on past that episode',
      !!left9 && left9.next !== left9.on,
      left9 || (await B.evaluate(() => window.__wpRoom._debug.shows()))
    );
    await B.click('#wp-showsbtn').catch(() => {});
    await B.evaluate(() => {
      const b = document.querySelector('#wp-showlist .wp-show-h .wp-play');
      if (b) b.click();
    });
    const back9c = await until(
      () =>
        A.evaluate(n => {
          const tl = window.__wpRoom._debug.tl(),
            d = window.__wpRoom._debug.player();
          return tl.item === n && d && d.item === n && d.rs >= 3;
        }, left9 && left9.next),
      30000,
      500
    );
    ck('9c ▶ on the show plays the episode after the one left', !!back9c);
    await A.click('#wp-pp');
    await until(async () => {
      const g = await gap(A, B);
      return !g.paused[0] && !g.paused[1];
    }, 15000);
    // the night's other blind spots, in this run's telemetry: each page, what each browser holds, the
    // copy deleted by hand in 9b
    const tel9 = fs.readFileSync(path.join(dir, 'telemetry.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
    const pages9 = tel9.filter(r => r.type === 'page' && r.kind === 'room');
    ck(
      "9c each room page reported itself, with its device and the server's User-Agent",
      new Set(pages9.map(r => r.user)).size >= 2 &&
        pages9.every(r => r.deviceId && /Chrome/.test(r.ua || '') && r.build),
      pages9
    );
    ck(
      '9c what each browser holds reached the server',
      tel9.some(r => r.type === 'copies' && r.page === 'room'),
      tel9.filter(r => r.type === 'copies')
    );
    ck(
      '9c the copy B deleted by hand is in it',
      tel9.some(r => r.type === 'copyevent' && r.action === 'deleted' && r.reason === 'hand' && r.itemId === nextId),
      tel9.filter(r => r.type === 'copyevent')
    );
    const plays9 = tel9.filter(r => r.type === 'play' && r.action === 'ok');
    ck(
      '9c play rows say the sound heard',
      plays9.some(r => r.sound != null),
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
    }, WP);
    const D = await ctxD.newPage();
    D.on('pageerror', e => log('pageerror D', String(e).slice(0, 200)));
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
    await signIn(D, ta, WP + roomNow);
    const want = showsNow[0] && showsNow[0].next; // the room is on the show's next episode: D downloads the one after
    const seen = new Set();
    // job.share is only ever set for a download alongside a stream (local-copy.js shareTick), so it alone
    // is the check. It used to also need D's video NOT paused: on 10-31 every sample with a share job
    // had D paused by a room-wide wait (any phase but playing pauses the player), and the step failed
    // although the copy was saved. Paused is kept in the detail instead.
    const shared = await until(
      async () => {
        const x = await D.evaluate(() => {
          const lc = window.__wpLocalCopy,
            j = lc && lc.job && lc.job(),
            dl = document.getElementById('wp-dl');
          const v = document.querySelector('#wp-video video');
          return {
            job: j && { item: j.itemId, share: j.share, mode: j.mode },
            dl: dl && !dl.hidden ? dl.textContent : '',
            src: v ? (v.currentSrc || '').slice(0, 5) : '',
            paused: v ? v.paused : null
          };
        });
        if (x.dl) seen.add(x.dl);
        return x.job && x.job.share && x.job.item !== want ? x : null;
      },
      90000,
      300
    );
    ck(
      '10 D (streaming, no copies) downloads the next episode alongside the stream',
      !!shared,
      shared ||
        (await D.evaluate(() => {
          const sh = window.__WP_LC_TEST__ && window.__WP_LC_TEST__.share,
            v = document.querySelector('#wp-video video'),
            b = v && v.buffered;
          const lc = window.__WP_LC_TEST__;
          return {
            share: sh && {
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
            note: lc && lc.st.note,
            copies: lc && lc.st.idx && Object.keys(lc.st.idx.copies),
            list: window.__wpRoom._debug.shows(),
            enabled: window.__WP_LC_TEST__ && window.__WP_LC_TEST__.st.enabled,
            idx: !!(window.__WP_LC_TEST__ && window.__WP_LC_TEST__.st.idx),
            t: v && v.currentTime,
            buf: b && b.length ? [b.start(0), b.end(b.length - 1)] : null,
            p: window.__wpRoom._debug.player()
          };
        }))
    );
    await until(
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
    ck(
      '10 ... and its bar shows the download ("↓ … (alongside)")',
      [...seen].some(t => /^↓ .*\(alongside\)$/.test(t)),
      [...seen].slice(0, 5)
    );
    const done10 = await until(
      () => D.evaluate(id => window.__wpLocalCopy.status(id).state === 'done', shared && shared.job.item),
      60000,
      500
    );
    ck('10 ... which completes', !!done10);
    const tel = await until(
      () => {
        try {
          return fs
            .readFileSync(path.join(dir, 'telemetry.jsonl'), 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(JSON.parse)
            .filter(r => r.type === 'copyshare');
        } catch (e) {
          return null;
        }
      },
      10000,
      500
    );
    ck(
      '10 the server got the spell in its telemetry (copyshare start, tail)',
      !!tel && tel.some(r => r.action === 'start' && r.mode === 'tail'),
      tel
    );
    await ctxD.close();

    // 7. Jellyfin's view (this run's devices only: an earlier run's sessions linger in the throwaway)
    const devs = await Promise.all([A, B].map(p => p.evaluate(() => localStorage.getItem('wp_room_device'))));
    const sessions = (await jf('/Sessions', ta)).filter(
      s => s.Client === 'watchparty-room' && devs.includes(s.DeviceId)
    );
    ck(
      '7 Jellyfin sees both room devices playing',
      sessions.filter(s => s.NowPlayingItem).length === 2,
      sessions.map(s => ({
        user: s.UserName,
        playing: s.NowPlayingItem && s.NowPlayingItem.Name,
        method: s.PlayState && s.PlayState.PlayMethod
      }))
    );
    await B.close();
    const stopped = await until(
      async () => {
        const s = (await jf('/Sessions', ta)).filter(x => x.DeviceId === devs[1]);
        return s.every(x => !x.NowPlayingItem) ? s.length : null;
      },
      10000,
      500
    );
    ck('7 B closing its tab reported Stopped', stopped !== null);

    // 8. Watch together from the REAL jellyfin-web (the overlay injected as production's JavaScript
    // Injector does): a movie's details page -> its room; a series' page -> a room on an episode
    // (a fresh sign-in from the same approver device revokes the earlier token: use this one from here)
    const me = await jf('/Users/AuthenticateByName', null, {
      method: 'POST',
      body: JSON.stringify({ Username: 'wp-alice', Pw: PW })
    });
    const ctxC = await browser.newContext({ viewport: { width: 1300, height: 800 } });
    await ctxC.addInitScript(
      ({ origin, token, userId, serverId, wp }) => {
        if (location.origin !== origin) return; // jellyfin-web's origin only (not the room's)
        try {
          localStorage.setItem('_deviceId2', 'wp-e2e-room-web');
          localStorage.setItem(
            'jellyfin_credentials',
            JSON.stringify({
              Servers: [
                {
                  ManualAddress: origin,
                  LocalAddress: origin,
                  Id: serverId,
                  Name: 'wp-sptest',
                  AccessToken: token,
                  UserId: userId,
                  DateLastAccessed: Date.now(),
                  LastConnectionMode: 2
                }
              ]
            })
          );
          if (localStorage.getItem('wp_lc_stream_share') === null) localStorage.setItem('wp_lc_stream_share', 'off');
        } catch (e) {}
        window.__WATCHPARTY_BASE = wp;
        const add = () => {
          const s = document.createElement('script');
          s.src = wp + '/chat-overlay.js';
          document.head.appendChild(s);
        };
        if (document.head) add();
        else document.addEventListener('DOMContentLoaded', add);
      },
      { origin: JF, token: me.AccessToken, userId: me.User.Id, serverId: me.ServerId, wp: WP }
    );
    const C = await ctxC.newPage();
    C.on('pageerror', e => log('pageerror C', String(e).slice(0, 200)));
    await C.goto(JF + '/web/#/details?id=' + movieA);
    const btn = await C.waitForSelector('.itemDetailPage:not(.hide) .wp-wt-btn', { timeout: 30000 }).catch(() => null);
    ck("8 the movie's details page has a Watch together button", !!btn);
    if (btn) {
      ck(
        '8 ... next to Play',
        await C.evaluate(() => {
          const b = document.querySelector('.wp-wt-btn');
          return !!(b.previousElementSibling && b.previousElementSibling.matches('.btnPlay'));
        })
      );
      await btn.click();
      await C.waitForURL(/\/room\?item=/, { timeout: 10000 });
      ck(
        "8 it opens watchparty's room page for the item",
        C.url().indexOf(WP + '/room') === 0 && C.url().indexOf(movieA) !== -1,
        C.url()
      );
      const code = await until(
        () =>
          C.evaluate(() => {
            const c = document.getElementById('wp-code');
            return c && /^\d{6}$/.test(c.textContent) ? c.textContent : null;
          }),
        20000
      );
      await jf('/QuickConnect/Authorize?code=' + code, me.AccessToken, { method: 'POST' });
      const inRoom = await until(async () => {
        const x = await state(C);
        return /WP Test A/.test(x.title) && x.rs >= 3 && /\/room\/[a-z0-9]+/.test(C.url()) ? x : null;
      }, 30000);
      ck('8 ... where, after its own sign-in, the movie is loaded in a new room', !!inRoom, inRoom || (await state(C)));
    }
    const series = (await jf('/Items?Recursive=true&IncludeItemTypes=Series&searchTerm=WP%20Show', me.AccessToken))
      .Items[0].Id;
    await C.goto(JF + '/web/#/details?id=' + series);
    const sbtn = await C.waitForSelector('.itemDetailPage:not(.hide) .wp-wt-btn', { timeout: 30000 }).catch(() => null);
    ck('8 a series page has the button too', !!sbtn);
    if (sbtn) {
      await sbtn.click();
      const ep = await until(async () => {
        const x = await state(C);
        return /^WP Show — S1E\d/.test(x.title) && x.rs >= 3 ? x.title : null;
      }, 30000);
      ck('8 ... and its room opens an episode of it (Next Up)', !!ep, ep || (await state(C)));
    }

    // 11. the homepage: the rooms, New room (a show + a chosen start), Edit room, Delete room
    const ctxE = await browser.newContext({ viewport: { width: 1300, height: 800 } });
    const E = await ctxE.newPage();
    E.on('pageerror', e => log('pageerror E', String(e).slice(0, 200)));
    E.on('dialog', d => d.accept());
    await signIn(E, me.AccessToken, WP + '/');
    const homeList = await until(
      () =>
        E.evaluate(() => {
          const t = document.getElementById('wp-roomlist').innerText;
          return /Unnamed room/.test(t) ? t : null;
        }),
      15000
    );
    ck(
      "11 the homepage lists the rooms (the e2e's own, unnamed, with who's in it)",
      !!homeList,
      homeList || (await E.evaluate(() => document.body.innerText.slice(0, 300)))
    );
    await E.click('#wp-newroom'); // (the room editor, in its dialog)
    await E.fill('#wp-editor .wp-ed-name', 'Film Fridays');
    await E.fill('#wp-editor .wp-ed-find input', 'WP Show');
    await E.waitForSelector('#wp-editor .wp-ed-res button', { timeout: 8000 });
    await E.click('#wp-editor .wp-ed-res button');
    const epSel = '#wp-editor .wp-ed-row select:nth-of-type(2)';
    await until(
      () =>
        E.evaluate(sel => {
          const x = document.querySelector(sel);
          return x && x.options.length >= 5;
        }, epSel),
      10000
    );
    const pick2 = await E.evaluate(sel => {
      const x = document.querySelector(sel);
      const o = [...x.options].find(y => /^E2 /.test(y.textContent));
      x.value = o.value;
      x.dispatchEvent(new Event('change'));
      return o.value;
    }, epSel);
    await E.click('#wp-editor .wp-primary');
    await E.waitForURL(/\/room\/[a-z0-9]+$/, { timeout: 10000 });
    const made = await until(
      () =>
        E.evaluate(() => {
          const sh = window.__wpRoom && window.__wpRoom._debug.shows();
          const n = document.getElementById('wp-roomname').textContent;
          return sh && sh.length === 1 && n ? { name: n, next: sh[0].next } : null;
        }),
      15000
    );
    ck(
      '11 Create room: in the new room, named, its show starting at the episode picked',
      !!made && made.name === 'Film Fridays' && made.next === pick2,
      { made, pick2 }
    );
    const newRoom = await E.evaluate(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]);
    await E.click('#wp-editbtn');
    await E.waitForSelector('#wp-editor .wp-ed-row select', { timeout: 8000 });
    await until(
      () =>
        E.evaluate(() => {
          const x = document.querySelectorAll('#wp-editor .wp-ed-row select')[1];
          return x && x.options.length >= 5;
        }),
      10000
    );
    await E.fill('#wp-editor .wp-ed-name', 'Movie Saturdays');
    const pick3 = await E.evaluate(() => {
      const x = document.querySelectorAll('#wp-editor .wp-ed-row select')[1];
      const o = [...x.options].find(y => /^E3 /.test(y.textContent));
      x.value = o.value;
      x.dispatchEvent(new Event('change'));
      return o.value;
    });
    await E.click('#wp-editor .wp-primary');
    const edited = await until(
      () =>
        E.evaluate(want => {
          const sh = window.__wpRoom._debug.shows();
          const n = document.getElementById('wp-roomname').textContent;
          return n === 'Movie Saturdays' && sh[0] && sh[0].next === want ? n : null;
        }, pick3),
      8000
    );
    ck(
      '11 Edit room: renamed, and the show starts at the new episode',
      !!edited,
      await E.evaluate(() => ({
        n: document.getElementById('wp-roomname').textContent,
        shows: window.__wpRoom._debug.shows()
      }))
    );
    await E.click('#wp-homelink');
    const listed2 = await until(
      () =>
        E.evaluate(() => {
          const t = document.getElementById('wp-roomlist').innerText;
          return /Movie Saturdays/.test(t) && /WP Show/.test(t) ? t : null;
        }),
      15000
    );
    ck('11 the homepage shows it, with its show', !!listed2, listed2);
    await E.goto(WP + '/room/' + newRoom);
    await E.waitForSelector('#wp-editbtn', { timeout: 10000 });
    await until(
      () => E.evaluate(() => document.getElementById('wp-roomname').textContent === 'Movie Saturdays'),
      10000
    );
    await E.click('#wp-editbtn');
    await E.waitForSelector('#wp-editor .wp-danger', { timeout: 8000 });
    await E.click('#wp-editor .wp-danger'); // (the confirm is accepted)
    await E.waitForURL(u => new URL(u).pathname === '/', { timeout: 10000 });
    const gone = await until(
      () =>
        E.evaluate(() => {
          const box = document.getElementById('wp-roomlist'),
            t = box.innerText; // (.wp-hero-wait: not drawn yet)
          return !box.querySelector('.wp-hero-wait') && !/Movie Saturdays/.test(t) ? t : null;
        }),
      15000
    );
    ck(
      "11 Delete room: back on the homepage, and it's gone from the list",
      !!gone,
      gone || (await E.evaluate(() => document.getElementById('wp-roomlist').innerText))
    );

    // 12. who can join: Alice (E) creates an invite-only room; Bob (F) can't see or enter it; she ticks
    // him in Edit room and he can; his Edit room has no guest list or Delete; taken off, he's let go
    await E.goto(WP + '/');
    await E.click('#wp-newroom', { timeout: 10000 });
    await E.waitForSelector('#wp-editor .wp-ed-name', { timeout: 10000 });
    await E.fill('#wp-editor .wp-ed-name', 'Just us');
    await until(() => E.evaluate(() => document.querySelectorAll('#wp-editor .wp-ed-people input').length > 0), 10000);
    await E.evaluate(() => {
      const r = [...document.querySelectorAll('#wp-editor .wp-ed-access input[type=radio]')].find(
        x => x.value === 'list'
      );
      r.click();
    });
    await E.click('#wp-editor .wp-primary');
    await E.waitForURL(/\/room\/[a-z0-9]+$/, { timeout: 10000 });
    const privUrl = E.url();
    const privMeta = await until(
      () =>
        E.evaluate(() => {
          const n = document.getElementById('wp-roomname').textContent;
          return n === 'Just us' ? n : null;
        }),
      10000
    );
    ck('12 Alice created "Just us", invite-only', !!privMeta);
    const bobTok = await jf('/Users/AuthenticateByName', null, {
      method: 'POST',
      body: JSON.stringify({ Username: 'wp-bob', Pw: PW }),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'MediaBrowser Client="wp-e2e", Device="bob", DeviceId="wp-e2e-approver-bob", Version="1.0"'
      }
    });
    const ctxF = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const F = await ctxF.newPage();
    F.on('pageerror', e => log('pageerror F', String(e).slice(0, 200)));
    await signIn(F, bobTok.AccessToken, WP + '/');
    const bobList = await until(
      () =>
        F.evaluate(() => {
          const box = document.getElementById('wp-roomlist');
          return box.querySelector('.wp-hero-wait') ? null : box.innerText;
        }),
      15000
    );
    ck("12 Bob's homepage doesn't list it", !!bobList && !/Just us/.test(bobList), bobList);
    await F.goto(privUrl);
    const turned = await until(
      () =>
        F.evaluate(() => {
          const t = document.getElementById('wp-msg').innerText;
          return /invite-only/.test(t) ? t : null;
        }),
      15000
    );
    ck("12 its link tells Bob it's invite-only and whom to ask", !!turned && /ask wp-alice/.test(turned), turned);
    await E.click('#wp-editbtn');
    await until(
      () =>
        E.evaluate(() =>
          [...document.querySelectorAll('#wp-editor .wp-ed-people input')].some(c => c.value === 'wp-bob')
        ),
      10000
    );
    await E.evaluate(() => {
      [...document.querySelectorAll('#wp-editor .wp-ed-people input')].find(c => c.value === 'wp-bob').click();
    });
    await E.click('#wp-editor .wp-primary');
    await until(
      () =>
        E.evaluate(() => {
          const m = window.__wpRoom._debug;
          return true;
        }),
      1000
    );
    await sleep(800);
    await F.goto(privUrl);
    const bobIn = await until(
      () =>
        F.evaluate(
          () =>
            document.getElementById('wp-roomname').textContent === 'Just us' &&
            !/invite-only/.test(document.getElementById('wp-msg').innerText)
        ),
      15000
    );
    ck(
      '12 ticked in Edit room, Bob gets in',
      !!bobIn,
      await F.evaluate(() => ({
        n: document.getElementById('wp-roomname').textContent,
        m: document.getElementById('wp-msg').innerText
      }))
    );
    await F.click('#wp-editbtn');
    await F.waitForSelector('#wp-editor .wp-ed-name', { timeout: 8000 });
    const bobEdit = await F.evaluate(() => ({
      access: !!document.querySelector('#wp-editor .wp-ed-access'),
      del: !!document.querySelector('#wp-editor .wp-danger')
    }));
    ck("12 Bob's Edit room has no guest list and no Delete (the creator's)", !bobEdit.access && !bobEdit.del, bobEdit);
    await F.evaluate(() =>
      document.querySelector('#wp-editor .wp-ed-foot button:not(.wp-primary):not(.wp-danger)').click()
    ); // Cancel
    await E.click('#wp-editbtn');
    await until(
      () =>
        E.evaluate(() =>
          [...document.querySelectorAll('#wp-editor .wp-ed-people input')].some(c => c.value === 'wp-bob' && c.checked)
        ),
      10000
    );
    await E.evaluate(() => {
      [...document.querySelectorAll('#wp-editor .wp-ed-people input')].find(c => c.value === 'wp-bob').click();
    });
    await E.click('#wp-editor .wp-primary');
    const kicked = await until(
      () =>
        F.evaluate(() => {
          const t = document.getElementById('wp-msg').innerText;
          return /invite-only/.test(t) ? t : null;
        }),
      10000
    );
    ck('12 taken off again, Bob is let go on the spot', !!kicked, kicked);
    await E.click('#wp-editbtn');
    await E.waitForSelector('#wp-editor .wp-danger', { timeout: 8000 });
    await E.click('#wp-editor .wp-danger');
    await E.waitForURL(u => new URL(u).pathname === '/', { timeout: 10000 });
  } catch (e) {
    ck('no exception', false, String((e && e.stack) || e).slice(0, 400));
  } finally {
    await browser.close();
    srv.kill();
    if (fails.length)
      console.log(
        srvLog
          .join('')
          .split('\n')
          .filter(l => /error|Traceback/i.test(l))
          .slice(-15)
          .join('\n')
      );
    console.log(fails.length ? 'FAILED: ' + fails.join('; ') : 'ALL ROOM E2E CHECKS PASSED');
    process.exit(fails.length ? 1 : 0);
  }
})();
