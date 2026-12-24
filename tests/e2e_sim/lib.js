// Simulations of what went wrong on real nights (first: 2026-11-08/09), against the REAL watchparty
// server, the REAL throwaway Jellyfin (tests/e2e_jellyfin/throwaway_jellyfin.sh, :18096) and plain
// headless Chrome with real tab visibility and, where asked, real autoplay rules (cdp.js) -- the two
// things the Playwright e2e tests can't have. A bad link is flaky.js. Not in run-tests.sh: .github/workflows/e2e.yml runs them. By hand:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh
//   node tests/e2e_sim/start_hidden_tab.js [solo]      a start with a viewer's second tab in the background
//   node tests/e2e_sim/hidden_next.js [off] [real]     the episode changing while a viewer is in another tab
//   node tests/e2e_sim/copies_hidden_tab.js [nocache]  episodes downloading ahead in a background tab
//   node tests/e2e_sim/downloads_bad_link.js [cuts|hangs|night] [conv|plain]
//   node tests/e2e_sim/socket_drops.js [late]          a viewer's room socket going quiet
//   node tests/e2e_sim/reload.js [real]                a viewer reloading the page (real: Chrome's autoplay rules)
//   node tests/e2e_sim/pure_popout.js [pop-first|pure-first|night]   pure call, the call's video tab closed
//   node tests/e2e_sim/camera_glide.js [float] [dir]   the call's cameras gliding to a new place (dir: pictures)
//   bash tests/e2e_sim/run.sh                          all of them, one after another (~30 min)
// Each prints ok/FAIL lines and exits 1 on a FAIL. WP_SIM_ROOT=<another checkout> runs that checkout's
// server and web files instead (git worktree add --detach /tmp/old <commit>, then `npm ci` in it: its pages
// are built with its own packages): how a failure is shown to exist before its fix. One at a time: two runs
// converting the same episode for the same account stop each other's conversion in Jellyfin.
const { spawn } = require('child_process');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const MAIN = path.join(__dirname, '..', '..');
const ROOT = process.env.WP_SIM_ROOT || MAIN; // whose server and web files run
// (a commit from before there was a build needs no packages)
if (fs.existsSync(path.join(ROOT, 'build-web.js')) && !fs.existsSync(path.join(ROOT, 'node_modules'))) {
  console.error('no packages to build the pages with: run npm ci in ' + ROOT);
  process.exit(1);
}
const { Browser, sleep } = require('./cdp');
const { PY, portsFree, buildWeb } = require('../toolchain');
const JF = 'http://127.0.0.1:18096';
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test'; // the throwaway's own test accounts
const AUTH = 'MediaBrowser Client="wp-sim", Device="approver", DeviceId="wp-sim-' + process.pid + '", Version="1.0"'; // (a device id has ONE token per user)
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's', ...a);
const results = [];
const ck = (n, c, info) => {
  log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  results.push([n, !!c]);
  return !!c;
};
const note = (n, info) => log('note ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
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
    await sleep(step || 300);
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
// episodes back to unwatched for both accounts, so "next episode" is E01 every run
async function clearPlayed(tokens) {
  for (const t of tokens) {
    const me = await jf('/Users/Me', t);
    const eps = (await jf('/Items?Recursive=true&IncludeItemTypes=Episode,Movie&userId=' + me.Id, t)).Items;
    for (const e of eps) {
      await fetch(JF + '/UserPlayedItems/' + e.Id + '?userId=' + me.Id, {
        method: 'DELETE',
        headers: { Authorization: AUTH + ', Token="' + t + '"' }
      }).catch(() => {});
      await fetch(JF + '/UserItems/' + e.Id + '/UserData?userId=' + me.Id, {
        method: 'POST',
        headers: { Authorization: AUTH + ', Token="' + t + '"', 'Content-Type': 'application/json' },
        body: JSON.stringify({ PlaybackPositionTicks: 0, Played: false })
      }).catch(() => {});
    }
  }
}
// the real server out of ROOT, on `port`; jfPublic = the address browsers use for Jellyfin; cfg = more
// settings for its config.json (e.g. { copyCacheGb: 0 })
async function startServer(port, jfPublic, cfg) {
  const root = ROOT;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-sim-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify(
      Object.assign(
        { jellyfinPublicUrl: jfPublic || JF, jellyfinServerUrl: JF, ffmpeg: '', emotePollMin: 1440 },
        cfg || {}
      )
    )
  );
  await portsFree(port);
  if (root !== MAIN) buildWeb(root);
  const proc = spawn(
    PY,
    [path.join(root, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', String(port)],
    {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  process.on('exit', () => proc.kill()); // a script that dies leaves no server to answer the next one
  const lines = [];
  const take = d =>
    String(d)
      .split('\n')
      .forEach(l => {
        if (l.trim()) lines.push(((Date.now() - t0) / 1000).toFixed(1) + 's ' + l);
      });
  proc.stderr.on('data', take);
  proc.stdout.on('data', take);
  const url = 'http://127.0.0.1:' + port;
  const up = await until(() => fetch(url + '/healthz').then(r => r.ok), 15000);
  if (!up) throw new Error('server did not start: ' + lines.slice(-5).join(' | '));
  return {
    url,
    dir,
    lines,
    grep: re => lines.filter(l => re.test(l) && !/"GET |"POST /.test(l)),
    stop: () => {
      try {
        proc.kill();
      } catch (e) {}
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (e) {}
    },
    telemetry: () => {
      try {
        return fs
          .readFileSync(path.join(dir, 'telemetry.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(l => JSON.parse(l));
      } catch (e) {
        return [];
      }
    }
  };
}
// a room's setting, on its open page (before 2026-11-24 they were the browser's: WP_SIM_ROOT on an old commit)
const setting = (tab, k, v) =>
  tab.eval(
    (a, b) => {
      const h = window.__wpHost;
      if (h && h.setPref) h.setPref(a, b);
      else localStorage.setItem(a, b);
    },
    k,
    v
  );
// the room page in `tab`, signed in by Quick Connect when it asks (a profile signed in once stays so)
async function openRoom(tab, token, url) {
  await tab.goto(url);
  // downloads alongside a stream are on by default (2026-11-14): off unless a sim turns them on
  // (a room's settings are its own: with wp_room_sets_at this far off, each seeds from the browser-wide ones)
  await tab.eval(() => {
    localStorage.setItem('wp_room_sets_at', '9e15');
    if (localStorage.getItem('wp_lc_stream_share') === null) localStorage.setItem('wp_lc_stream_share', 'off');
  });
  const got = await until(
    () =>
      tab.eval(() => {
        const s = document.getElementById('wp-signin'),
          c = document.getElementById('wp-code');
        if (!s) return null;
        if (c && /^\d{6}$/.test(c.textContent) && !s.hidden) return { code: c.textContent };
        const home = document.getElementById('wp-home');
        return s.hidden && (window.__wpRoom || (home && !home.hidden)) ? { in: true } : null;
      }),
    25000
  );
  if (!got) throw new Error('room page did not come up: ' + url);
  if (got.code) {
    await jf('/QuickConnect/Authorize?code=' + got.code, token, { method: 'POST' });
    if (!(await until(() => tab.eval(() => document.getElementById('wp-signin').hidden), 20000)))
      throw new Error('sign-in did not finish');
  }
}
const state = tab =>
  tab.eval(() => {
    const v = document.querySelector('#wp-video video'),
      g = id => {
        const e = document.getElementById(id);
        return e ? e.textContent : '';
      };
    const d = window.__wpRoom && window.__wpRoom._debug,
      tl = d && d.tl(),
      sent = d && d.sent ? d.sent() : null;
    return {
      t: v ? +v.currentTime.toFixed(2) : null,
      paused: v ? v.paused : null,
      rs: v ? v.readyState : null,
      hidden: document.hidden,
      status: g('wp-status'),
      msg: g('wp-msg'),
      src: v ? (v.currentSrc || '').slice(0, 5) : '',
      tl: tl ? { state: tl.state || tl.s, rev: tl.rev, waitingFor: tl.waitingFor } : null,
      sent: sent
    };
  });
const click = (tab, sel) =>
  tab.eval(s => {
    const e = document.querySelector(s);
    if (e) e.click();
    return !!e;
  }, sel);
function summary(name) {
  const bad = results.filter(r => !r[1]).map(r => r[0]);
  console.log(
    '\n== ' +
      name +
      ': ' +
      (bad.length ? bad.length + ' FAILED: ' + bad.join(' | ') : 'all ' + results.length + ' checks ok')
  );
  return bad.length;
}
module.exports = {
  MAIN,
  ROOT,
  JF,
  Browser,
  sleep,
  log,
  ck,
  note,
  until,
  jf,
  login,
  itemId,
  clearPlayed,
  startServer,
  openRoom,
  setting,
  state,
  click,
  summary,
  results
};
