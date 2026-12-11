// The relay probe, end to end (watchparty/call/relayprobe.py, web/call-relayprobe.js): the real
// server with the probe switched on, two real Chromes in a voice call through the real overlay,
// and the numbers the pages measured arriving in /admin's Calls data. The Node test runs the
// Worker's program against made-up sockets; this is the only check of the real Worker (made from
// a Blob on another origin's page), the real WebSocket and the ticket together.
// Manual, not in run-tests.sh (needs ports 8797/8810 free and about a minute).
// Usage (repo root): node tests/e2e_call/relayprobe_check.js
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const BASE = 'http://127.0.0.1:8797';
process.env.WP_E2E_PROBE = '1';
process.env.WP_E2E_TEL = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wp-probe-')), 'telemetry.jsonl');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const calls = () =>
  fetch(BASE + '/admin/calls.json', {
    headers: { Authorization: 'Basic ' + Buffer.from('admin:e2e').toString('base64') }
  }).then(r => r.json());
let fails = 0;
const ck = (name, ok, info) => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!ok) fails++;
};
const portTaken = port =>
  new Promise(res => {
    const c = require('net').connect(port, '127.0.0.1');
    c.on('connect', () => {
      c.destroy();
      res(true);
    });
    c.on('error', () => res(false));
  });
async function open(browser, user) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  await ctx.grantPermissions(['camera', 'microphone']);
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('wp_dock_hide', '0'); // (a headless mouse never moves: keep the dock up)
    } catch (e) {}
    // count the Workers this page starts and ends (the probe's is the only one on this page)
    const Real = Worker;
    window.Worker = function (url) {
      const w = new Real(url);
      window.__probeWorkers = (window.__probeWorkers || 0) + 1;
      const end = w.terminate.bind(w);
      w.terminate = function () {
        window.__probeEnded = (window.__probeEnded || 0) + 1;
        return end();
      };
      return w;
    };
  });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log(user, 'pageerror', e.message));
  await p.goto('http://127.0.0.1:8810/?u=' + encodeURIComponent(user));
  await p.waitForSelector('.wp-btn', { timeout: 15000 });
  await p.click('.wp-btn');
  await p.waitForFunction(
    () => {
      const b = document.querySelector('[data-wp="callbtn"]');
      return b && !b.hidden;
    },
    null,
    { timeout: 15000 }
  );
  return p;
}
(async () => {
  for (const port of [8797, 8810])
    if (await portTaken(port)) {
      console.error(`port ${port} is in use (a leftover e2e server? lsof -nP -iTCP:${port})`);
      process.exit(2);
    }
  const srv = spawn(PY, [path.join(__dirname, 'servers.py')], { stdio: 'ignore' });
  const shells = spawn(PY, [path.join(__dirname, 'servers.py'), 'shells'], { stdio: 'ignore' });
  await sleep(2000);
  const flags = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'];
  const browsers = [await chromium.launch({ channel: 'chrome', args: flags })];
  browsers.push(await chromium.launch({ channel: 'chrome', args: flags }));
  try {
    const A = await open(browsers[0], 'Alice'),
      B = await open(browsers[1], 'Bob');
    for (const p of [A, B]) {
      await p.click('[data-wp="callbtn"]');
      await p.click('[data-wp="callbtnvoice"]');
    }
    await A.waitForFunction(
      () => {
        const s = window.__wpCall && window.__wpCall.snapshot();
        return s && Object.values(s.peers).some(x => x.state === 'connected');
      },
      null,
      { timeout: 20000 }
    );
    ck('the two are in a call', true);
    await sleep(3000);
    for (const [name, p] of [
      ['Alice', A],
      ['Bob', B]
    ]) {
      const st = await p.evaluate(() => ({
        part: !!(window.__wpCallApp && window.__wpCallApp.parts && window.__wpCallApp.parts.relayprobe),
        workers: window.__probeWorkers || 0
      }));
      ck(name + "'s page loaded the probe and started its Worker", st.part && st.workers === 1, st);
    }
    // each page reports a pair's stats 30 s after its first sample, and asks the probe then
    let rows = [];
    for (let i = 0; i < 50 && rows.length < 2; i++) {
      await sleep(1000);
      const live = (await calls()).live || [];
      rows = (live[0] ? live[0].pairs : []).filter(r => typeof r.relayN === 'number');
    }
    ck("both callers' rows carry the probe's numbers", rows.length === 2, rows.length);
    for (const r of rows) {
      const got = {
        n: r.relayN,
        p50: r.relayP50,
        p99: r.relayP99,
        max: r.relayMax,
        gap: r.relayGapMs,
        late: r.relayLate,
        lost: r.relayLost,
        reopens: r.relayReopens
      };
      // ~30 s at 50 a second; loopback: a round trip of a few ms, no gap, nothing lost
      ck(r.user + ': about 30 s of packets came back', r.relayN > 1000 && r.relayN <= 1600, got);
      ck(r.user + ': round trips are loopback-quick', r.relayP50 <= 20 && r.relayP99 <= 250, got);
      ck(r.user + ': nothing lost, no reopen', r.relayLost === 0 && r.relayReopens === 0, got);
      ck(r.user + ': the direct call rides the same row', typeof r.rttMs === 'number' && !!r.cand, {
        rttMs: r.rttMs,
        cand: r.cand
      });
    }
    // leaving the call ends the probe
    await A.evaluate(() => window.__wpCall.leave('test'));
    await sleep(500);
    const after = await A.evaluate(() => [window.__wpCall.inCall(), window.__probeEnded || 0]);
    ck('leaving the call ends the Worker', after[0] === false && after[1] === 1, after);
    const tel = fs.existsSync(process.env.WP_E2E_TEL) ? fs.readFileSync(process.env.WP_E2E_TEL, 'utf8') : '';
    ck('the numbers are in telemetry.jsonl too', /"relayP50":/.test(tel));
  } catch (e) {
    ck('ran to the end', false, String(e && e.message).split('\n')[0]);
  } finally {
    for (const b of browsers) await b.close().catch(() => {});
    srv.kill();
    shells.kill();
  }
  console.log(fails ? fails + ' FAILED' : 'relay probe: all ok');
  process.exit(fails ? 1 : 0);
})();
