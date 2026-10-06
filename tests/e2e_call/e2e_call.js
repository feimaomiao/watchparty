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
// call telemetry lands here and survives the mid-call server restart (servers.py reads it)
process.env.WP_E2E_TEL = path.join(require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'wp-e2e-')), 'telemetry.jsonl');
const calls = () => fetch(BASE + '/admin/calls.json', { headers: { Authorization: 'Basic ' + Buffer.from('admin:e2e').toString('base64') } }).then(r => r.json());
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
    // the dock auto-hides 3 s after the mouse stops (977bffe) and a headless mouse never moves:
    // "never hide" keeps the Call/camera buttons clickable
    try { localStorage.setItem('wp_dock_hide', '0'); } catch (e) {}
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
  await A.click('[data-wp="callbtn"]'); await A.click('[data-wp="callbtnvoice"]');   // Call -> Voice only
  await B.waitForFunction(() => document.querySelector('[data-wp="callbtn"]').dataset.state === 'live', null, { timeout: 10000 }).catch(() => {});
  ck('B sees the live call silently (colored button)', (await btnState(B)).startsWith('live'), await btnState(B));
  await B.click('[data-wp="callbtn"]'); await B.click('[data-wp="callbtnvoice"]');
  if (C) { await C.click('[data-wp="callbtn"]'); await C.click('[data-wp="callbtnvoice"]'); }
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
  ck('button says In call', (await btnState(A)).startsWith('in '), await btnState(A));
  // call telemetry: the first per-pair reports come 30 s after each pair's first stats sample
  const users = C ? ['Alice', 'Bob', 'Cara'] : ['Alice', 'Bob'];
  let cj = null, pairs = [];
  for (let i = 0; i < 25; i++) {
    await sleep(2000);
    cj = await calls();
    pairs = (cj.live[0] && cj.live[0].pairs) || [];
    if (users.every(u => users.every(v => u === v || pairs.some(p => p.user === u && p.peer === v)))) break;
  }
  const brief = pairs.map(p => p.user + '>' + p.peer + ' rtt' + p.rttMs + ' chat' + p.chatRttMs + ' in' + p.inKbps + ' ' + p.cand);
  ck('telemetry: every person reports on every other person', users.every(u => users.every(v => u === v || pairs.some(p => p.user === u && p.peer === v))), brief);
  ck('telemetry: each report stamped with the server-measured chat round trip', pairs.length && pairs.every(p => typeof p.chatRttMs === 'number'), brief);
  const chromePairs = pairs.filter(p => p.user !== 'Cara');
  ck('telemetry: Chrome reports call round trip, traffic and the path', chromePairs.length && chromePairs.every(p => typeof p.rttMs === 'number' && p.inKbps > 0 && p.cand), brief);
  ck('telemetry: layout travels with the stats', pairs.every(p => p.chat && p.video), pairs.map(p => p.chat + '/' + p.video));
  ck('telemetry: joins recorded as a live session', cj.live.length === 1 && cj.live[0].joins === users.length && cj.events.filter(e => e.ev === 'join-ok').length === users.length,
     { joins: cj.live[0] && cj.live[0].joins, events: cj.events.map(e => e.user + ':' + e.ev) });
  ck('telemetry: each report says which limit holds the video tier', pairs.every(p => [p.tierV, p.adaptV, p.peerDownV, p.peerP, p.dispV].every(x => typeof x === 'number') && p.prio === 'movie'),
     pairs.map(p => [p.tierV, p.adaptV, p.peerDownV, p.peerP, p.dispV, p.prio].join('/')));
  ck('camera watchdog: a healthy call heals nothing', !cj.events.some(e => e.ev === 'tile-heal'), cj.events.filter(e => e.ev === 'tile-heal'));
  // camera watchdog: a remote tile whose <video> stops playing is put right (and reported)
  await A.evaluate(() => { const v = document.querySelector('.wp-tile:not(.wp-tile--self) video'); v.pause(); });
  let healed = false;
  for (let i = 0; i < 30 && !healed; i++) {
    await sleep(500);
    healed = await A.evaluate(() => { const v = document.querySelector('.wp-tile:not(.wp-tile--self) video'); return !!v && !v.paused; });
  }
  ck('camera watchdog: a paused remote tile plays again by itself', healed, healed || await A.evaluate(() => {
    const T = window.__WATCHPARTY_TEST__, sn = __wpCall.snapshot();
    let err = null; try { T.checkTiles(); } catch (e) { err = String(e && e.stack || e); }
    const tv = document.querySelector('.wp-tile:not(.wp-tile--self)');
    const rr = tv && tv.getClientRects().length; const bc = document.body.className;
    return { rr, bc, open: T.state.open, err, snapIn: !!(T.state.callSnap && T.state.callSnap.inCall), bad: T && T.state && T.state.tileBad, hidden: document.hidden,
             peers: Object.keys(sn.peers).map(k => [k, sn.peers[k].state, sn.peers[k].hasVideo, sn.peers[k].remoteCam, JSON.stringify(sn.peers[k].inTier)]),
             tiles: T && T.state && Object.keys(T.state.callTiles || {}) };
  }));
  let healEv = null;
  for (let i = 0; i < 10 && !healEv; i++) { await sleep(500); healEv = (await calls()).events.find(e => e.ev === 'tile-heal' && e.user === 'Alice'); }
  ck('camera watchdog: the heal is in the call telemetry', !!healEv && /paused/.test(healEv.detail || ''), healEv);
  // ...and in the Floating layout (what both real viewers use): a healthy call heals nothing,
  // a paused tile is healed. Then back to the sidebar for the rest of the run.
  const healsBefore = (await calls()).events.filter(e => e.ev === 'tile-heal').length;
  await A.evaluate(() => document.querySelector('[data-wp="setvideo"] [data-mode="float"]').click());
  await sleep(13000);
  const fl = await A.evaluate(() => [...document.querySelectorAll('.wp-tile:not(.wp-tile--self)')].map(t => {
    const r = t.getBoundingClientRect(); return { box: !!t.closest('.wp-vbox'), h: Math.round(r.height), inView: r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight };
  }));
  ck('float: remote tiles live in their own windows, on screen', fl.length === want && fl.every(x => x.box && x.h > 0 && x.inView), fl);
  ck('float: a healthy call heals nothing', (await calls()).events.filter(e => e.ev === 'tile-heal').length === healsBefore,
     (await calls()).events.filter(e => e.ev === 'tile-heal').map(e => e.user + ': ' + e.detail));
  await A.evaluate(() => { const v = document.querySelector('.wp-vbox .wp-tile video'); v.pause(); });
  let fhealed = false;
  for (let i = 0; i < 30 && !fhealed; i++) { await sleep(500); fhealed = await A.evaluate(() => { const v = document.querySelector('.wp-vbox .wp-tile video'); return !!v && !v.paused; }); }
  ck('float: a paused tile plays again by itself', fhealed);
  // a pop-out (picture-in-picture) whose "leave" never arrived: the window must come back
  await A.evaluate(() => document.querySelector('.wp-vbox .wp-tile video').dispatchEvent(new Event('enterpictureinpicture')));
  await sleep(300);
  const pipHidden = await A.evaluate(() => document.querySelectorAll('.wp-vbox.wp-box--hidden').length);
  let pipBack = false;
  for (let i = 0; i < 20 && !pipBack; i++) { await sleep(500); pipBack = await A.evaluate(() => document.querySelectorAll('.wp-vbox.wp-box--hidden').length === 0); }
  ck('float: a stale pop-out (no leave event) gets its window back', pipBack, { pipHidden, pipBack });
  let pipEv = null;
  for (let i = 0; i < 10 && !pipEv; i++) { await sleep(500); pipEv = (await calls()).events.find(e => e.ev === 'tile-heal' && /pip-stale/.test(e.detail || '')); }
  ck('float: the stale pop-out is in the call telemetry', !!pipEv, pipEv);
  await A.evaluate(() => document.querySelector('[data-wp="setvideo"] [data-mode="sidebar"]').click());
  await sleep(1500);
  // priority: Cameras first is per viewer, persisted, and reaches the snapshot
  ck('priority: Cameras first', await A.evaluate(() => { __wpCall.setPrio('cams'); const ok = __wpCall.snapshot().prio === 'cams' && localStorage.getItem('wp_call_prio') === 'cams';
                                                         __wpCall.setPrio('movie'); return ok && __wpCall.snapshot().prio === 'movie'; }));
  // server restart mid-call
  srv.kill('SIGKILL'); await sleep(3000); await startServer();   // same port, all state gone
  await sleep(12000);                                  // overlay backoff reconnect + call-join resume
  const t2 = await Promise.all(all.map(tiles));
  ck('tiles still live after a server restart', t2.every((x, i) => x.length === want && x.every((v, j) => v.w > 0 && v.t > t1[i][j].t)), t2);
  ck('button back to In call after restart', (await btnState(B)).startsWith('in '), await btnState(B));
  ck('no duplicate peers after restart', (await Promise.all(all.map(peers))).every(x => x.length === want), await Promise.all(all.map(peers)));
  const cj2 = await calls();
  ck('telemetry after restart: the cut session was rebuilt from the file and labelled', cj2.recent.some(s => s.cut && s.joins === users.length),
     cj2.recent.map(s => [s.cut, s.joins]));
  ck('telemetry after restart: the resumed call is flagged as starting right after a restart', cj2.live.length === 1 && cj2.live[0].afterRestart === true,
     cj2.live.map(s => s.afterRestart));
  // a reload mid-call rejoins by itself (no click: the page has no user activation), camera kept
  await B.reload();
  await B.waitForFunction(() => window.__wpCall && __wpCall.snapshot().inCall, null, { timeout: 20000 }).catch(() => {});
  ck('reload: B is back in the call without clicking', await B.evaluate(() => !!(window.__wpCall && __wpCall.snapshot().inCall)));
  ck('reload: B rejoined with its camera on', await B.evaluate(() => !!(window.__wpCall && __wpCall.snapshot().local.cam)));
  let rj = false;
  for (let i = 0; i < 40 && !rj; i++) { await sleep(500); const t = await Promise.all(all.map(tiles)); rj = t.every(x => x.length === want && x.every(v => v.w > 0)); }
  ck('reload: every page shows live camera tiles again', rj, await Promise.all(all.map(tiles)));
  ck('reload: the rejoin is in the call telemetry', (await calls()).events.some(e => e.user === 'Bob' && e.ev === 'rejoin'), (await calls()).events.map(e => e.user + ':' + e.ev).slice(-6));
  // a deliberate Leave spends the mark: the next reload stays out
  await B.click('.wp-btn').catch(() => {});
  await B.evaluate(() => __wpCall.leave('e2e')); await B.reload(); await sleep(5000);
  ck('reload after a deliberate leave: B stays out', await B.evaluate(() => !!(window.__wpCall && !__wpCall.snapshot().inCall)));
  await B.waitForFunction(() => { const b = document.querySelector('.wp-btn'); return !!b; }, null, { timeout: 15000 });
  if (!(await B.$('[data-wp="callbtn"]:not([hidden])'))) await B.click('.wp-btn');
  await B.waitForFunction(() => { const b = document.querySelector('[data-wp="callbtn"]'); return b && !b.hidden; }, null, { timeout: 15000 });
  await B.click('[data-wp="callbtn"]'); await B.click('[data-wp="callbtncam"]');
  for (let i = 0; i < 40; i++) { await sleep(500); const t = await Promise.all(all.map(tiles)); if (t.every(x => x.length === want && x.every(v => v.w > 0))) break; }
  // an insecure (http://) page has no navigator.mediaDevices: Join must say so, not do nothing
  {
    const ctx = await cr.newContext({ viewport: { width: 1100, height: 760 } });
    await ctx.addInitScript(() => {
      Object.defineProperty(window, 'isSecureContext', { get: () => false });
      Object.defineProperty(Navigator.prototype, 'mediaDevices', { get: () => undefined, configurable: true });
      try { localStorage.setItem('wp_dock_hide', '0'); } catch (e) {}
    });
    const D = await ctx.newPage();
    await D.goto('http://127.0.0.1:8810/?u=Dan');
    await D.waitForFunction(() => !!document.querySelector('.wp-btn'), null, { timeout: 15000 });
    await D.click('.wp-btn');
    await D.waitForFunction(() => { const b = document.querySelector('[data-wp="callbtn"]'); return b && !b.hidden; }, null, { timeout: 15000 });
    await D.click('[data-wp="callbtn"]'); await D.click('[data-wp="callbtnvoice"]');
    await sleep(1500);
    const said = await D.evaluate(() => [].map.call(document.querySelectorAll('.wp-panel *'), e => e.textContent).filter(t => /secure page/.test(t)).length > 0);
    ck('insecure page: Join explains the https:// requirement in chat', said);
    ck('insecure page: the failed join is reported', (await calls()).events.some(e => e.user === 'Dan' && e.ev === 'join-fail' && /InsecureContext/.test(e.err || '')),
       (await calls()).events.filter(e => e.user === 'Dan'));
    await ctx.close();
  }
  // camera rotation over real WebRTC: A shows 1 camera -> the hidden person's sender stops
  // sending video to A (tier 0 on THAT pair only); back to All -> both send again
  if (C) {
    const aId = await A.evaluate(() => __wpCall.snapshot().id);
    const sendTo = p => p.evaluate(id => { const pr = __wpCall._debug.peers()[id]; return pr ? pr.applied.v : null; }, aId);
    const setMax = async v => { await A.click('[data-wp="settings"]'); await A.selectOption('[data-wp="setcammax"]', v); await A.click('[data-wp="settings"]'); };
    await setMax('1');
    let tv = [];
    for (let i = 0; i < 20; i++) { await sleep(500); tv = [await sendTo(B), await sendTo(C)]; if (tv.filter(v => v === 0).length === 1) break; }
    ck('rotation: Cameras shown = 1 -> one tile on A', (await tiles(A)).length === 1, await tiles(A));
    ck('rotation: the hidden camera stops sending to A (that pair only)', tv.filter(v => v === 0).length === 1 && tv.some(v => v > 0), tv);
    ck('rotation: A offers the hidden one in a "+1" chip', await A.$eval('[data-wp="camsmore"]', b => b.textContent).catch(() => '') === '+1 📹');
    await setMax('0');
    for (let i = 0; i < 20; i++) { await sleep(500); tv = [await sendTo(B), await sendTo(C)]; if (tv.every(v => v > 0)) break; }
    let back = false;
    for (let i = 0; i < 20 && !back; i++) { await sleep(500); const t = await tiles(A); back = t.length === 2 && t.every(v => v.w > 0); }
    ck('rotation: All -> both send to A again and both tiles are live', tv.every(v => v > 0) && back, [tv, await tiles(A)]);
  }
  await A.screenshot({ path: path.join(OUT, 'e2e-A.png') });
  if (C) await C.screenshot({ path: path.join(OUT, 'e2e-C-webkit.png') });
  await cr.close(); if (wk) await wk.close(); srv.kill(); shells.kill();
  console.log(fails.length ? 'E2E FAIL: ' + fails.join('; ') : 'E2E OK');
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('ERR', e.message); try { srv.kill(); shells.kill(); } catch (x) {} process.exit(1); });
