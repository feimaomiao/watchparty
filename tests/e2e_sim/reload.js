// A viewer reloads the room page. They must end up back in the room, watching, in step -- and the
// room must wait for them (pause on drop) rather than play on without them.
// real: Chrome's own autoplay rules, as a viewer whose browser doesn't yet trust the site has them
// (the Playwright e2e tests start Chrome with autoplay allowed and can't see this). A reloaded page
// may not start sound until it is clicked in: 2026-11-09 such a page said "ready", the room played on
// and the viewer sat on "Click anywhere". Now it says ready for a start only once it may play
// (room-sync.js soundReady), so the room waits for that viewer by name; bob clicks 4 s after his
// page asks.
//   1. bob reloads mid-movie            2. twice, 1.5 s apart
//   3. while the room is paused; then alice presses play
//   4. into a dead link (the reload itself fails; the link is back 45 s later: Chrome retries the page by
//      itself, 5, 35 and 95 s in): the room plays on for DROP_GRACE_S (timeline.py), then waits for bob
//   5. both reload at the same moment
//   node tests/e2e_sim/reload.js [real]      (lib.js has the setup)
const L = require('./lib'),
  { flaky } = require('./flaky');
const real = process.argv[2] === 'real',
  port = +(process.env.WP_SIM_PORT || 8861);
(async () => {
  const srv = await L.startServer(port);
  const pW = await flaky(srv.url, { scope: 'all' });
  const brA = await L.Browser.launch({ headless: true, realAutoplay: real }),
    brB = await L.Browser.launch({ headless: true, realAutoplay: real });
  let bad = 1;
  try {
    const ta = await L.login('wp-alice'),
      tb = await L.login('wp-bob');
    const movieA = await L.itemId(ta, 'WP Test A', 'Movie');
    const A = await brA.newTab('about:blank'),
      B = await brB.newTab('about:blank');
    await L.openRoom(A, ta, srv.url + '/room?item=' + movieA);
    const room = await L.until(() => A.eval(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 8000);
    await L.openRoom(B, tb, pW.url + '/room/' + room);
    await L.until(async () => (await L.state(A)).rs >= 3 && (await L.state(B)).rs >= 3, 30000);
    const both = async () => {
      const [a, b] = await Promise.all([L.state(A).catch(() => null), L.state(B).catch(() => null)]);
      return {
        a: a || { paused: null, t: null, status: '(no page)', msg: '' },
        b: b || { paused: null, t: null, status: '(no page)', msg: '' }
      };
    };
    const inStep = s => s.a.paused === false && s.b.paused === false && Math.abs(s.a.t - s.b.t) < 0.5;
    if (real) await B.realClick('#wp-video'); // bob has clicked in his page once, as anyone has by now
    await A.realClick('#wp-pp');
    const st0 = await L.until(
      async () => {
        const s = await both();
        return inStep(s) ? s : null;
      },
      20000,
      250
    );
    L.ck('both playing, in step', !!st0, await both().then(s => ({ a: s.a.t, b: s.b.t, bmsg: s.b.msg })));
    await L.sleep(5000);
    // watch both screens from an event until they are in step again (or ms pass)
    async function follow(name, ms, act, opt) {
      opt = opt || {};
      const t0 = Date.now(),
        lines = [];
      let last = '',
        aStopped = 0,
        aStopAt = null,
        okAt = null,
        aRanAlone = 0,
        lastTick = Date.now();
      await act();
      lastTick = Date.now();
      let clicked = null;
      while (Date.now() - t0 < ms) {
        const s = await both(),
          now = Date.now(),
          dt = now - lastTick;
        lastTick = now;
        const key = [s.a.paused, s.a.status, s.b.paused, s.b.status, s.b.msg].join('|');
        if (key !== last) {
          last = key;
          lines.push(
            ((now - t0) / 1000).toFixed(1) +
              's alice:' +
              (s.a.paused ? 'STOPPED' : 'playing') +
              ' "' +
              s.a.status +
              '" | bob:' +
              (s.b.paused === null ? 'NO PAGE' : s.b.paused ? 'STOPPED' : 'playing') +
              ' "' +
              s.b.status +
              '"' +
              (s.b.msg ? ' [' + s.b.msg + ']' : '')
          );
        }
        if (
          opt.clickAfter &&
          clicked === null &&
          /Click anywhere/.test(s.b.msg) &&
          (opt.sawMsg = opt.sawMsg || now) &&
          now - opt.sawMsg > opt.clickAfter
        ) {
          clicked = now - t0;
          lines.push(((now - t0) / 1000).toFixed(1) + 's   (bob clicks in his page)');
          await B.realClick('#wp-video');
        }
        if (s.a.paused) aStopped += dt;
        else if (s.b.paused !== false) aRanAlone += dt; // alice's picture moving while bob's isn't
        if (
          opt.expectPaused
            ? s.a.paused && s.b.paused && s.b.rs >= 3 && Math.abs(s.a.t - s.b.t) < 0.5 && now - t0 > 3000
            : inStep(s) && now - t0 > 1500
        ) {
          okAt = now;
          break;
        }
        await L.sleep(200);
      }
      const s = await both();
      lines.forEach(l => L.log('      ' + l));
      const r = {
        bobSawClickMsg: !!opt.sawMsg,
        backInStepAfterS: okAt ? +((okAt - t0) / 1000).toFixed(1) : null,
        aliceStoodStillS: +(aStopped / 1000).toFixed(1),
        aliceRanOnWithoutBobS: +(aRanAlone / 1000).toFixed(1),
        end: {
          alice: (s.a.paused ? 'stopped' : 'playing') + ' ' + s.a.t,
          bob: (s.b.paused ? 'stopped' : 'playing') + ' ' + s.b.t,
          bobMsg: s.b.msg,
          bobStatus: s.b.status
        }
      };
      L.note(name, r);
      return r;
    }
    // 1. bob reloads while it plays
    const r1 = await follow('1. bob reloads mid-movie', 40000, () => B.reload(), real ? { clickAfter: 4000 } : {});
    L.ck(
      '1. a reload mid-movie: bob is back, playing in step' +
        (real ? ' (after the one click his browser needs)' : ', without touching anything'),
      r1.backInStepAfterS !== null,
      r1
    );
    L.ck('1. ...and the movie did not run on without him (pause on drop)', r1.aliceRanOnWithoutBobS < 1.5, {
      aliceRanOnWithoutBobS: r1.aliceRanOnWithoutBobS
    });
    if (real)
      L.ck('1. ...his page asked for the click while the room waited', r1.bobSawClickMsg, {
        bobSawClickMsg: r1.bobSawClickMsg
      });
    const rescue = async r => {
      if (r.backInStepAfterS === null) {
        await B.goto(pW.url + '/room/' + room);
        await L.sleep(3000);
        await B.realClick('#wp-video');
        await L.until(async () => inStep(await both()), 15000, 250);
      }
    };
    await rescue(r1);
    await L.sleep(4000);
    // 2. bob reloads twice in a row
    const r2 = await follow(
      '2. bob reloads twice, 1.5 s apart',
      40000,
      async () => {
        await B.reload();
        await L.sleep(1500);
        await B.reload();
      },
      real ? { clickAfter: 4000 } : {}
    );
    L.ck('2. two reloads in a row: back in step', r2.backInStepAfterS !== null && r2.aliceRanOnWithoutBobS < 1.5, r2);
    await rescue(r2);
    await L.sleep(4000);
    // 3. the room is paused; bob reloads; then alice presses play
    await A.realClick('#wp-pp');
    await L.until(async () => {
      const s = await both();
      return s.a.paused && s.b.paused;
    }, 8000);
    const r3 = await follow('3. bob reloads while the room is paused', 30000, () => B.reload(), { expectPaused: true });
    L.ck("3. a reload while paused: bob is back at the room's place, paused", r3.backInStepAfterS !== null, r3);
    const r3b = await follow(
      '3b. ...then alice presses play',
      25000,
      () => A.realClick('#wp-pp'),
      real ? { clickAfter: 4000 } : {}
    );
    L.ck(
      '3b. play after that reload starts both, in step',
      r3b.backInStepAfterS !== null && r3b.aliceRanOnWithoutBobS < 1.5,
      r3b
    );
    await rescue(r3b);
    await L.sleep(4000);
    // 4. bob's link is down when he reloads (the reload itself fails), for longer than the room plays on
    const r4 = await follow(
      '4. bob reloads while his link is down (back after 45 s)',
      130000,
      async () => {
        pW.down(45000, 'stall');
        await L.sleep(500);
        await B.reload();
      },
      real ? { clickAfter: 4000 } : {}
    );
    const url4 = await B.eval(() => location.href).catch(() => '(no page)');
    L.ck(
      '4. a reload into a dead link: once the link is back bob is in the room again, in step, by himself',
      r4.backInStepAfterS !== null,
      Object.assign({ bobUrl: String(url4).slice(0, 60) }, r4)
    );
    L.ck(
      '4. ...and the room played on without him for the ~9 s it takes to see a dead link and the 30 s it gives him, then waited',
      r4.aliceRanOnWithoutBobS > 30 && r4.aliceRanOnWithoutBobS < 45 && r4.aliceStoodStillS > 20,
      { aliceRanOnWithoutBobS: r4.aliceRanOnWithoutBobS, aliceStoodStillS: r4.aliceStoodStillS }
    );
    await rescue(r4);
    await L.sleep(4000);
    // 5. both reload at the same moment
    const r5 = await follow(
      '5. both reload at once',
      40000,
      async () => {
        await Promise.all([A.reload(), B.reload()]);
        if (real) {
          await L.sleep(6000);
          await A.realClick('#wp-video');
        }
      },
      real ? { clickAfter: 9000 } : {}
    );
    L.ck('5. both reloading at once: both back, in step', r5.backInStepAfterS !== null, r5);
    L.note(
      'server log',
      srv.grep(/silent|room start waited/).map(l => l.replace(/^(\S+) \S+ \S+ /, '$1 ').slice(0, 160))
    );
    bad = L.summary('reload' + (real ? " real (Chrome's autoplay rules)" : ' (autoplay allowed)'));
  } catch (e) {
    console.error('ERROR', e);
  } finally {
    await brA.close();
    await brB.close();
    pW.close();
    srv.stop();
  }
  process.exit(bad ? 1 : 0);
})();
