// 2026-11-08: a party copy (a conversion) came down whole in a background room tab that had never
// played media, then failed its check as "probe" -- the <video> reading its length got no answer --
// and so did the retry (fixed 3c1e5ad: the check waits for the tab). 2026-11-09: that wait held the
// whole queue, so only ONE episode downloaded until the tab was looked at. Now a copy read from the
// server's cache is saved on the server's word for that file (local-copy.js cacheVouches), hidden or not.
//   1. alice's room has a show (mkv + AC3: every copy is a conversion); bob's room tab is in the
//      background and never played anything
//   2. while hidden: the next episode AND the one after are saved, each on the server's check
//   3. bob looks at the tab: the copy saved unseen is a movie of the right length
//   nocache: the server's copy cache off, so the copy comes straight from Jellyfin and nobody can
//      vouch for it: it waits for the tab (no "probe" failure), and is saved once bob looks
//   node tests/e2e_sim/copies_hidden_tab.js [nocache]      (lib.js has the setup)
const L = require('./lib');
const nocache = process.argv[2] === 'nocache',
  port = +(process.env.WP_SIM_PORT || 8821);
(async () => {
  const srv = await L.startServer(port, null, nocache ? { WATCHPARTY_COPY_CACHE_GB: '0' } : {});
  const brA = await L.Browser.launch({ headless: true }),
    brB = await L.Browser.launch({ headless: true });
  let bad = 1;
  try {
    const ta = await L.login('wp-alice'),
      tb = await L.login('wp-bob');
    await L.clearPlayed([ta, tb]);
    const movieA = await L.itemId(ta, 'WP Test A', 'Movie');
    const eps = (
      await L.jf('/Items?Recursive=true&IncludeItemTypes=Episode&SortBy=IndexNumber&searchTerm=WP%20Show%20-', ta)
    ).Items.map(e => e.Id);
    const A = await brA.newTab('about:blank');
    await L.openRoom(A, ta, srv.url + '/room?item=' + movieA);
    const room = await L.until(() => A.eval(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 8000);
    await L.setting(A, 'wp_lc_ahead', '0'); // alice downloads nothing: bob's are the only jobs
    await L.until(async () => (await L.state(A)).rs >= 3, 30000);
    await A.eval(() => {
      const i = document.getElementById('wp-search');
      i.value = 'WP Show';
      i.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await L.until(
      () =>
        A.eval(() => {
          const r = [...document.querySelectorAll('#wp-results .wp-res')].find(x =>
            /WP Show.*\(show\)/.test(x.textContent)
          );
          const b = r && r.querySelector('.wp-add');
          if (b) b.click();
          return !!b;
        }),
      10000
    );
    const next = await L.until(
      () =>
        A.eval(() => {
          const sh = window.__wpRoom._debug.shows();
          return sh.length === 1 && sh[0].next ? sh[0].next : null;
        }),
      10000
    );
    const i1 = eps.indexOf(next),
      second = eps[i1 + 1];
    L.ck('the show is in the room: a next episode and one after it', i1 >= 0 && !!second, {
      next: i1 + 1,
      of: eps.length
    });
    // bob: the homepage in front (never plays anything), the room in a background tab
    const B0 = await brB.newTab('about:blank');
    await L.openRoom(B0, tb, srv.url + '/room');
    await B0.eval(() => {
      localStorage.setItem('wp_lc_room_quiet_ms', '1000');
      localStorage.setItem('wp_lc_ahead', '2');
    });
    const Bhid = await brB.newTab(srv.url + '/room/' + room, true);
    const look = () =>
      Bhid.eval(
        (a, b) => {
          const lc = window.__wpLocalCopy;
          if (!lc || !lc.status) return null;
          const j = lc.job();
          return {
            e1: lc.status(a).state,
            e2: lc.status(b).state,
            job: j ? (j.name || '').slice(-6) + ': ' + (j.text || '').slice(0, 70) : null,
            hidden: document.hidden
          };
        },
        next,
        second
      );
    let last = '';
    const watch = async (ms, stopOn) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const s = await look().catch(() => null);
        if (s) {
          const k = JSON.stringify(s).replace(/\d+%|[\d.]+ [KM]B/g, '#');
          if (k !== last) {
            last = k;
            L.log('     ', JSON.stringify(s));
          }
          if (stopOn(s)) return s;
        }
        await L.sleep(1000);
      }
      return null;
    };
    const failed = () => srv.grep(/copy slot freed.*outcome=failed|telemetry copy .*action=failed/);
    if (nocache) {
      const waits = await watch(150000, s => /when this tab is in front/.test(s.job || ''));
      L.ck(
        'nocache: episode 1 is down and waits for the tab, with no "probe" failure',
        !!waits && failed().length === 0,
        waits || { failed: failed() }
      );
    } else {
      const both = await watch(150000, s => s.e1 === 'done' && s.e2 === 'done');
      L.ck(
        'while hidden: episode 1 is saved and episode 2 downloads behind it, both done',
        !!both,
        both || (await look())
      );
      const rows = srv.telemetry().filter(r => r.type === 'copy');
      L.ck(
        "each was saved on the server's check, in a hidden tab, with no failure",
        rows.length === 2 && rows.every(r => r.action === 'done' && r.hidden && r.serverCheck) && failed().length === 0,
        rows.map(r => ({
          item: (r.item || '').slice(-6),
          action: r.action,
          hidden: r.hidden,
          serverCheck: r.serverCheck
        }))
      );
    }
    L.ck("bob's tab stayed in the background throughout", (await look()).hidden === true);
    await Bhid.activate();
    const all = await watch(150000, s => s.e1 === 'done' && s.e2 === 'done');
    L.ck('once bob looks at the tab, both episodes are saved', !!all, all || (await look()));
    // what was saved really is the episode: its parts, read back, are a movie of the item's length
    const len = await Bhid.eval(async id => {
      const r = window.__WP_LC_TEST__.st.idx.copies[id];
      const rootd = await (await navigator.storage.getDirectory()).getDirectoryHandle('watchparty-copies'),
        d = await rootd.getDirectoryHandle(r.dir);
      const files = [];
      for (let i = 0; i < r.parts.length; i++)
        files.push(await (await d.getFileHandle('part-' + ('00' + i).slice(-3) + '.bin')).getFile());
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'metadata';
      const got = new Promise(res => {
        v.onloadedmetadata = () => res(v.duration);
        v.onerror = () => res('error ' + (v.error && v.error.code));
        setTimeout(() => res('no answer'), 15000);
      });
      v.src = URL.createObjectURL(new Blob(files, { type: 'video/mp4' }));
      return { secs: await got, want: r.runTicks / 1e7, bytes: r.bytes };
    }, next);
    L.ck(
      'the copy saved unseen plays as the whole episode',
      typeof len.secs === 'number' && Math.abs(len.secs - len.want) <= 5,
      len
    );
    L.note(
      'server log',
      srv.grep(/telemetry copy|copy slot freed/).map(l =>
        l
          .replace(/^(\S+) \S+ \S+ /, '$1 ')
          .replace(/ user=\S+/, '')
          .replace(/item=\S+ /, '')
          .slice(0, 190)
      )
    );
    bad = L.summary('copies_hidden_tab' + (nocache ? ' nocache' : ''));
  } catch (e) {
    console.error('ERROR', e);
  } finally {
    await brA.close();
    await brB.close();
    srv.stop();
  }
  process.exit(bad ? 1 : 0);
})();
