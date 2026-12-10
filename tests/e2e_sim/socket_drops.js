// The other half of a bad link (2026-11-09): a viewer's room socket going quiet. The server closes a
// player socket after ~9 s without a pong; while the room plays it then plays on for DROP_GRACE_S
// (30 s, 2026-11-10), and waits for that viewer (pause on drop, spec 2026-11-06) only after that.
// alice is on a clean link; bob's watchparty link (page, socket) goes through flaky.js. Jellyfin is
// left alone: bob's picture keeps coming, as it does from a downloaded copy.
//   1. 5 s without bob's link: nobody's picture stops
//   2. 15 s: bob is back inside the grace, on the room's clock: nobody's picture stops either
//   3. 60 s: alice's stops ~39 s in ("Waiting for wp-bob to come back…") and the room comes back by
//      itself, in step, once the link is back
//   4. an outage at a start (alice presses play 1 s into it): it starts once bob is back
//   5. the socket dead in both directions for good, new connections fine: the page's own check
//      (room.js liveCheck) gives it up after 12-16 s and reconnects; the room comes back by itself
//   late: bob's page learns its socket is gone only when it next sends on it, three times
//   node tests/e2e_sim/socket_drops.js [late]      (lib.js has the setup)
const L = require('./lib'),
  { flaky } = require('./flaky');
const late = process.argv[2] === 'late',
  port = +(process.env.WP_SIM_PORT || 8841);
(async () => {
  const srv = await L.startServer(port);
  const pW = await flaky(srv.url, { scope: 'all', lateClose: late });
  const brA = await L.Browser.launch({ headless: true }),
    brB = await L.Browser.launch({ headless: true });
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
      const [a, b] = await Promise.all([L.state(A), L.state(B)]);
      return { a, b };
    };
    const playing = ms =>
      L.until(
        async () => {
          const s = await both();
          return !s.a.paused && !s.b.paused && Math.abs(s.a.t - s.b.t) < 0.5 ? s : null;
        },
        ms,
        250
      );
    await L.click(A, '#wp-pp');
    L.ck('both playing, in step', !!(await playing(20000)), await both().then(s => ({ a: s.a.t, b: s.b.t })));
    await L.sleep(4000);
    // follow alice's picture through an outage on bob's side: how long it stood still
    async function outage(name, ms, extra) {
      const t0 = Date.now(),
        a0 = (await L.state(A)).t,
        seen = [];
      let stoppedAt = null,
        backAt = null,
        last = '';
      const down = pW.down(ms, 'stall');
      let upAt = null;
      down.then(() => {
        upAt = Date.now();
      });
      if (extra) await extra();
      while (Date.now() - t0 < ms + 45000) {
        const s = await both(),
          el = ((Date.now() - t0) / 1000).toFixed(1);
        const key = s.a.paused + '|' + s.a.status + '|' + s.b.status + '|' + s.b.paused;
        if (key !== last) {
          last = key;
          seen.push(
            el +
              's alice:' +
              (s.a.paused ? 'STOPPED' : 'playing') +
              ' "' +
              s.a.status +
              '" | bob:' +
              (s.b.paused ? 'STOPPED' : 'playing') +
              ' "' +
              s.b.status +
              '"'
          );
        }
        if (s.a.paused && stoppedAt === null) stoppedAt = Date.now();
        if (!s.a.paused && stoppedAt !== null && backAt === null && upAt) backAt = Date.now();
        if (
          upAt &&
          Date.now() - upAt > 4000 &&
          !s.a.paused &&
          !s.b.paused &&
          Math.abs(s.a.t - s.b.t) < 0.5 &&
          /^$|playing/i.test(s.b.status) &&
          !/Reconnect/.test(s.b.status)
        )
          break;
        await L.sleep(250);
      }
      const end = await both();
      const r = {
        outageS: ms / 1000,
        aliceStoppedAfterS: stoppedAt ? +((stoppedAt - t0) / 1000).toFixed(1) : null,
        aliceStoodStillS: stoppedAt ? +(((backAt || Date.now()) - stoppedAt) / 1000).toFixed(1) : 0,
        resumedByItself: !end.a.paused && !end.b.paused,
        inStep: Math.abs(end.a.t - end.b.t) < 0.5,
        gap: +(end.a.t - end.b.t).toFixed(2)
      };
      seen.forEach(l => L.log('      ' + l));
      L.note(name, r);
      return r;
    }
    if (late) {
      for (const n of [1, 2, 3]) {
        const r = await outage('LATE ' + n + ": bob's link gone 15 s; his page learns only when it next sends", 15000);
        L.ck('late close ' + n + ': the room comes back by itself', r.resumedByItself && r.inStep, r);
        await L.sleep(2000 + n * 3000);
      }
      L.note('server log', srv.grep(/silent|room start waited|drop (grace|back|grace over)/).length);
      bad = L.summary('socket_drops late');
      return;
    }
    const r5 = await outage("bob's link gone 5 s", 5000);
    L.ck("a 5 s outage: nobody's picture stops", r5.aliceStoodStillS === 0 && r5.inStep, r5);
    await L.sleep(3000);
    const r15 = await outage("bob's link gone 15 s", 15000);
    L.ck(
      "a 15 s outage: back inside the grace, nobody's picture stops",
      r15.aliceStoodStillS === 0 && r15.resumedByItself && r15.inStep,
      r15
    );
    await L.sleep(3000);
    const r60 = await outage("bob's link gone 60 s", 60000);
    L.ck(
      'a 60 s outage: the room holds once the grace is over, and comes back by itself, in step',
      r60.aliceStoppedAfterS !== null && r60.aliceStoppedAfterS >= 30 && r60.resumedByItself && r60.inStep,
      r60
    );
    await L.sleep(3000);
    // an outage right at a start: alice pauses, bob's link goes, alice presses play
    await L.click(A, '#wp-pp');
    await L.until(async () => (await both()).b.paused, 8000);
    const rs = await outage("bob's link gone 15 s, alice presses play 1 s into it", 15000, async () => {
      await L.sleep(1000);
      await L.click(A, '#wp-pp');
    });
    L.ck('an outage at a start: it starts by itself once bob is back', rs.resumedByItself && rs.inStep, rs);
    await L.sleep(3000);
    // the link's connection dies without a word to either end (half-open): new connections work
    const tz = Date.now();
    pW.zombie();
    let seenZ = [],
      lastZ = '',
      noticed = null,
      zStopped = false;
    while (Date.now() - tz < 75000) {
      const s = await both(),
        key = s.a.paused + '|' + s.a.status + '|' + s.b.status + '|' + s.b.paused;
      if (key !== lastZ) {
        lastZ = key;
        L.log(
          '      ' +
            ((Date.now() - tz) / 1000).toFixed(1) +
            's alice:' +
            (s.a.paused ? 'STOPPED' : 'playing') +
            ' "' +
            s.a.status +
            '" | bob:' +
            (s.b.paused ? 'STOPPED' : 'playing') +
            ' "' +
            s.b.status +
            '"'
        );
      }
      if (s.a.paused) zStopped = true;
      if (noticed === null && /Reconnect/.test(s.b.status)) noticed = Date.now() - tz;
      if (
        noticed !== null &&
        !s.a.paused &&
        !s.b.paused &&
        Math.abs(s.a.t - s.b.t) < 0.5 &&
        Date.now() - tz > noticed + 4000
      )
        break;
      await L.sleep(250);
    }
    const z = await both();
    L.ck(
      "a socket dead in both directions for good: bob's page notices by itself and the room comes back, in step",
      noticed !== null && noticed < 25000 && !z.a.paused && !z.b.paused && Math.abs(z.a.t - z.b.t) < 0.5,
      {
        bobNoticedAfterS: noticed === null ? 'never' : +(noticed / 1000).toFixed(1),
        alice: { paused: z.a.paused, t: z.a.t, status: z.a.status },
        bob: { paused: z.b.paused, t: z.b.t, status: z.b.status }
      }
    );
    L.ck(
      'the socket dead in both directions: bob is back inside the grace, alice never stopped (2026-11-10)',
      !zStopped
    );
    L.note(
      'server log',
      srv
        .grep(/silent|room start waited|drop (grace|back|grace over)/)
        .map(l => l.replace(/^(\S+) \S+ \S+ /, '$1 ').slice(0, 200))
    );
    // both ends' account of each drop (2026-11-10): the leave line's close code and age, and the
    // page's own word in its next hello (how it lost the socket, how long it was without one)
    const backs = srv.grep(/join group=.* user=wp-bob .* back=/).map(l => l.replace(/^.*clients=\d+ /, ''));
    const leaves = srv.grep(/leave group=.* user=wp-bob /).map(l => l.replace(/^.*clients=\d+ /, ''));
    L.note("bob's joins after a drop", backs);
    L.note("bob's leaves", leaves);
    L.ck(
      "every socket of bob's that went says how: code and age on the leave line",
      leaves.length >= 3 && leaves.every(l => /^code=\S+ after=\d+s last_pong=\S+ rtt=\S+$/.test(l)),
      leaves.length
    );
    L.ck(
      "bob's page says how it lost each one: a join line per drop, with how long it was away",
      backs.length >= 3 && backs.every(l => /^back=[\d.]+s how=(close|dead|connect) open=\S+ quiet=\S+/.test(l)),
      backs.length
    );
    L.ck(
      'the socket dead in both directions: the page gave it up itself (how=dead), quiet for 12 s or more',
      backs.some(l => {
        const m = /how=dead open=\S+ quiet=([\d.]+)s/.exec(l);
        return m && +m[1] >= 11;
      }),
      backs[backs.length - 1]
    );
    bad = L.summary('socket_drops');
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
