// Local end-to-end for calls ROUTED THROUGH LiveKit (spec 2026-09-28): the real watchparty server
// (admin switch on) + its /sfu proxy + a real local livekit-server + the overlay + call.js, in
// 2x Chrome + 1x WebKit (Safari stand-in, the iPhone engine) with fake cameras. Cases:
//   1 three people in SFU mode, everyone sees everyone (every peer entry is routed, not a pair)
//   2 camera rotation: a camera A doesn't show is paused on A's subscription only
//   3 watchparty restarts mid-call: stays routed, no fall-back, no duplicates
//   4 LiveKit dies mid-call: the room falls back to the mesh and the cameras come back
//   5 a new call while LiveKit is down: mesh from the start
//   6 one person whose media path to LiveKit fails (a guest the ACL blocks): the room goes mesh
// Manual, not in run-tests.sh (needs `brew install livekit`, ports 8797/8810/7890-7892 free, ~2 min).
// Usage (repo root): node tests/e2e_call/e2e_sfu.js
const { chromium, webkit } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const SRV = path.join(__dirname, 'servers.py');
const BASE = 'http://127.0.0.1:8797';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-e2e-sfu-'));
const KEY = 'devkey',
  SECRET = 'e2e-secret-e2e-secret-e2e-secret-0123';
fs.writeFileSync(
  path.join(TMP, 'livekit.yaml'),
  [
    'port: 7890',
    'bind_addresses: ["127.0.0.1"]',
    'rtc:',
    '  tcp_port: 7891',
    '  udp_port: 7892',
    '  use_external_ip: false',
    '  node_ip: 127.0.0.1',
    'keys:',
    `  ${KEY}: ${SECRET}`,
    'room:',
    '  empty_timeout: 20',
    'logging:',
    '  level: warn',
    ''
  ].join('\n')
);
const ENV = Object.assign({}, process.env, {
  WP_E2E_SFU: '1',
  WP_E2E_TEL: path.join(TMP, 'telemetry.jsonl'),
  WATCHPARTY_LIVEKIT_URL: 'http://127.0.0.1:7890',
  WATCHPARTY_LIVEKIT_KEY: KEY,
  WATCHPARTY_LIVEKIT_SECRET: SECRET,
  // tokens expire 30 s after issue: case 3 restarts the server well past that, so the call only
  // survives if LiveKit refreshes a connected client's token (production: 10 min)
  WATCHPARTY_SFU_TOKEN_TTL: '30'
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let srv, shells, lk;
const startServer = () => {
  srv = spawn(PY, [SRV], { stdio: 'ignore', env: ENV });
  return sleep(1500);
};
const startShells = () => {
  shells = spawn(PY, [SRV, 'shells'], { stdio: 'ignore', env: ENV });
  return sleep(1200);
};
const startLk = () => {
  lk = spawn('livekit-server', ['--config', path.join(TMP, 'livekit.yaml')], { stdio: 'ignore' });
  return sleep(2000);
};
const calls = () =>
  fetch(BASE + '/admin/calls.json', {
    headers: { Authorization: 'Basic ' + Buffer.from('admin:e2e').toString('base64') }
  }).then(r => r.json());
let fails = [];
const ck = (n, c, info) => {
  console.log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails.push(n);
};

async function open(browser, user, init) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  try {
    await ctx.grantPermissions(['camera', 'microphone']);
  } catch (e) {}
  await ctx.addInitScript(() => {
    // the dock auto-hides 3 s after the mouse stops (977bffe) and a headless mouse never moves:
    // "never hide" keeps the Call/camera buttons clickable (same as e2e_call.js)
    try {
      localStorage.setItem('wp_dock_hide', '0');
    } catch (e) {}
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      this.muted = true;
      return play.apply(this, arguments);
    };
  });
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log(user, 'pageerror', e.message));
  await p.goto('http://127.0.0.1:8810/?u=' + encodeURIComponent(user));
  await p.waitForFunction(() => !!document.querySelector('.wp-btn'), null, { timeout: 15000 });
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
async function joinWithCam(p) {
  await p.waitForFunction(
    () => {
      const b = document.querySelector('[data-wp="callbtn"]');
      return b && !b.hidden && !b.disabled;
    },
    null,
    { timeout: 10000 }
  );
  await p.click('[data-wp="callbtn"]');
  await p.click('[data-wp="callbtncam"]');
}
const tiles = p =>
  p.$$eval('.wp-tile:not(.wp-tile--self) video', vs =>
    vs.map(v => ({ w: v.videoWidth, t: +v.currentTime.toFixed(1) }))
  );
const view = p =>
  p.evaluate(() => {
    const s = __wpCall.snapshot();
    const d = __wpCall._debug.peers();
    return {
      mode: s.mode,
      inCall: s.inCall,
      peers: Object.keys(d).map(
        k => (d[k].sfu ? 'sfu:' : 'pair:') + s.peers[k].state + (s.peers[k].hasVideo ? '+v' : '')
      )
    };
  });
async function waitAll(pages, pred, ms) {
  let last = null;
  for (let t = 0; t < ms; t += 500) {
    last = await Promise.all(pages.map(async p => ({ v: await view(p), t: await tiles(p) })));
    if (last.every(pred)) return { ok: true, last };
    await sleep(500);
  }
  return { ok: false, last };
}
const live = n => x => x.t.length === n && x.t.every(v => v.w > 0);

(async () => {
  await startLk();
  await startServer();
  await startShells();
  const flags = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'];
  const cr = await chromium.launch({ channel: 'chrome', args: flags });
  let wk = null;
  try {
    wk = await webkit.launch();
  } catch (e) {
    console.log('SKIP WebKit:', e.message.split('\n')[0]);
  }
  try {
    const A = await open(cr, 'Alice'),
      B = await open(cr, 'Bob'),
      C = wk ? await open(wk, 'Cara') : await open(cr, 'Cara');
    const all = [A, B, C];
    // ---- 1 routed call ----
    for (const p of all) {
      await joinWithCam(p);
      await sleep(800);
    }
    const joinedAt = Date.now();
    let r = await waitAll(all, x => x.v.mode === 'sfu' && live(2)(x), 25000);
    ck(
      '1 all three routed through LiveKit, each sees 2 live cameras',
      r.ok,
      r.last.map(x => [x.v.mode, x.v.peers, x.t])
    );
    ck(
      '1 every peer entry is routed (no browser-to-browser pairs)',
      r.last.every(x => x.v.peers.length === 2 && x.v.peers.every(s => s.startsWith('sfu:')))
    );
    let cj = await calls();
    ck(
      '1 telemetry: sfu-ok from each',
      cj.events.filter(e => e.ev === 'sfu-ok').length === 3,
      cj.events.map(e => e.user + ':' + e.ev)
    );
    // ---- 1a dynacast: A's camera is shown small everywhere, so only the low layer(s) should be sent ----
    const enc = () =>
      A.evaluate(() => {
        const p = __wpCall._debug.S.lk.pub.video;
        return p.track.sender
          .getParameters()
          .encodings.map(e => e.rid + ':' + (e.active ? 'on' : 'off'))
          .join(' ');
      });
    // LiveKit delays turning layers DOWN (anti-flap): give it up to 20 s
    let e1 = await enc();
    for (let i = 0; i < 40 && !/f:off/.test(e1); i++) {
      await sleep(500);
      e1 = await enc();
    }
    ck('1a A sends only what is watched (720p layer off)', /f:off/.test(e1), e1);
    await A.evaluate(() => {
      window.__wpPlayHealth = { t: Date.now(), playing: true, ingestRate: 0.8, ahead: 50 };
    }); // pressure 2
    await sleep(2500);
    const e2 = await enc();
    await A.evaluate(() => {
      window.__wpPlayHealth = null;
    });
    await sleep(2500);
    const e3 = await enc();
    ck("1a a pressure change keeps dynacast's choice (720p still off)", /f:off/.test(e2) && /f:off/.test(e3), [e2, e3]);
    // ---- 1b what A publishes follows voice isolation and the camera button ----
    await A.evaluate(() => __wpCall.setVoiceIso(true));
    let vi = false;
    for (let i = 0; i < 20 && !vi; i++) {
      await sleep(500);
      vi = await A.evaluate(() => {
        const S = __wpCall._debug.S;
        return (
          S.vi.state === 'on' && !!S.lk && !!S.lk.pub.audio && S.lk.pub.audio.track.mediaStreamTrack === S.vi.track
        );
      });
    }
    ck('1b voice isolation on: the processed track is what A publishes', vi);
    await A.evaluate(() => __wpCall.setVoiceIso(false));
    await sleep(1500);
    ck(
      '1b voice isolation off: the raw mic is published again',
      await A.evaluate(() => {
        const S = __wpCall._debug.S;
        return S.lk.pub.audio.track.mediaStreamTrack === S.local.getAudioTracks()[0];
      })
    );
    await A.click('[data-wp="callcam"]');
    await sleep(2500);
    ck(
      '1b camera off: A unpublishes video, B shows no tile for A',
      (await A.evaluate(() => !__wpCall._debug.S.lk.pub.video)) && (await tiles(B)).length === 1,
      await tiles(B)
    );
    await A.click('[data-wp="callcam"]');
    r = await waitAll([B, C], live(2), 15000);
    ck(
      '1b camera back on: B and C see A live again',
      r.ok,
      r.last.map(x => x.t)
    );
    // ---- 2 rotation on A: Cameras shown = 1 -> one subscription paused on A only ----
    const setMax = async v => {
      await A.click('[data-wp="settings"]');
      await A.selectOption('[data-wp="setcammax"]', v);
      await A.click('[data-wp="settings"]');
    };
    await setMax('1');
    await sleep(2500);
    const subsA = await A.evaluate(() => Object.values(__wpCall._debug.peers()).map(p => p.applied.v));
    ck(
      '2 A shows 1 camera: one subscription paused (0), one live',
      subsA.filter(v => v === 0).length === 1 && subsA.some(v => v > 0),
      subsA
    );
    const subsB = await B.evaluate(() => Object.values(__wpCall._debug.peers()).map(p => p.applied.v));
    ck(
      '2 B unaffected (both live)',
      subsB.every(v => v > 0),
      subsB
    );
    await setMax('0');
    r = await waitAll([A], live(2), 10000);
    ck(
      '2 back to All: both cameras live on A',
      r.ok,
      r.last.map(x => x.t)
    );
    // ---- 2b C loses LiveKit AND its report can't reach the server (chat socket down too) ----
    const cid = await C.evaluate(() => __wpCall.snapshot().id);
    await C.evaluate(() => {
      const S = __wpCall._debug.S;
      window.__keepSend = S.send;
      S.send = function () {
        return false;
      };
      S.lk.room.disconnect(false);
    });
    await sleep(4000);
    ck(
      '2b C waits routed (never goes mesh on its own)',
      (await view(C)).mode === 'sfu' && (await view(A)).mode === 'sfu',
      [(await view(C)).mode, (await view(A)).mode]
    );
    await C.evaluate(() => {
      __wpCall._debug.S.send = window.__keepSend;
      window.__WATCHPARTY_TEST__.state.ws.close();
    });
    r = await waitAll(all, x => x.v.mode === 'sfu' && live(2)(x) && x.v.peers.every(s => s.startsWith('sfu:')), 25000);
    ck(
      '2b chat back -> C rejoins the routed call; all three agree, no stray pairs',
      r.ok,
      r.last.map(x => [x.v.mode, x.v.peers, x.t])
    );
    cj = await calls();
    ck(
      '2b no fall-back',
      !cj.events.some(e => e.ev === 'sfu-fallback'),
      cj.events.map(e => e.user + ':' + e.ev)
    );
    // ---- 3 watchparty restart mid-call, with every token issued at join long expired ----
    while (Date.now() - joinedAt < 45000) await sleep(1000);
    const t1 = await Promise.all(all.map(tiles));
    // down 14 s: past SFU_RECONNECT_MS, so this also proves media still flowing = no give-up
    srv.kill('SIGKILL');
    await sleep(14000);
    await startServer();
    await sleep(12000);
    r = await waitAll(all, x => x.v.mode === 'sfu' && live(2)(x), 8000);
    const t2 = await Promise.all(all.map(tiles));
    ck(
      '3 after a server restart: still routed, cameras advancing',
      r.ok && t2.every((x, i) => x.every((v, j) => v.t > (t1[i][j] || { t: 0 }).t)),
      r.last.map(x => [x.v.mode, x.t])
    );
    ck(
      '3 no duplicate peers',
      r.last.every(x => x.v.peers.length === 2),
      r.last.map(x => x.v.peers)
    );
    cj = await calls();
    ck(
      '3 no fall-back recorded',
      !cj.events.some(e => e.ev === 'sfu-fallback' || e.ev === 'sfu-fail'),
      cj.events.map(e => e.ev)
    );
    // ---- 4 LiveKit dies mid-call: back to the mesh ----
    // first let every chat socket come back (the server's roster rebuilt), else the rejoin after the
    // restart would simply START the room on the mesh (LiveKit already down): a decision, not a fall-back
    for (let i = 0; i < 40; i++) {
      const c = await calls();
      const ro = (c.live && c.live[0] && c.live[0].roster) || [];
      if (ro.length === 3 && ro.every(m => !m.grace)) break;
      await sleep(500);
    }
    lk.kill('SIGKILL');
    const killedAt = Date.now();
    if (process.env.WP_E2E_TRACE)
      for (let i = 0; i < 60; i++) {
        const st = await A.evaluate(() => {
          const S = __wpCall._debug.S;
          return (
            S.mode +
            '/' +
            (S.lk ? (S.lk.reconnecting ? 'reconnecting' : S.lk.connected ? 'connected' : 'connecting') : 'none') +
            '/' +
            (S.lk && S.lk.room ? S.lk.room.state : '-')
          );
        });
        console.log('     t+' + ((Date.now() - killedAt) / 1000).toFixed(1) + ' A ' + st);
        if (st.startsWith('mesh')) break;
        await sleep(1000);
      }
    r = await waitAll(all, x => x.v.mode === 'mesh', 60000);
    const toMesh = Date.now() - killedAt;
    r = await waitAll(
      all,
      x => x.v.mode === 'mesh' && live(2)(x) && x.v.peers.every(s => s.startsWith('pair:')),
      60000
    );
    ck(
      '4 LiveKit gone: everyone on the mesh, cameras live again',
      r.ok,
      r.last.map(x => [x.v.mode, x.v.peers, x.t])
    );
    console.log(
      '     time: LiveKit killed -> room on mesh ' +
        (toMesh / 1000).toFixed(1) +
        ' s, -> cameras live ' +
        ((Date.now() - killedAt) / 1000).toFixed(1) +
        ' s'
    );
    cj = await calls();
    ck(
      '4 the fall-back is recorded',
      cj.events.some(e => e.ev === 'sfu-fallback'),
      cj.events.map(e => e.user + ':' + e.ev)
    );
    console.log(
      'info tile-heal events:',
      JSON.stringify(cj.events.filter(e => e.ev === 'tile-heal').map(e => e.user + ': ' + e.detail))
    );
    // ---- 5 new call while LiveKit is down: mesh from the start ----
    for (const p of all) await p.click('[data-wp="callleave"]');
    await sleep(2000);
    for (const p of all) {
      await joinWithCam(p);
      await sleep(800);
    }
    r = await waitAll(all, x => x.v.mode === 'mesh' && live(2)(x), 25000);
    ck(
      '5 LiveKit down at the start: a mesh call',
      r.ok,
      r.last.map(x => [x.v.mode, x.t])
    );
    for (const p of all) await p.click('[data-wp="callleave"]');
    // ---- 6 one person can't reach LiveKit's media: the room goes mesh ----
    await startLk();
    await sleep(1000);
    const D = await open(cr, 'Dan', () => {
      window.__wpSfuRtc = { iceTransportPolicy: 'relay', iceServers: [] };
    });
    await joinWithCam(A);
    await sleep(1500);
    r = await waitAll([A], x => x.v.mode === 'sfu', 10000);
    ck(
      '6 LiveKit back: a new call is routed again',
      r.ok,
      r.last.map(x => x.v.mode)
    );
    await joinWithCam(D);
    r = await waitAll([A, D], x => x.v.mode === 'mesh' && live(1)(x), 40000);
    ck(
      "6 Dan's media can't reach LiveKit: both on the mesh, seeing each other",
      r.ok,
      r.last.map(x => [x.v.mode, x.v.peers, x.t])
    );
    cj = await calls();
    ck(
      "6 Dan's report is the recorded reason",
      cj.events.some(e => e.ev === 'sfu-fallback' && e.user === 'Dan'),
      cj.events.filter(e => /sfu/.test(e.ev)).map(e => e.user + ':' + e.ev + ':' + (e.detail || ''))
    );
  } catch (e) {
    fails.push('threw: ' + e.message);
    console.error(e);
  }
  await cr.close();
  if (wk) await wk.close();
  for (const p of [srv, shells, lk]) {
    try {
      p.kill();
    } catch (e) {}
  }
  console.log(fails.length ? 'E2E-SFU FAIL: ' + fails.join('; ') : 'E2E-SFU OK');
  process.exit(fails.length ? 1 : 0);
})().catch(e => {
  console.error('ERR', e.message);
  for (const p of [srv, shells, lk]) {
    try {
      p.kill();
    } catch (x) {}
  }
  process.exit(1);
});
