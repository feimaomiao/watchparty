// End-to-end: the overlay puts a page back into its SyncPlay group after Jellyfin drops it
// (2026-10-10 23:22: a ~90 s network blip took bob out of the group and nothing put them
// back). REAL jellyfin-web and REAL Jellyfin 10.11 (the throwaway server from
// throwaway_jellyfin.sh) with the REAL overlay, injected the way production's JavaScript
// Injector does it, and the real watchparty app (../e2e_call/servers.py) taking its telemetry.
// Two headless Chromes are signed in as wp-alice (A) and wp-bob (B). B reaches Jellyfin through
// a TCP proxy on :18097 that the test cuts and restores: to both ends that is a network blip.
//   1. a blip with nothing changing in the queue (tonight's case)   2. the group moves to the
//   next item while B is out   2b. a 90 s stall: bytes stop both ways, nothing closes (measured
//   2026-10-11: Jellyfin keeps such a member, so no rejoin, and B is back in sync after ~50 s of
//   jellyfin-web's own recovery)   2c. the same stall with B's Buffering POST lost: the overlay's
//   drift resync puts B back in step   3. B reloads   4. B leaves on purpose: it must stay out
// Manual, not in run-tests.sh (needs the throwaway server and ~7 min).
// Usage (repo root), on the laptop's own docker:  export WP_SPTEST_DIR=/tmp/wp-sptest WP_SPTEST_PLATFORM=linux/arm64
//   bash tests/e2e_syncplay/throwaway_jellyfin.sh;  node tests/e2e_syncplay/rejoin.js
//   afterwards: bash tests/e2e_syncplay/throwaway_jellyfin.sh down
// or on server's:  scp tests/e2e_syncplay/throwaway_jellyfin.sh user@server:wp-sptest.sh
//   ssh user@server bash wp-sptest.sh;  ssh -N -L 18096:127.0.0.1:18096 user@server &
//   node tests/e2e_syncplay/rejoin.js;     afterwards: ssh user@server bash wp-sptest.sh down
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const JF = 'http://127.0.0.1:18096',
  JFB = 'http://127.0.0.1:18097',
  WP = 'http://127.0.0.1:8797';
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test';
const TEL = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wp-rejoin-')), 'telemetry.jsonl');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's', ...a);
const fails = [];
const pageErrors = new Map();
const ck = (n, c, info) => {
  log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails.push(n);
};

// B's network: a TCP proxy that can drop every connection it carries and refuse new ones (cut),
// or stop passing bytes either way while every connection stays open (stall): what a network
// outage looks like when nothing gets to send a reset, and a FIN waits in the queue with the rest
function cuttableProxy(port, target) {
  const pairs = new Set();
  let up = true,
    stalled = false;
  const flow = (p, on) => {
    if (on) {
      p.c.pipe(p.t);
      p.t.pipe(p.c);
    } else {
      p.c.unpipe(p.t);
      p.t.unpipe(p.c);
      p.c.pause();
      p.t.pause();
    }
  };
  const srv = net.createServer(c => {
    if (!up) {
      c.destroy();
      return;
    }
    const p = { c, t: net.connect(target, '127.0.0.1') };
    pairs.add(p);
    const end = () => {
      pairs.delete(p);
      p.c.destroy();
      p.t.destroy();
    };
    c.on('error', end);
    p.t.on('error', end);
    c.on('close', end);
    p.t.on('close', end);
    flow(p, !stalled);
  });
  srv.listen(port, '127.0.0.1');
  return {
    cut() {
      up = false;
      for (const p of pairs) {
        p.c.destroy();
        p.t.destroy();
      }
      pairs.clear();
    },
    restore() {
      up = true;
    },
    stall() {
      stalled = true;
      for (const p of pairs) flow(p, false);
    },
    unstall() {
      stalled = false;
      for (const p of pairs) flow(p, true);
    },
    close() {
      srv.close();
    }
  };
}

async function signIn(user, deviceId) {
  const r = await fetch(JF + '/Users/AuthenticateByName', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `MediaBrowser Client="Jellyfin Web", Device="Chrome", DeviceId="${deviceId}", Version="10.11.11"`
    },
    body: JSON.stringify({ Username: user, Pw: PW })
  });
  if (!r.ok) throw new Error('sign-in ' + user + ': HTTP ' + r.status);
  const j = await r.json();
  return { token: j.AccessToken, userId: j.User.Id, serverId: j.ServerId };
}

async function openPage(browser, origin, auth, deviceId, name) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 700 } });
  await ctx.addInitScript(
    ({ origin, auth, deviceId, wp }) => {
      try {
        localStorage.setItem('_deviceId2', deviceId);
        localStorage.setItem(
          'jellyfin_credentials',
          JSON.stringify({
            Servers: [
              {
                ManualAddress: origin,
                LocalAddress: origin,
                Id: auth.serverId,
                Name: 'wp-sptest',
                AccessToken: auth.token,
                UserId: auth.userId,
                DateLastAccessed: Date.now(),
                LastConnectionMode: 2
              }
            ]
          })
        );
        localStorage.setItem('wp_dock_hide', '0');
      } catch (e) {}
      // every SyncPlay frame this page's jellyfin-web gets: the test reads the queue from them
      window.__spFrames = [];
      const hook = setInterval(() => {
        if (!window.ApiClient || !window.Events) return;
        clearInterval(hook);
        window.Events.on(window.ApiClient, 'message', (e, m) => {
          if (m && /^SyncPlay/.test(m.MessageType || '')) window.__spFrames.push(m);
        });
      }, 20);
      // production: the JavaScript Injector plugin adds the overlay's script tag at page load
      window.__WATCHPARTY_BASE = wp;
      const add = () => {
        const s = document.createElement('script');
        s.src = wp + '/chat-overlay.js';
        document.head.appendChild(s);
      };
      if (document.head) add();
      else document.addEventListener('DOMContentLoaded', add);
    },
    { origin, auth, deviceId, wp: WP }
  );
  const p = await ctx.newPage();
  // jellyfin-web's own fetches fail by the dozen while B is cut off: counted, listed at the end
  p.on('pageerror', e => {
    const k = name + ': ' + e.message;
    pageErrors.set(k, (pageErrors.get(k) || 0) + 1);
  });
  await p.goto(origin + '/web/#/home');
  await p.waitForFunction(
    () =>
      window.ApiClient &&
      ApiClient.isWebSocketOpen &&
      ApiClient.isWebSocketOpen() &&
      window.__WATCHPARTY_TEST__ &&
      window.__WATCHPARTY_TEST__.state,
    null,
    { timeout: 45000 }
  );
  return p;
}

// the movie <video> (not the overlay's), as the page sees it
const movie = p =>
  p
    .evaluate(() => {
      const v = Array.prototype.find.call(document.querySelectorAll('video'), x => !x.closest('.wp-panel, .wp-float'));
      return v ? { t: v.currentTime, paused: v.paused, src: v.currentSrc || '', rs: v.readyState } : null;
    })
    .catch(() => null);
const rj = p =>
  p
    .evaluate(() => {
      const r = window.__WATCHPARTY_TEST__.state.rj;
      return r ? r.step + '/' + (r.plan || '-') : null;
    })
    .catch(() => 'n/a');
const groups = p => p.evaluate(() => ApiClient.getJSON(ApiClient.getUrl('SyncPlay/List'))).catch(() => null);
async function members(p) {
  const g = await groups(p);
  return g && g[0] ? { state: g[0].State, who: g[0].Participants.slice().sort() } : null;
}
async function waitFor(what, fn, ms, every = 500) {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) {
    v = await fn();
    if (v) return v;
    await sleep(every);
  }
  log('timed out waiting for ' + what);
  return v;
}
// both movies on the same item, playing, within 1.5 s of each other
async function inSync(A, B, itemId) {
  const [a, b] = await Promise.all([movie(A), movie(B)]);
  const ok =
    !!a &&
    !!b &&
    !a.paused &&
    !b.paused &&
    Math.abs(a.t - b.t) < 1.5 &&
    (!itemId || (a.src.indexOf(itemId) !== -1 && b.src.indexOf(itemId) !== -1));
  return ok ? { a: +a.t.toFixed(2), b: +b.t.toFixed(2) } : null;
}
const syncplayRows = () => {
  try {
    return fs
      .readFileSync(TEL, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse)
      .filter(r => r.type === 'syncplay');
  } catch (e) {
    return [];
  }
};
const portTaken = port =>
  new Promise(res => {
    const c = net.connect(port, '127.0.0.1');
    c.on('connect', () => {
      c.destroy();
      res(true);
    });
    c.on('error', () => res(false));
  });

(async () => {
  if (!(await portTaken(18096))) {
    console.error('no Jellyfin on :18096 (start throwaway_jellyfin.sh and the ssh tunnel)');
    process.exit(2);
  }
  for (const port of [8797, 18097])
    if (await portTaken(port)) {
      console.error(`port ${port} is in use`);
      process.exit(2);
    }
  const srv = spawn(PY, [path.join(ROOT, 'tests', 'e2e_call', 'servers.py')], {
    stdio: 'ignore',
    env: Object.assign({}, process.env, { WP_E2E_TEL: TEL })
  });
  const px = cuttableProxy(18097, 18096);
  await sleep(1500);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio']
  });
  try {
    const devA = 'wp-e2e-alice-' + Date.now(),
      devB = 'wp-e2e-bob-' + Date.now();
    const [authA, authB] = [await signIn('wp-alice', devA), await signIn('wp-bob', devB)];
    const items = await (
      await fetch(JF + '/Items?Recursive=true&IncludeItemTypes=Movie&SortBy=SortName', {
        headers: { 'X-Emby-Token': authA.token }
      })
    ).json();
    const [idA, idB] = items.Items.map(i => i.Id);
    const A = await openPage(browser, JF, authA, devA, 'A'),
      B = await openPage(browser, JFB, authB, devB, 'B');
    log('both pages signed in and hooked');

    // ---- a group, both in it, playing movie A ----
    await A.evaluate(() => ApiClient.createSyncPlayGroup({ GroupName: 'wp-e2e' }));
    const gid = await waitFor('A in a group', () => A.evaluate(() => window.__WATCHPARTY_TEST__.state.spGroup), 15000);
    await B.evaluate(g => ApiClient.joinSyncPlayGroup({ GroupId: g }), gid);
    await waitFor('B in the group', () => B.evaluate(() => window.__WATCHPARTY_TEST__.state.spGroup), 15000);
    await A.evaluate(
      ids => ApiClient.requestSyncPlaySetNewQueue({ PlayingQueue: ids, PlayingItemPosition: 0, StartPositionTicks: 0 }),
      [idA, idB]
    );
    const s0 = await waitFor(
      'both playing movie A in sync',
      async () => {
        const s = await inSync(A, B, idA);
        return s && s.a > 5 ? s : null;
      },
      60000
    );
    ck('setup: both play movie A in sync', !!s0, s0 || { a: await movie(A), b: await movie(B), rjB: await rj(B) });
    ck(
      'setup: the group is Playing with both',
      JSON.stringify(await members(A)) === JSON.stringify({ state: 'Playing', who: ['wp-alice', 'wp-bob'] }),
      await members(A)
    );

    // ---- 1. a 25 s blip, nothing changes in the queue ----
    px.cut();
    log('B cut off');
    const out1 = await waitFor(
      'Jellyfin drops B',
      async () => {
        const m = await members(A);
        return m && m.who.indexOf('wp-bob') === -1 ? m : null;
      },
      20000
    );
    ck('1 Jellyfin dropped B from the group when its socket died', !!out1, out1);
    await sleep(5000);
    ck('1 B is reopening its socket', /^socket\//.test((await rj(B)) || ''), await rj(B));
    await sleep(15000);
    px.restore();
    log('B back on the network');
    const back1 = await waitFor(
      'B back in the group',
      async () => {
        const m = await members(A);
        return m && m.who.indexOf('wp-bob') !== -1 ? m : null;
      },
      45000
    );
    ck('1 B is back in the group', !!back1, back1);
    await waitFor('B rejoin settled', async () => (await rj(B)) === null, 60000);
    const s1 = await waitFor('in sync again', () => inSync(A, B, idA), 45000);
    ck('1 both play movie A in sync again', !!s1, s1);
    let rows = syncplayRows();
    ck(
      '1 B reported a synced rejoin',
      rows.length === 1 && rows[0].action === 'synced' && rows[0].user === 'wp-bob',
      rows
    );
    ck(
      '1 the group is Playing with both',
      JSON.stringify(await members(A)) === JSON.stringify({ state: 'Playing', who: ['wp-alice', 'wp-bob'] }),
      await members(A)
    );

    // ---- 2. the group moves to movie B while B is out ----
    px.cut();
    log('B cut off');
    await waitFor(
      'Jellyfin drops B',
      async () => {
        const m = await members(A);
        return m && m.who.indexOf('wp-bob') === -1 ? m : null;
      },
      20000
    );
    const cur = await A.evaluate(() => {
      const q = window.__spFrames
        .filter(m => m.MessageType === 'SyncPlayGroupUpdate' && m.Data.Type === 'PlayQueue')
        .pop().Data.Data;
      return q.Playlist[q.PlayingItemIndex].PlaylistItemId;
    });
    await A.evaluate(id => ApiClient.requestSyncPlayNextItem({ PlaylistItemId: id }), cur);
    const aOnB = await waitFor(
      'A plays movie B',
      async () => {
        const a = await movie(A);
        return a && a.src.indexOf(idB) !== -1 && a.t > 2 && !a.paused ? a : null;
      },
      60000
    );
    ck('2 A moved on to movie B', !!aOnB);
    await sleep(5000);
    px.restore();
    log('B back on the network');
    await waitFor(
      'B back in the group',
      async () => {
        const m = await members(A);
        return m && m.who.indexOf('wp-bob') !== -1 ? m : null;
      },
      45000
    );
    await waitFor('B rejoin settled', async () => (await rj(B)) === null, 75000);
    const s2 = await waitFor('in sync on movie B', () => inSync(A, B, idB), 60000);
    ck('2 both play movie B in sync', !!s2, s2);
    rows = syncplayRows();
    ck('2 B reported a synced rejoin', rows.length === 2 && rows[1].action === 'synced', rows.slice(1));

    // ---- 2b. a 90 s stall (tonight's outage was ~100 s of silence, not a reset) ----
    px.stall();
    log('B stalled');
    const tStall = Date.now();
    const out2b = await waitFor(
      'Jellyfin drops B during the stall',
      async () => {
        const m = await members(A);
        return m && m.who.indexOf('wp-bob') === -1 ? m : null;
      },
      88000,
      1000
    );
    log('Jellyfin dropped B after', out2b ? ((Date.now() - tStall) / 1000).toFixed(0) + ' s' : 'never (within 88 s)');
    await sleep(Math.max(0, 90000 - (Date.now() - tStall)));
    log('B rj during the stall:', await rj(B));
    px.unstall();
    log('B unstalled');
    const tBack = Date.now();
    const back2b = await waitFor(
      'B back in the group',
      async () => {
        const m = await members(A);
        return m && m.who.indexOf('wp-bob') !== -1 ? m : null;
      },
      60000
    );
    const s2b = await waitFor('in sync after the stall', () => inSync(A, B, idB), 60000);
    const took = ((Date.now() - tBack) / 1000).toFixed(1);
    ck('2b after a 90 s stall B is back in the group and in sync', !!back2b && !!s2b, {
      s2b,
      secondsAfterTheNetwork: took
    });
    await waitFor('B rejoin settled', async () => (await rj(B)) === null, 60000);
    rows = syncplayRows();
    log('2b telemetry', JSON.stringify(rows.slice(2)), '(a resync row here = the Buffering was lost by accident)');

    // ---- 2c. the same stall, and B's one Buffering POST is lost (11-01: ERR_NETWORK_CHANGED mid-outage) ----
    // Jellyfin never hears B ran dry: the group stays Playing and B plays on behind. The overlay's
    // drift resync tells the server what it missed (Buffering + Ready at B's position).
    const n2c = rows.length;
    await B.route('**/SyncPlay/Buffering*', r => r.abort('internetdisconnected'));
    px.stall();
    log('B stalled, its Buffering blocked');
    await sleep(90000);
    px.unstall();
    await sleep(3000);
    await B.unroute('**/SyncPlay/Buffering*');
    const tBack2c = Date.now();
    const off2c = await (async () => {
      const [a, b] = await Promise.all([movie(A), movie(B)]);
      return a && b ? +(a.t - b.t).toFixed(1) : null;
    })();
    log('2c B behind A by', off2c, 's; group', JSON.stringify(await members(A)));
    const s2c = await waitFor('in sync after the lost Buffering', () => inSync(A, B, idB), 120000);
    ck('2c after a lost Buffering B is back in sync', !!s2c, {
      s2c,
      behindAtTheNetwork: off2c,
      seconds: ((Date.now() - tBack2c) / 1000).toFixed(1)
    });
    rows = syncplayRows();
    const r2c = rows.slice(n2c).filter(r => r.action === 'resync');
    // (B's buffer may outlast the stall: then it never fell behind and there was nothing to fix)
    ck(
      '2c B resynced itself once (telemetry), only if it had fallen behind',
      off2c !== null && off2c > 8
        ? r2c.length === 1 && r2c[0].user === 'wp-bob' && r2c[0].reason === 'behind'
        : r2c.length === 0,
      { off2c, rows: rows.slice(n2c) }
    );

    // ---- 3. B reloads: Jellyfin drops it, the reloaded page rejoins ----
    await B.reload();
    log('B reloaded');
    await B.waitForFunction(
      () => window.ApiClient && window.__WATCHPARTY_TEST__ && window.__WATCHPARTY_TEST__.state,
      null,
      { timeout: 45000 }
    );
    await waitFor(
      'B back in the group',
      async () => {
        const m = await members(A);
        return m && m.who.indexOf('wp-bob') !== -1 && m.state === 'Playing' ? m : null;
      },
      60000
    );
    const s3 = await waitFor('in sync on movie B after the reload', () => inSync(A, B, idB), 75000);
    ck('3 after a reload both play movie B in sync', !!s3, s3);
    await waitFor('B rejoin settled', async () => (await rj(B)) === null, 60000);
    rows = syncplayRows();
    const r3 = rows[rows.length - 1];
    ck(
      '3 B reported a synced rejoin after the reload',
      !!r3 && r3.action === 'synced' && /^reload\//.test(r3.reason),
      rows.slice(2)
    );
    const n3 = rows.length;

    // ---- 4. B leaves on purpose, then blips: it stays out ----
    await B.evaluate(() => ApiClient.leaveSyncPlayGroup());
    await waitFor(
      'B out of the group',
      async () => {
        const m = await members(A);
        return m && m.who.indexOf('wp-bob') === -1 ? m : null;
      },
      20000
    );
    px.cut();
    await sleep(5000);
    px.restore();
    await sleep(25000);
    const m4 = await members(A);
    ck('4 a deliberate leave is not undone', !!m4 && m4.who.indexOf('wp-bob') === -1 && (await rj(B)) === null, {
      m4,
      rj: await rj(B)
    });
    rows = syncplayRows();
    ck('4 no rejoin reported', rows.length === n3, rows.slice(n3));
    log('telemetry', JSON.stringify(rows));
  } catch (e) {
    fails.push('crashed: ' + e.message);
    console.error(e);
  } finally {
    await browser.close().catch(() => {});
    px.close();
    srv.kill();
  }
  for (const [k, n] of pageErrors) log('page error x' + n + ' ' + k);
  console.log(fails.length ? 'REJOIN E2E FAILED: ' + fails.join('; ') : 'REJOIN E2E PASSED');
  process.exit(fails.length ? 1 : 0);
})();
