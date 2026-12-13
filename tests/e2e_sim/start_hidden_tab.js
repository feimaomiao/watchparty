// 2026-11-09 00:15: "Starting when everyone is ready…" and the room never started. A viewer had the
// room open in two tabs; the one in the background had never played media, so Chrome loaded no video
// in it and it never said ready. The start counted sockets then (fixed d8737e8: it counts viewers).
//   1. bob opens the room in a BACKGROUND tab (its video stays at readyState 0), then in a tab in front
//   2. alice presses play: the room starts, bob's front tab in step
//   3. bob looks at the background tab: it loads and joins in step
//   solo: that background tab is bob's ONLY one. The room waits for him (by design: no time cap) and
//         says who it waits for; it starts once he looks at the tab.
//   node tests/e2e_sim/start_hidden_tab.js [solo]      (lib.js has the setup)
const L = require('./lib');
const solo = process.argv[2] === 'solo',
  port = +(process.env.WP_SIM_PORT || 8811);
(async () => {
  const srv = await L.startServer(port);
  const brA = await L.Browser.launch({ headless: true }),
    brB = await L.Browser.launch({ headless: true });
  let bad = 1;
  try {
    const ta = await L.login('wp-alice'),
      tb = await L.login('wp-bob');
    const movieA = await L.itemId(ta, 'WP Test A', 'Movie');
    const A = await brA.newTab('about:blank');
    await L.openRoom(A, ta, srv.url + '/room?item=' + movieA);
    const room = await L.until(() => A.eval(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 8000);
    L.ck('alice opened a room on a movie', !!room, room);
    await L.until(async () => (await L.state(A)).rs >= 3, 30000);
    // bob signs in on the homepage (a tab in front that never plays anything), then opens the room
    // link in a background tab -- a link opened behind, or a restored tab
    const B0 = await brB.newTab('about:blank');
    await L.openRoom(B0, tb, srv.url + '/room');
    const Bhid = await brB.newTab(srv.url + '/room/' + room, true);
    await L.until(() => Bhid.eval(() => !!(window.__wpRoom && window.__wpRoom._debug.player())), 20000);
    await L.sleep(6000);
    const h = await L.state(Bhid);
    L.ck("bob's background tab is hidden and its video never loads (readyState 0)", h.hidden && h.rs === 0, {
      hidden: h.hidden,
      rs: h.rs
    });
    let Bfront = null;
    if (!solo) {
      await B0.goto(srv.url + '/room/' + room);
      Bfront = B0;
      const f = await L.until(async () => {
        const s = await L.state(Bfront);
        return s.rs >= 3 ? s : null;
      }, 30000);
      L.ck("bob's front tab loads the movie", !!f && !f.hidden, f ? { rs: f.rs } : await L.state(Bfront));
    }
    await L.sleep(1500);
    await L.click(A, '#wp-pp');
    const started = await L.until(
      async () => {
        const a = await L.state(A);
        return !a.paused && a.t > 1 ? a : null;
      },
      45000,
      500
    );
    const a1 = await L.state(A);
    if (solo) {
      L.ck('solo: the room waits for bob (by design: no time cap)', !started, { status: a1.status });
      L.ck('solo: alice is told who it waits for', /wp-bob/.test(a1.status), { status: a1.status });
    } else {
      L.ck('alice presses play and the room starts (2026-11-09: it never did)', !!started, {
        status: a1.status,
        t: a1.t,
        paused: a1.paused
      });
      const b1 = await L.state(Bfront);
      L.ck("bob's front tab plays in step with alice", !b1.paused && Math.abs(b1.t - (await L.state(A)).t) < 0.5, {
        bob: b1.t,
        status: b1.status
      });
    }
    await Bhid.activate();
    const shown = await L.until(
      async () => {
        const s = await L.state(Bhid),
          a = await L.state(A);
        return s.rs >= 3 && !s.paused && !a.paused && Math.abs(s.t - a.t) < 0.6 ? { bob: s.t, alice: a.t } : null;
      },
      30000,
      500
    );
    L.ck(
      'once bob looks at that tab it loads and plays with the room',
      !!shown,
      shown || { bob: await L.state(Bhid), alice: await L.state(A) }
    );
    if (solo)
      L.ck(
        "solo: the server's log says who the start waited for",
        !!(await L.until(() => srv.grep(/room start waited \d+s .*for=wp-bob/).length > 0, 3000)),
        srv.grep(/room start waited/).slice(-1)
      );
    bad = L.summary('start_hidden_tab' + (solo ? ' solo' : ''));
  } catch (e) {
    console.error('ERROR', e);
  } finally {
    await brA.close();
    await brB.close();
    srv.stop();
  }
  process.exit(bad ? 1 : 0);
})();
