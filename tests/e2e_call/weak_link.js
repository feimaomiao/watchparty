// What a caller's tile says while the other side's video is stuck, with the real server, overlay and
// call.js in two Chromes. "Stuck" is their whole Chrome stopped (SIGSTOP) and let go again (SIGCONT): no
// frame, no sound and no answer comes, as with a link that hangs.
//   1. a short one: the tile says nothing is coming through and for how long (it showed a frozen picture
//      and no word before 2026-12-16), never that the camera was paused on purpose, then it clears
//   2. a longer one: it says the connection is lost and when a fresh one is tried; the call comes back
//   3. the server's log has how long the short one was
// Not in run-tests.sh: .github/workflows/e2e.yml runs it (~1 min; not on Windows). Usage: node tests/e2e_call/weak_link.js
// (WP_SHOT=dir: a screenshot of the short one)
const { chromium } = require('../toolchain').playwright;
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { PY, CHROME, portsFree } = require('../toolchain');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TEL = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'wp-weak-')), 'telemetry.jsonl');
process.env.WP_E2E_TEL = TEL;
const fails = [];
const ck = (n, c, info) => {
  console.log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails.push(n);
};
// a process and everything it started (Chrome's renderer, GPU and network processes)
function family(pid) {
  let kids = [];
  try {
    kids = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  } catch (e) {} // (none)
  return [pid].concat(...kids.map(k => family(+k)));
}
async function open(browser, user) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  await ctx.grantPermissions(['camera', 'microphone']);
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('wp_dock_hide', '0');
    } catch (e) {}
  });
  const p = await ctx.newPage();
  await p.goto('http://127.0.0.1:8810/?u=' + user);
  await p.waitForSelector('.wp-btn', { timeout: 15000 });
  await p.click('.wp-btn');
  await p.waitForSelector('[data-wp="callbtn"]:not([hidden])', { timeout: 15000 });
  await p.click('[data-wp="callbtn"]');
  await p.click('[data-wp="callbtnvoice"]');
  await sleep(1500);
  await p.click('[data-wp="callcam"]');
  return p;
}
const look = p =>
  p.evaluate(() => {
    const n = document.querySelector('.wp-tile:not(.wp-tile--self) .wp-tile-note');
    const s = Object.values(window.__wpCall.snapshot().peers)[0];
    return { note: n ? n.textContent : null, state: s && s.state, video: !!(s && s.hasVideo), still: s && s.stillMs };
  });
async function watch(p, ms, until) {
  const seen = [],
    t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const l = await look(p),
      k = l.state + (l.video ? '+v' : '') + ' ' + JSON.stringify(l.note);
    if (k !== seen[seen.length - 1]) seen.push(k);
    if (until && until(l)) return { seen, done: true, ms: Date.now() - t0 };
    await sleep(150);
  }
  return { seen, done: false };
}
const live = l => l.state === 'connected' && l.video && l.note === '' && l.still < 1500;
(async () => {
  if (process.platform === 'win32') {
    console.error('weak_link.js: Windows has no SIGSTOP to hang a Chrome with. Run it on Linux or macOS.');
    process.exit(2);
  }
  await portsFree(8797, 8810);
  const srv = spawn(PY, [path.join(__dirname, 'servers.py')], { stdio: 'ignore' });
  const shells = spawn(PY, [path.join(__dirname, 'servers.py'), 'shells'], { stdio: 'ignore' });
  await sleep(2000);
  const opt = {
    executablePath: CHROME,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio']
  };
  const cr = await chromium.launch(opt);
  const other = await chromium.launchServer(opt);
  const cr2 = await chromium.connect(other.wsEndpoint());
  let pids = [];
  const signal = s =>
    pids.forEach(pid => {
      try {
        process.kill(pid, s);
      } catch (e) {}
    });
  try {
    const A = await open(cr, 'Alice');
    await open(cr2, 'Bob');
    ck('both cameras on', (await watch(A, 20000, live)).done, await look(A));
    await sleep(4000);

    pids = family(other.process().pid);
    signal('SIGSTOP');
    // Until the note is there: call.js looks once a second whether it has been still for 3 s, so the note
    // comes 3 to 5 s after the stop. (Not much longer: the connection counts as lost soon after.)
    const nothing = /Nothing is coming through. Waiting… \d+ s/;
    let w = await watch(A, 7000, l => nothing.test(l.note));
    if (process.env.WP_SHOT) await A.screenshot({ path: path.join(process.env.WP_SHOT, 'weak-link.png') });
    signal('SIGCONT');
    console.log('     short:', JSON.stringify(w.seen));
    ck(
      '1 the tile says nothing comes through, and for how long',
      w.seen.some(s => nothing.test(s))
    );
    ck('1 never that the camera was paused', !w.seen.some(s => /paused/.test(s)));
    w = await watch(A, 20000, live);
    ck('1 over: the note goes', w.done, w);
    await sleep(3000);

    signal('SIGSTOP');
    // (Chrome gives the link up after 6 to 9 s, and the note counts down to a fresh try 3 s after that)
    const lost = /Connection lost. Reconnecting… A fresh try in \d+ s|They lost the connection/;
    w = await watch(A, 20000, l => lost.test(l.note));
    signal('SIGCONT');
    console.log('     long: ', JSON.stringify(w.seen));
    ck(
      '2 it says the connection is lost and when a fresh one is tried',
      w.seen.some(s => lost.test(s))
    );
    w = await watch(A, 45000, live);
    ck('2 the call comes back by itself', w.done, w);

    const rows = fs
      .readFileSync(TEL, 'utf8')
      .split('\n')
      .filter(l => /"still"/.test(l));
    ck(
      '3 the telemetry has how long it was',
      rows.some(l => /Bob \d+\.\d s, sound too/.test(l)),
      rows
    );
  } finally {
    signal('SIGCONT');
    await cr.close();
    await other.close();
    srv.kill();
    shells.kill();
  }
  console.log(fails.length ? 'FAILED: ' + fails.join('; ') : 'ALL OK');
  process.exit(fails.length ? 1 : 0);
})().catch(e => {
  console.error(e);
  process.exit(1);
});
