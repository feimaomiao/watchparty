// Local end-to-end for the voice/video call — the one check that runs the REAL server, overlay,
// call.js and UI together (every harness stubs one side). 2x Chrome + 1x WebKit (Safari stand-in),
// fake camera/mic; clicks the real Call + camera buttons, then kills and restarts the server
// mid-call. Manual, not in run-tests.sh (needs ports 8797/8810 free and ~40 s).
// Usage (repo root): node tests/e2e_call/e2e_call.js [screenshot-dir]
//   needs: npm install; npx playwright install webkit (else WebKit is skipped, loudly).
const { chromium, webkit } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const PY = require('fs').existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const SRV = [PY, [path.join(__dirname, 'servers.py')]];
const OUT = process.argv[2] || require('os').tmpdir();
let shells;
const BASE = 'http://127.0.0.1:8797';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let srv;
function startServer() { srv = spawn(SRV[0], SRV[1], { stdio: 'ignore' }); return sleep(1500); }
function startShells() { shells = spawn(PY, [path.join(__dirname, 'servers.py'), 'shells'], { stdio: 'ignore' }); return sleep(1200); }
async function open(browser, user, i) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  try { await ctx.grantPermissions(['camera', 'microphone']); } catch (e) {}
  // WebKit has no --mute-audio: mute every media element as it starts playing (call audio included)
  await ctx.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { this.muted = true; return play.apply(this, arguments); };
  });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log(user, 'pageerror', e.message));
  await p.goto('http://127.0.0.1:8810/?u=' + encodeURIComponent(user));
  await p.waitForFunction(() => { const b = document.querySelector('.wp-btn'); return !!b; }, null, { timeout: 15000 });
  await p.click('.wp-btn');                        // open the chat panel
  await p.waitForFunction(() => { const b = document.querySelector('[data-wp="callbtn"]'); return b && !b.hidden; }, null, { timeout: 15000 });
  return p;
}
const btnState = p => p.$eval('[data-wp="callbtn"]', b => b.dataset.state + ' "' + b.textContent + '"');
const tiles = p => p.$$eval('.wp-tile:not(.wp-tile--self) video', vs => vs.map(v => ({ w: v.videoWidth, t: +v.currentTime.toFixed(1) })));
const peers = p => p.evaluate(() => { const s = window.__wpCall && __wpCall.snapshot(); return s ? Object.values(s.peers).map(x => x.state + (x.hasVideo ? '+v' : '')) : null; });
let fails = [];
const ck = (n, c, info) => { console.log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : '')); if (!c) fails.push(n); };
(async () => {
  await startServer(); await startShells();
  // --mute-audio: the fake mic beeps, and the call plays it out loud otherwise (output only; stats still flow)
  const flags = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'];
  const cr = await chromium.launch({ channel: 'chrome', args: flags });
  let wk = null; try { wk = await webkit.launch(); } catch (e) { console.log('webkit unavailable:', e.message.split('\n')[0]); }
  const A = await open(cr, 'Alice', 0), B = await open(cr, 'Bob', 1);
  const C = wk ? await open(wk, 'Cara', 2) : null;
  if (!wk) { console.log('SKIP WebKit (npx playwright install webkit) — running with 2 peers'); }
  const all = [A, B].concat(C ? [C] : []), n = all.length;
  ck('idle button', (await btnState(B)).startsWith('idle'), await btnState(B));
  await A.click('[data-wp="callbtn"]');
  await B.waitForFunction(() => document.querySelector('[data-wp="callbtn"]').dataset.state === 'live', null, { timeout: 10000 }).catch(() => {});
  ck('B sees the live call silently (colored button)', (await btnState(B)).startsWith('live'), await btnState(B));
  await B.click('[data-wp="callbtn"]');
  if (C) await C.click('[data-wp="callbtn"]');
  await sleep(1500);
  for (const p of all) await p.click('[data-wp="callcam"]');
  const want = n - 1;
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) { await sleep(500); const t = await Promise.all(all.map(tiles)); ok = t.every(x => x.length === want && x.every(v => v.w > 0)); }
  const t1 = await Promise.all(all.map(tiles));
  ck(`every page shows ${want} live remote camera tiles (videoWidth>0)`, ok, t1);
  ck('peers connected with video', (await Promise.all(all.map(peers))).every(x => x && x.length === want && x.every(s => s === 'connected+v')), await Promise.all(all.map(peers)));
  const selfTop = await A.evaluate(() => { const s = document.querySelector('[data-wp="callself"]'); const r = s.getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === s; });
  ck('self-view inset visible on top of the tiles', selfTop);
  ck('button says In call', (await btnState(A)) === 'in "In call"', await btnState(A));
  // server restart mid-call
  srv.kill('SIGKILL'); await sleep(3000); await startServer();   // same port, all state gone
  await sleep(12000);                                  // overlay backoff reconnect + call-join resume
  const t2 = await Promise.all(all.map(tiles));
  ck('tiles still live after a server restart', t2.every((x, i) => x.length === want && x.every((v, j) => v.w > 0 && v.t > t1[i][j].t)), t2);
  ck('button back to In call after restart', (await btnState(B)) === 'in "In call"', await btnState(B));
  ck('no duplicate peers after restart', (await Promise.all(all.map(peers))).every(x => x.length === want), await Promise.all(all.map(peers)));
  await A.screenshot({ path: path.join(OUT, 'e2e-A.png') });
  if (C) await C.screenshot({ path: path.join(OUT, 'e2e-C-webkit.png') });
  await cr.close(); if (wk) await wk.close(); srv.kill(); shells.kill();
  console.log(fails.length ? 'E2E FAIL: ' + fails.join('; ') : 'E2E OK');
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('ERR', e.message); try { srv.kill(); shells.kill(); } catch (x) {} process.exit(1); });
