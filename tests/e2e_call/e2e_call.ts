// Local end-to-end for the voice/video call — the one check that runs the REAL server, overlay,
// call.js and UI together (every harness stubs one side). 2x Chrome + 1x WebKit (Safari stand-in),
// fake camera/mic; clicks the real Call + camera buttons, then kills and restarts the server
// mid-call. Not in run-tests.sh (about 4 min; e2e.yml runs it in parts).
// Usage (repo root): node tests/e2e_call/e2e_call.ts [screenshot-dir] [--part=<name>]
//   --part: a call of its own for one part of the checks, as CI runs them side by side (e2e.yml):
//     join     the call comes up; its telemetry, lip sync, the camera watchdog, the Floating layout
//     restart  the server restarted mid-call, a pair rebuilt, a page reloaded, a page without https
//     big      one camera big, at 1080p: pure call, the call in a tab of its own, a free link
//     photos   call photos
//   --firefox: the third person is in the Firefox that is installed, not in WebKit (its fake camera keeps the size it
//     was opened at: the other two are Chromes as ever, whose cameras the checks of 1080p look at)
//   WP_E2E_TURN=1: the server hands out STUN/TURN (servers.py); checks each pair got it. With
//   WP_E2E_TURN_URLS + WP_E2E_TURN_SECRET for a real coturn (use-auth-secret, listening on a LAN
//   address: Chrome's host sockets can't reach one on 127.0.0.1), every page drops the remote
//   candidates that aren't relayed, so each pair can only connect through it, and checks it did.
//   + WP_E2E_TURN_FORCE=1: the server's "Always use the relay" (config turnForce) instead of that
//   filter, so the setting alone must send each pair through the relay.
const RELAY_ONLY = process.env.WP_E2E_TURN === '1' && !!process.env.WP_E2E_TURN_URLS;
const FORCED = RELAY_ONLY && process.env.WP_E2E_TURN_FORCE === '1';
//   needs: npm install; npx playwright install webkit (else WebKit is skipped, loudly).
const { chromium, webkit, firefox } = require('../toolchain.ts').playwright;
const { spawn } = require('child_process');
const path = require('path');
const { PY, CHROME, FIREFOX } = require('../toolchain.ts');
const { BASE, SHELLS } = require('./addresses.ts');
const SRV = [PY, [path.join(__dirname, 'servers.py')]];
const [ONLY, OUT = require('os').tmpdir()] = [
  (process.argv.find(a => a.startsWith('--part=')) || '').slice(7),
  process.argv.slice(2).find(a => !a.startsWith('--'))
];
const THIRD = process.argv.includes('--firefox') ? 'Firefox' : 'WebKit';
const PARTS = ['join', 'restart', 'big', 'photos'];
if (ONLY && !PARTS.includes(ONLY)) throw new Error('--part is one of ' + PARTS.join(', '));
const part = name => !ONLY || ONLY === name;
let shells;
// call telemetry lands here and survives the mid-call server restart (servers.py reads it)
process.env.WP_E2E_TEL = path.join(
  require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'wp-e2e-')),
  'telemetry.jsonl'
);
const calls = () =>
  fetch(BASE + '/admin/calls.json', {
    headers: { Authorization: 'Basic ' + Buffer.from('admin:e2e').toString('base64') }
  }).then(r => r.json());
const sleep = ms => new Promise(r => setTimeout(r, ms));
let srv;
function startServer() {
  srv = spawn(SRV[0], SRV[1], { stdio: 'ignore' });
  return sleep(1500);
}
function startShells() {
  shells = spawn(PY, [path.join(__dirname, 'servers.py'), 'shells'], { stdio: 'ignore' });
  return sleep(1200);
}
async function open(browser, user, i) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  try {
    await ctx.grantPermissions(['camera', 'microphone']);
  } catch (e) {}
  // WebKit has no --mute-audio: mute every media element as it starts playing (call audio included)
  await ctx.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      this.muted = true;
      return play.apply(this, arguments);
    };
    // the dock auto-hides 3 s after the mouse stops (6c01c4e) and a headless mouse never moves:
    // "never hide" keeps the Call/camera buttons clickable
    try {
      localStorage.setItem('wp_dock_hide', '0');
    } catch (e) {}
  });
  if (RELAY_ONLY && !FORCED)
    // On one machine a host pair connects in milliseconds and Chrome stops gathering before it
    // asks TURN: take the other side's relayed candidates only, so the pair has to go through it.
    await ctx.addInitScript(() => {
      const P = RTCPeerConnection.prototype;
      const relayed = line => !/^(a=)?candidate:/.test(line) || / typ relay /.test(line);
      const add = P.addIceCandidate;
      P.addIceCandidate = function (c) {
        const line = c && typeof c.candidate === 'string' ? c.candidate : '';
        if (line && !relayed(line)) return Promise.resolve();
        return add.apply(this, arguments);
      };
      const srd = P.setRemoteDescription;
      P.setRemoteDescription = function (d) {
        if (d && typeof d.sdp === 'string')
          arguments[0] = { type: d.type, sdp: d.sdp.split('\r\n').filter(relayed).join('\r\n') };
        return srd.apply(this, arguments);
      };
    });
  const p = await ctx.newPage();
  await p.goto(SHELLS + '/?u=' + encodeURIComponent(user));
  await p.waitForFunction(
    () => {
      const b = document.querySelector('.wp-btn');
      return !!b;
    },
    null,
    { timeout: 15000 }
  );
  await p.click('.wp-btn'); // open the chat panel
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
const btnState = p => p.$eval('[data-wp="callbtn"]', b => b.dataset.state + ' "' + b.textContent + '"');
const tiles = p =>
  p.$$eval('.wp-tile:not(.wp-tile--self) video', vs =>
    vs.map(v => ({ w: v.videoWidth, t: +v.currentTime.toFixed(1) }))
  );
const peers = p =>
  p.evaluate(() => {
    const s = window.__wpCall && __wpCall.snapshot();
    return s ? Object.values(s.peers).map(x => x.state + (x.hasVideo ? '+v' : '')) : null;
  });
let fails = [];
const ck = (n, c, info) => {
  console.log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails.push(n);
};
(async () => {
  await startServer();
  await startShells();
  // --mute-audio: the fake mic beeps, and the call plays it out loud otherwise (output only; stats still flow)
  const flags = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'];
  const cr = await chromium.launch({ executablePath: CHROME, args: flags });
  // Bob gets his own Chrome: like real people, his own camera. Two pages of ONE browser share its
  // fake camera, and Chrome won't restart a shared camera at a bigger size (pure call's 1080p,
  // a photo at the camera's best) -- checked 2026-10-10.
  const cr2 = await chromium.launch({ executablePath: CHROME, args: flags });
  let wk = null;
  try {
    wk = await (THIRD === 'WebKit'
      ? webkit.launch()
      : firefox.launch({ channel: 'moz-firefox', firefoxUserPrefs: FIREFOX }));
  } catch (e) {
    console.log(THIRD + ' unavailable:', e.message.split('\n')[0]);
  }
  const A = await open(cr, 'Alice', 0),
    B = await open(cr2, 'Bob', 1);
  const C = wk ? await open(wk, 'Cara', 2) : null;
  if (!wk) {
    console.log(
      `SKIP ${THIRD} (${THIRD === 'WebKit' ? 'npx playwright install webkit' : 'not installed'}) — running with 2 peers`
    );
  }
  const all = [A, B].concat(C ? [C] : []),
    n = all.length;
  ck('idle button', (await btnState(B)).startsWith('idle'), await btnState(B));
  await A.click('[data-wp="callbtn"]');
  await A.click('[data-wp="callbtnvoice"]'); // Call -> Voice only
  await B.waitForFunction(() => document.querySelector('[data-wp="callbtn"]').dataset.state === 'live', null, {
    timeout: 10000
  }).catch(() => {});
  ck('B sees the live call silently (colored button)', (await btnState(B)).startsWith('live'), await btnState(B));
  await B.click('[data-wp="callbtn"]');
  await B.click('[data-wp="callbtnvoice"]');
  if (C) {
    await C.click('[data-wp="callbtn"]');
    await C.click('[data-wp="callbtnvoice"]');
  }
  await sleep(1500);
  for (const p of all) await p.click('[data-wp="callcam"]');
  const want = n - 1;
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) {
    await sleep(500);
    const t = await Promise.all(all.map(tiles));
    ok = t.every(x => x.length === want && x.every(v => v.w > 0));
  }
  const t1 = await Promise.all(all.map(tiles));
  ck(`every page shows ${want} live remote camera tiles (videoWidth>0)`, ok, t1);
  ck(
    'peers connected with video',
    (await Promise.all(all.map(peers))).every(x => x && x.length === want && x.every(s => s === 'connected+v')),
    await Promise.all(all.map(peers))
  );
  const said = p =>
    p.evaluate(() =>
      ((window.__WATCHPARTY_TEST__ || {}).notices || []).filter(x => /^call/.test(x.icon || '')).map(x => x.text)
    );
  const msids = p =>
    p.evaluate(() =>
      Object.values(__wpCall._debug.peers()).map(pr => {
        const by = {};
        (pr.pc && pr.pc.remoteDescription ? pr.pc.remoteDescription.sdp : '')
          .split(/\r?\nm=/)
          .slice(1)
          .forEach(sec => {
            const k = sec.split(' ')[0],
              m = sec.match(/^a=msid:(\S+)/m);
            if (k === 'audio' || k === 'video') by[k] = m ? m[1] : null;
          });
        return by;
      })
    );
  const grouped = ms =>
    ms.every(x => x.length === want && x.every(b => b.audio && b.audio !== '-' && b.audio === b.video));
  const users = C ? ['Alice', 'Bob', 'Cara'] : ['Alice', 'Bob'];
  if (process.env.WP_E2E_TURN === '1') {
    // the server's STUN/TURN reached each mesh pair, with this caller's own credentials
    const turnUrl = (process.env.WP_E2E_TURN_URLS || 'turn:127.0.0.1:3479').split(',').find(u => u.startsWith('turn'));
    const conf = await A.evaluate(() =>
      Object.values(__wpCall._debug.peers()).map(pr => pr.pc.getConfiguration().iceServers)
    );
    ck(
      "turn: each of Alice's pairs has the server TURN, as Alice",
      conf.length === want &&
        conf.every(ice => ice.some(s => s.urls.indexOf(turnUrl) >= 0 && /:Alice$/.test(s.username || ''))),
      conf
    );
    ck(
      'turn: no credentials in the snapshot',
      !JSON.stringify(await A.evaluate(() => __wpCall.snapshot())).includes(':Alice')
    );
    if (RELAY_ONLY) {
      // the path each of Alice's pairs took: the selected pair's candidate types
      const paths = await A.evaluate(async () => {
        const out = [];
        for (const pr of Object.values(__wpCall._debug.peers())) {
          const st = await pr.pc.getStats();
          let path = null;
          st.forEach(s => {
            if (s.type !== 'transport' || !s.selectedCandidatePairId) return;
            const pair = st.get(s.selectedCandidatePairId);
            const l = pair && st.get(pair.localCandidateId),
              r = pair && st.get(pair.remoteCandidateId);
            path = (l && l.candidateType) + '/' + (r && r.candidateType);
          });
          out.push(path);
        }
        return out;
      });
      ck(
        "turn: each of Alice's pairs goes through the TURN server",
        paths.length === want && paths.every(x => x && x.includes('relay')),
        paths
      );
      if (FORCED) {
        const policy = await A.evaluate(() =>
          Object.values(__wpCall._debug.peers()).map(pr => pr.pc.getConfiguration().iceTransportPolicy)
        );
        ck(
          "turn force: each of Alice's pairs is relay-only",
          policy.length === want && policy.every(x => x === 'relay'),
          policy
        );
        ck(
          'turn force: both ends of each pair are relayed (no direct candidate offered)',
          paths.every(x => x === 'relay/relay'),
          paths
        );
      }
    }
  }
  if (part('join')) {
    const selfTop = await A.evaluate(() => {
      const s = document.querySelector('[data-wp="callself"]');
      const r = s.getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === s;
    });
    ck('self-view inset visible on top of the tiles', selfTop);
    // the camera's codec (2026-10-31): VP9 is preferred on both ends, so Chrome to Chrome sends VP9
    const codecs = p =>
      p.evaluate(async () => {
        const out = [];
        for (const pr of Object.values(__wpCall._debug.peers())) {
          const st = await pr.pc.getStats();
          let m = null;
          st.forEach(s => {
            if (s.type === 'outbound-rtp' && s.kind === 'video' && s.codecId && st.get(s.codecId))
              m = st.get(s.codecId).mimeType;
          });
          out.push(m);
        }
        return out;
      });
    const cdA = await codecs(A),
      cdB = await codecs(B);
    ck(
      'codec: Alice and Bob each send their camera as VP9',
      cdA.concat(cdB).length >= 2 && cdA.concat(cdB).every(m => m === 'video/VP9'),
      [cdA, cdB]
    );
    // who joins (12-10): a pop-up for the others, never one about yourself
    const saidA = await said(A),
      saidB = await said(B);
    ck('call pop-ups: Bob is told Alice started the call', saidB.includes('Alice started a call'), saidB);
    ck('call pop-ups: Alice is told Bob joined', saidA.includes('Bob joined the call'), saidA);
    ck(
      'call pop-ups: nobody is told about themselves',
      !saidA.some(t => /^Alice /.test(t)) && !saidB.some(t => /^Bob /.test(t)),
      [saidA, saidB]
    );
    // an ordinary call never raises a camera past 720p: not even for a moment while new links start
    // up (before the receiver's first caps arrive, a link must assume the 720p movie ceiling)
    const camState = p =>
      p.evaluate(() => {
        const t = __wpCall._debug.S.local && __wpCall._debug.S.local.getVideoTracks()[0];
        return {
          fullAt: __wpCall._debug.S.fullAt,
          capH: __wpCall.snapshot().capH,
          camH: t ? t.getSettings().height : null
        };
      });
    const cs0 = await Promise.all([A, B].map(camState));
    ck(
      'no pure call: cameras stay at 720p from the start',
      cs0.every(c => c.fullAt === null && c.capH === 720 && c.camH === 720),
      cs0
    );
    ck('button says In call', (await btnState(A)).startsWith('in '), await btnState(A));
    // call telemetry: the first per-pair reports come 30 s after each pair's first stats sample
    let cj = null,
      pairs = [];
    for (let i = 0; i < 25; i++) {
      await sleep(2000);
      cj = await calls();
      pairs = (cj.live[0] && cj.live[0].pairs) || [];
      if (users.every(u => users.every(v => u === v || pairs.some(p => p.user === u && p.peer === v)))) break;
    }
    const brief = pairs.map(
      p => p.user + '>' + p.peer + ' rtt' + p.rttMs + ' chat' + p.chatRttMs + ' in' + p.inKbps + ' ' + p.cand
    );
    ck(
      'telemetry: every person reports on every other person',
      users.every(u => users.every(v => u === v || pairs.some(p => p.user === u && p.peer === v))),
      brief
    );
    ck(
      'telemetry: each report stamped with the server-measured chat round trip',
      pairs.length && pairs.every(p => typeof p.chatRttMs === 'number'),
      brief
    );
    const chromePairs = pairs.filter(p => p.user !== 'Cara');
    ck(
      'telemetry: Chrome reports call round trip, traffic and the path',
      chromePairs.length && chromePairs.every(p => typeof p.rttMs === 'number' && p.inKbps > 0 && p.cand),
      brief
    );
    ck(
      'telemetry: layout travels with the stats',
      pairs.every(p => p.chat && p.video),
      pairs.map(p => p.chat + '/' + p.video)
    );
    ck(
      'telemetry: joins recorded as a live session',
      cj.live.length === 1 &&
        cj.live[0].joins === users.length &&
        cj.events.filter(e => e.ev === 'join-ok').length === users.length,
      { joins: cj.live[0] && cj.live[0].joins, events: cj.events.map(e => e.user + ':' + e.ev) }
    );
    ck(
      'telemetry: each report says which limit holds the video tier',
      pairs.every(
        p => [p.tierV, p.adaptV, p.peerDownV, p.peerP, p.dispV].every(x => typeof x === 'number') && p.prio === 'movie'
      ),
      pairs.map(p => [p.tierV, p.adaptV, p.peerDownV, p.peerP, p.dispV, p.prio].join('/'))
    );
    ck(
      'camera watchdog: a healthy call heals nothing',
      !cj.events.some(e => e.ev === 'tile-heal'),
      cj.events.filter(e => e.ev === 'tile-heal')
    );
    // ---- lip sync (2026-10-12): each person's audio and video arrive in ONE stream, in both
    // directions of every pair (the answerer's used to arrive in none, "a=msid:-": unsynced) ----
    const ms1 = await Promise.all(all.map(msids));
    ck('lip sync: every pair receives voice + camera in one stream, both directions', grouped(ms1), ms1);
    ck(
      'lip sync: every report says how far voice and picture are apart (WebKit too)',
      pairs.every(p => typeof p.avSkewMs === 'number'),
      pairs.map(p => p.user + '>' + p.peer + ' ' + p.avSkewMs)
    );
    // ...and right now they're under the backstop's threshold everywhere
    const skewNow = p =>
      p.evaluate(() =>
        Promise.all(
          Object.values(__wpCall._debug.peers()).map(pr =>
            pr.pc.getStats().then(r => {
              const l = [];
              r.forEach(x => l.push(x));
              return window.__WP_CALL_TEST__.collectStats(l).avSkewMs;
            })
          )
        )
      );
    const sk = await Promise.all(all.map(skewNow));
    const badMs = await A.evaluate(() => window.__WP_CALL_TEST__.AV.badMs);
    ck(
      'lip sync: every pair is in sync now (under the backstop threshold)',
      sk.every(x => x.every(v => typeof v === 'number' && Math.abs(v) <= badMs)),
      sk
    );
    ck(
      'lip sync: a healthy call rebuilds nothing',
      !cj.events.some(e => e.ev === 'av-heal'),
      cj.events.filter(e => e.ev === 'av-heal')
    );
    // camera watchdog: a remote tile whose <video> stops playing is put right (and reported)
    await A.evaluate(() => {
      const v = document.querySelector('.wp-tile:not(.wp-tile--self) video');
      v.pause();
    });
    let healed = false;
    for (let i = 0; i < 30 && !healed; i++) {
      await sleep(500);
      healed = await A.evaluate(() => {
        const v = document.querySelector('.wp-tile:not(.wp-tile--self) video');
        return !!v && !v.paused;
      });
    }
    ck(
      'camera watchdog: a paused remote tile plays again by itself',
      healed,
      healed ||
        (await A.evaluate(() => {
          const T = window.__WATCHPARTY_TEST__,
            sn = __wpCall.snapshot();
          let err = null;
          try {
            T.checkTiles();
          } catch (e) {
            err = String((e && e.stack) || e);
          }
          const tv = document.querySelector('.wp-tile:not(.wp-tile--self)');
          const rr = tv && tv.getClientRects().length;
          const bc = document.body.className;
          return {
            rr,
            bc,
            open: T.state.open,
            err,
            snapIn: !!(T.state.callSnap && T.state.callSnap.inCall),
            bad: T && T.call.tileBad,
            hidden: document.hidden,
            peers: Object.keys(sn.peers).map(k => [
              k,
              sn.peers[k].state,
              sn.peers[k].hasVideo,
              sn.peers[k].remoteCam,
              JSON.stringify(sn.peers[k].inTier)
            ]),
            tiles: T && Object.keys(T.call.callTiles || {})
          };
        }))
    );
    let healEv = null;
    for (let i = 0; i < 10 && !healEv; i++) {
      await sleep(500);
      healEv = (await calls()).events.find(e => e.ev === 'tile-heal' && e.user === 'Alice');
    }
    ck('camera watchdog: the heal is in the call telemetry', !!healEv && /paused/.test(healEv.detail || ''), healEv);
    // ...and in the Floating layout (what both real viewers use): a healthy call heals nothing,
    // a paused tile is healed. Then back to the sidebar for the rest of the run.
    const healsBefore = (await calls()).events.filter(e => e.ev === 'tile-heal').length;
    const layout = async mode => {
      await A.click('[data-wp="settings"]');
      await A.click(`[data-wp="setvideo"] [data-mode="${mode}"]`);
      await A.click('#wp-settings-close');
    };
    await layout('float');
    await sleep(13000);
    const fl = await A.evaluate(() =>
      [...document.querySelectorAll('.wp-tile:not(.wp-tile--self)')].map(t => {
        const r = t.getBoundingClientRect();
        return {
          box: !!t.closest('.wp-vbox'),
          h: Math.round(r.height),
          inView: r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight
        };
      })
    );
    ck(
      'float: remote tiles live in their own windows, on screen',
      fl.length === want && fl.every(x => x.box && x.h > 0 && x.inView),
      fl
    );
    ck(
      'float: a healthy call heals nothing',
      (await calls()).events.filter(e => e.ev === 'tile-heal').length === healsBefore,
      (await calls()).events.filter(e => e.ev === 'tile-heal').map(e => e.user + ': ' + e.detail)
    );
    await A.evaluate(() => {
      const v = document.querySelector('.wp-vbox .wp-tile video');
      v.pause();
    });
    let fhealed = false;
    for (let i = 0; i < 30 && !fhealed; i++) {
      await sleep(500);
      fhealed = await A.evaluate(() => {
        const v = document.querySelector('.wp-vbox .wp-tile video');
        return !!v && !v.paused;
      });
    }
    ck('float: a paused tile plays again by itself', fhealed);
    // a pop-out (picture-in-picture) whose "leave" never arrived: the window must come back
    await A.evaluate(() =>
      document.querySelector('.wp-vbox .wp-tile video').dispatchEvent(new Event('enterpictureinpicture'))
    );
    await sleep(300);
    const pipHidden = await A.evaluate(() => document.querySelectorAll('.wp-vbox.wp-box--hidden').length);
    let pipBack = false;
    for (let i = 0; i < 20 && !pipBack; i++) {
      await sleep(500);
      pipBack = await A.evaluate(() => document.querySelectorAll('.wp-vbox.wp-box--hidden').length === 0);
    }
    ck('float: a stale pop-out (no leave event) gets its window back', pipBack, { pipHidden, pipBack });
    let pipEv = null;
    for (let i = 0; i < 10 && !pipEv; i++) {
      await sleep(500);
      pipEv = (await calls()).events.find(e => e.ev === 'tile-heal' && /pip-stale/.test(e.detail || ''));
    }
    ck('float: the stale pop-out is in the call telemetry', !!pipEv, pipEv);
    await layout('sidebar');
    await sleep(1500);
    // priority: Cameras first is per viewer, persisted, and reaches the snapshot
    ck(
      'priority: Cameras first',
      await A.evaluate(() => {
        __wpCall.setPrio('cams');
        const ok = __wpCall.snapshot().prio === 'cams' && localStorage.getItem('wp_call_prio') === 'cams';
        __wpCall.setPrio('movie');
        return ok && __wpCall.snapshot().prio === 'movie';
      })
    );
  }
  if (part('restart')) {
    // server restart mid-call
    const saidBefore = await Promise.all(all.map(p => said(p)));
    srv.kill('SIGKILL');
    await sleep(3000);
    await startServer(); // same port, all state gone
    await sleep(12000); // overlay backoff reconnect + call-join resume
    const t2 = await Promise.all(all.map(tiles));
    ck(
      'tiles still live after a server restart',
      t2.every((x, i) => x.length === want && x.every((v, j) => v.w > 0 && v.t > t1[i][j].t)),
      t2
    );
    ck('button back to In call after restart', (await btnState(B)).startsWith('in '), await btnState(B));
    const saidAfter = await Promise.all(all.map(p => said(p)));
    ck(
      'call pop-ups: a server restart rebuilding the call says nothing',
      saidAfter.every((x, i) => x.length === saidBefore[i].length),
      saidAfter.map((x, i) => x.slice(saidBefore[i].length))
    );
    ck(
      'no duplicate peers after restart',
      (await Promise.all(all.map(peers))).every(x => x.length === want),
      await Promise.all(all.map(peers))
    );
    const cj2 = await calls();
    ck(
      'telemetry after restart: the cut session was rebuilt from the file and labelled',
      cj2.recent.some(s => s.cut && s.joins === users.length),
      cj2.recent.map(s => [s.cut, s.joins])
    );
    ck(
      'telemetry after restart: the resumed call is flagged as starting right after a restart',
      cj2.live.length === 1 && cj2.live[0].afterRestart === true,
      cj2.live.map(s => s.afterRestart)
    );
    // lip sync backstop: a pair that stays out of sync is rebuilt by itself (forced: with these
    // settings every sample counts as off), reported, and the cameras come back in one stream
    await A.evaluate(() => {
      const AV = window.__WP_CALL_TEST__.AV;
      AV.saved = [AV.badMs, AV.n];
      AV.badMs = -1;
      AV.n = 3;
    });
    let avEv = null;
    for (let i = 0; i < 20 && !avEv; i++) {
      await sleep(500);
      avEv = (await calls()).events.find(e => e.ev === 'av-heal' && e.user === 'Alice');
    }
    await A.evaluate(() => {
      const AV = window.__WP_CALL_TEST__.AV;
      AV.badMs = AV.saved[0];
      AV.n = AV.saved[1];
    });
    ck(
      'lip sync backstop: the off pair is rebuilt and reported',
      !!avEv && /^skew -?\d+ ms$/.test(avEv.detail || ''),
      avEv
    );
    let avBack = false;
    for (let i = 0; i < 40 && !avBack; i++) {
      await sleep(500);
      const t = await Promise.all(all.map(tiles));
      avBack = t.every(x => x.length === want && x.every(v => v.w > 0));
    }
    ck('lip sync backstop: every page shows live camera tiles again', avBack, await Promise.all(all.map(tiles)));
    const ms2 = await Promise.all(all.map(msids));
    ck('lip sync backstop: the rebuilt pairs are in one stream too', grouped(ms2), ms2);
    await sleep(4000);
    const avHeals = (await calls()).events.filter(e => e.ev === 'av-heal');
    ck(
      'lip sync backstop: once per pair (then it waits AV.gapMs)',
      avHeals.length >= 1 && avHeals.length <= want,
      avHeals.map(e => e.user + ': ' + e.detail)
    );
    // a reload mid-call rejoins by itself (no click: the page has no user activation), camera kept
    const saidReload = (await said(A)).length;
    await B.reload();
    await B.waitForFunction(() => window.__wpCall && __wpCall.snapshot().inCall, null, { timeout: 20000 }).catch(
      () => {}
    );
    ck(
      'reload: B is back in the call without clicking',
      await B.evaluate(() => !!(window.__wpCall && __wpCall.snapshot().inCall))
    );
    ck(
      'reload: B rejoined with its camera on',
      await B.evaluate(() => !!(window.__wpCall && __wpCall.snapshot().local.cam))
    );
    let rj = false;
    for (let i = 0; i < 40 && !rj; i++) {
      await sleep(500);
      const t = await Promise.all(all.map(tiles));
      rj = t.every(x => x.length === want && x.every(v => v.w > 0));
    }
    ck('reload: every page shows live camera tiles again', rj, await Promise.all(all.map(tiles)));
    await sleep(11000); // past the wait a leave gets
    ck(
      'call pop-ups: a reload (out and back in) says nothing',
      (await said(A)).length === saidReload,
      (await said(A)).slice(saidReload)
    );
    ck(
      'reload: the rejoin is in the call telemetry',
      (await calls()).events.some(e => e.user === 'Bob' && e.ev === 'rejoin'),
      (await calls()).events.map(e => e.user + ':' + e.ev).slice(-6)
    );
    // a deliberate Leave spends the mark: the next reload stays out
    await B.click('.wp-btn').catch(() => {});
    await B.evaluate(() => __wpCall.leave('e2e'));
    await B.reload();
    await sleep(5000);
    ck(
      'reload after a deliberate leave: B stays out',
      await B.evaluate(() => !!(window.__wpCall && !__wpCall.snapshot().inCall))
    );
    await B.waitForFunction(
      () => {
        const b = document.querySelector('.wp-btn');
        return !!b;
      },
      null,
      { timeout: 15000 }
    );
    if (!(await B.$('[data-wp="callbtn"]:not([hidden])'))) await B.click('.wp-btn');
    await B.waitForFunction(
      () => {
        const b = document.querySelector('[data-wp="callbtn"]');
        return b && !b.hidden;
      },
      null,
      { timeout: 15000 }
    );
    await B.click('[data-wp="callbtn"]');
    await B.click('[data-wp="callbtncam"]');
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      const t = await Promise.all(all.map(tiles));
      if (t.every(x => x.length === want && x.every(v => v.w > 0))) break;
    }
    // an insecure (http://) page has no navigator.mediaDevices: Join must say so, not do nothing
    {
      const ctx = await cr.newContext({ viewport: { width: 1100, height: 760 } });
      await ctx.addInitScript(() => {
        Object.defineProperty(window, 'isSecureContext', { get: () => false });
        Object.defineProperty(Navigator.prototype, 'mediaDevices', { get: () => undefined, configurable: true });
        try {
          localStorage.setItem('wp_dock_hide', '0');
        } catch (e) {}
      });
      const D = await ctx.newPage();
      await D.goto(SHELLS + '/?u=Dan');
      await D.waitForFunction(() => !!document.querySelector('.wp-btn'), null, { timeout: 15000 });
      await D.click('.wp-btn');
      await D.waitForFunction(
        () => {
          const b = document.querySelector('[data-wp="callbtn"]');
          return b && !b.hidden;
        },
        null,
        { timeout: 15000 }
      );
      await D.click('[data-wp="callbtn"]');
      await D.click('[data-wp="callbtnvoice"]');
      await sleep(1500);
      const said = await D.evaluate(
        () =>
          [].map.call(document.querySelectorAll('.wp-notice'), e => e.textContent).filter(t => /secure page/.test(t))
            .length > 0
      );
      ck('insecure page: Join explains the https:// requirement (a notice)', said);
      ck(
        'insecure page: the failed join is reported',
        (await calls()).events.some(
          e => e.user === 'Dan' && e.ev === 'join-fail' && /InsecureContext/.test(e.err || '')
        ),
        (await calls()).events.filter(e => e.user === 'Dan')
      );
      await ctx.close();
    }
  }
  // camera rotation over real WebRTC: A shows 1 camera -> the hidden person's sender stops
  // sending video to A (tier 0 on THAT pair only); back to All -> both send again
  if (C && part('big')) {
    const aId = await A.evaluate(() => __wpCall.snapshot().id);
    const sendTo = p =>
      p.evaluate(id => {
        const pr = __wpCall._debug.peers()[id];
        return pr ? pr.applied.v : null;
      }, aId);
    const setMax = async v => {
      await A.click('[data-wp="settings"]');
      await A.selectOption('[data-wp="setcammax"]', v);
      await A.click('#wp-settings-close');
    };
    await setMax('1');
    let tv = [];
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      tv = [await sendTo(B), await sendTo(C)];
      if (tv.filter(v => v === 0).length === 1) break;
    }
    ck('rotation: Cameras shown = 1 -> one tile on A', (await tiles(A)).length === 1, await tiles(A));
    ck(
      'rotation: the hidden camera stops sending to A (that pair only)',
      tv.filter(v => v === 0).length === 1 && tv.some(v => v > 0),
      tv
    );
    ck(
      'rotation: A offers the hidden one in a "+1" chip',
      (await A.$eval('[data-wp="camsmore"]', b => b.textContent + ' ' + b.getAttribute('data-wp-icon-after')).catch(
        () => ''
      )) === '+1 videocam'
    );
    await setMax('0');
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      tv = [await sendTo(B), await sendTo(C)];
      if (tv.every(v => v > 0)) break;
    }
    let back = false;
    for (let i = 0; i < 20 && !back; i++) {
      await sleep(500);
      const t = await tiles(A);
      back = t.length === 2 && t.every(v => v.w > 0);
    }
    ck('rotation: All -> both send to A again and both tiles are live', tv.every(v => v > 0) && back, [
      tv,
      await tiles(A)
    ]);
  }
  // ---- pure call (spec 2026-10-10): A puts Bob alone on a 1080p stage -> Bob's camera goes to
  // 1080p and sends A 1080 lines; off again -> back under 720p, the camera back to 720p ----
  if (part('big')) {
    const aId = await A.evaluate(() => __wpCall.snapshot().id);
    const toA = () =>
      B.evaluate(id => {
        const pr = __wpCall._debug.peers()[id];
        const t = __wpCall._debug.S.local && __wpCall._debug.S.local.getVideoTracks()[0];
        return {
          tier: pr ? pr.applied.v : null,
          capH: __wpCall.snapshot().capH,
          camH: t ? t.getSettings().height : null
        };
      }, aId);
    const bId = await B.evaluate(() => __wpCall.snapshot().id);
    const inFromB = () =>
      A.evaluate(id => {
        const pr = __wpCall._debug.peers()[id];
        return pr && pr.inTier ? pr.inTier.height : 0;
      }, bId);
    await A.setViewportSize({ width: 1920, height: 1080 });
    if (await A.evaluate(() => document.body.classList.contains('wp-chat-docked'))) await A.click('[data-wp="close"]');
    await A.click('[data-wp="settings"]');
    await A.selectOption('[data-wp="setcammax"]', '1');
    await A.selectOption('.wp-person[data-user="Bob"] .wp-person-pick', 'pin');
    await A.click('#wp-settings-close');
    const healsPure = (await calls()).events.filter(e => e.ev === 'tile-heal').length;
    await A.click('[data-wp="callpure"]');
    await sleep(500);
    const stage = await A.evaluate(() => {
      const s = document.querySelector('.wp-stage'),
        t = s && s.querySelector('.wp-tile--staged');
      return {
        on: document.body.classList.contains('wp-pure'),
        w: s && s.getBoundingClientRect().width,
        tileH: t ? Math.round(t.getBoundingClientRect().height) : 0,
        name: t && t.querySelector('.wp-tile-name').textContent
      };
    });
    ck(
      "pure: A's stage fills the window with Bob large",
      stage.on && stage.w === 1920 && stage.tileH > 900 && stage.name === 'Bob',
      stage
    );
    ck(
      'pure: no movie playing -> no pause request',
      !(await calls()).events.some(e => e.user === 'Alice' && e.ev === 'pure' && /paused/.test(e.detail || ''))
    );
    // it's the whole call's mode: Bob (Chrome) and Cara (WebKit) switch with Alice, and are told
    const purePages = () =>
      Promise.all(
        all
          .slice(1)
          .map(p =>
            p.evaluate(
              () =>
                document.body.classList.contains('wp-pure') &&
                document.querySelectorAll('.wp-stage .wp-tile--staged').length > 0
            )
          )
      );
    let others = [];
    for (let i = 0; i < 20; i++) {
      await sleep(300);
      others = await purePages();
      if (others.every(Boolean)) break;
    }
    ck('pure: everyone in the call switches with Alice', others.every(Boolean), others);
    const told = await B.evaluate(() =>
      ((window.__WATCHPARTY_TEST__ || {}).notices || []).map(n => n.text).join(' | ')
    ); // (pop-ups since 10-31)
    ck('pure: the others are told who switched', /Alice switched the call to pure call/.test(told), told.slice(-160));
    let s1 = null,
      inH = 0;
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      s1 = await toA();
      inH = await inFromB();
      if (s1.tier === 4 && s1.capH === 1080 && inH >= 1000) break;
    }
    ck('pure: Bob sends A the 1080p tier', s1.tier === 4, s1);
    ck("pure: Bob's camera raised to 1080p for it", s1.capH === 1080 && s1.camH === 1080, s1);
    ck('pure: 1080 lines arrive at A', inH >= 1000, inH);
    const pureHeals = (await calls()).events.filter(e => e.ev === 'tile-heal');
    ck(
      'pure: the camera watchdog leaves the stage alone (no heals)',
      pureHeals.length === healsPure,
      pureHeals.map(e => e.user + ': ' + e.detail)
    );
    await A.click('[data-wp="callpure"]');
    let s2 = null;
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      s2 = await toA();
      if (s2.tier !== null && s2.tier <= 3) break;
    }
    ck('pure off: Bob back to at most 720p for A', s2.tier !== null && s2.tier <= 3, s2);
    for (let i = 0; i < 20; i++) {
      await sleep(300);
      others = await purePages();
      if (!others.some(Boolean)) break;
    }
    ck('pure off: everyone back to their own layout', !others.some(Boolean), others);
    for (let i = 0; i < 45; i++) {
      await sleep(1000);
      s2 = await toA();
      if (s2.capH === 720 && s2.camH === 720) break;
    }
    ck("pure off: Bob's camera back to 720p after the hold", s2.capH === 720 && s2.camH === 720, s2);
    await A.click('[data-wp="settings"]');
    await A.selectOption('.wp-person[data-user="Bob"] .wp-person-pick', '');
    await A.selectOption('[data-wp="setcammax"]', '0');
    await A.click('#wp-settings-close');
    await A.setViewportSize({ width: 1100, height: 760 });
  }
  // ---- video in a new tab (the dock's ↗): A's pictures move into a tab of their own and keep
  // playing there (real streams across documents), none left on A's page; the call stays up;
  // closing that tab brings them home, live; and it is drawn in the room's colors, following a change ----
  if (part('big')) {
    // (this page has no room.js: what room/parts/colors.tsx does with the room's colors)
    const colors = (accent, base) =>
      A.evaluate(
        c => {
          document.documentElement.style.setProperty('--wp-dark-accent-rgb', c[0]);
          document.documentElement.style.setProperty('--wp-dark-base-rgb', c[1]);
          window.dispatchEvent(new CustomEvent('wp-theme'));
        },
        [accent, base]
      );
    await colors('147, 181, 255', '13, 17, 24');
    const healsPop = (await calls()).events.filter(e => e.ev === 'tile-heal').length;
    const [pop] = await Promise.all([A.waitForEvent('popup'), A.click('[data-wp="callpop"]')]);
    const popTiles = () =>
      pop.$$eval('.wp-popstage .wp-tile:not(.wp-tile--self) video', vs =>
        vs.map(v => ({ w: v.videoWidth, t: +v.currentTime.toFixed(1) }))
      );
    let pt0 = [],
      pt1 = [];
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      pt0 = await popTiles();
      if (pt0.length === want && pt0.every(v => v.w > 0)) break;
    }
    await sleep(1500);
    pt1 = await popTiles();
    ck(`pop-out: ${want} live pictures in the new tab`, pt0.length === want && pt0.every(v => v.w > 0), pt0);
    ck('pop-out: they keep playing there', pt1.length === want && pt1.every((v, i) => v.t > pt0[i].t), [pt0, pt1]);
    ck(
      "pop-out: none left on A's page",
      (await tiles(A)).length === 0 && (await A.evaluate(() => document.body.classList.contains('wp-callpop')))
    );
    ck(
      'pop-out: the call stays up',
      (await peers(A)).every(s => s === 'connected+v'),
      await peers(A)
    );
    const popColors = () =>
      pop.evaluate(() => {
        const s = getComputedStyle(document.documentElement);
        return [s.getPropertyValue('--wp-accent'), s.getPropertyValue('--wp-bg')].join(' ');
      });
    const first = await popColors();
    ck("pop-out: the tab is in the room's colors", first === 'rgb(147, 181, 255) rgb(13, 17, 24)', first);
    await colors('247, 161, 207', '14, 30, 61');
    const then = await popColors();
    ck('pop-out: ...and follows a change', then === 'rgb(247, 161, 207) rgb(14, 30, 61)', then);
    await colors('', '');
    ck('pop-out: the tab is titled', (await pop.title()) === 'Watch party: call video', await pop.title());
    await pop.close();
    let home = [];
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      home = await tiles(A);
      if (home.length === want && home.every(v => v.w > 0)) break;
    }
    const h0 = await tiles(A);
    await sleep(1500);
    const h1 = await tiles(A);
    ck(
      "pop-out closed: the pictures are back on A's page, live",
      home.length === want && h1.every((v, i) => v.w > 0 && v.t > h0[i].t),
      [h0, h1]
    );
    ck(
      'pop-out closed: the ↗ button is up again',
      await A.$eval(
        '[data-wp="callpop"]',
        b => b.getAttribute('aria-pressed') === 'false' && !document.body.classList.contains('wp-callpop')
      )
    );
    const popHeals = (await calls()).events.filter(e => e.ev === 'tile-heal');
    ck(
      'pop-out: the camera watchdog heals nothing',
      popHeals.length === healsPop,
      popHeals.map(e => e.user + ': ' + e.detail)
    );
  }
  // ---- a free link (2026-10-31): A plays a party copy and nothing downloads -> A's ceiling is
  // 1080p outside pure call: Bob big in A's video tab (1920x1080) is sent 1080p; a copy download
  // starting brings him back under 720p. The copy is faked: a getter stall-telemetry can't overwrite ----
  if (part('big')) {
    await A.evaluate(() => {
      window.__e2eSrc = 'copy';
      window.__e2eJob = null;
      Object.defineProperty(window, '__wpPlayHealth', {
        configurable: true,
        set: function () {},
        get: function () {
          return {
            t: Date.now(),
            srcKind: window.__e2eSrc,
            playing: true,
            ahead: 300,
            ingestRate: 1,
            stalled: false,
            stalledAt: 0
          };
        }
      });
      // (party copies off: the overlay's Settings asks enabled())
      window.__wpLocalCopy = window.__wpLocalCopy || { enabled: () => false };
      window.__wpLocalCopy.job = function () {
        return window.__e2eJob;
      };
    });
    const aId = await A.evaluate(() => __wpCall.snapshot().id),
      bId = await B.evaluate(() => __wpCall.snapshot().id);
    const toA = () =>
      B.evaluate(id => {
        const pr = __wpCall._debug.peers()[id];
        const t = __wpCall._debug.S.local && __wpCall._debug.S.local.getVideoTracks()[0];
        return {
          tier: pr ? pr.applied.v : null,
          capH: __wpCall.snapshot().capH,
          camH: t ? t.getSettings().height : null
        };
      }, aId);
    const inFromB = () =>
      A.evaluate(id => {
        const pr = __wpCall._debug.peers()[id];
        return pr && pr.inTier ? pr.inTier.height : 0;
      }, bId);
    await A.click('[data-wp="settings"]');
    await A.selectOption('[data-wp="setcammax"]', '1');
    await A.selectOption('.wp-person[data-user="Bob"] .wp-person-pick', 'pin');
    await A.click('#wp-settings-close');
    const [pop] = await Promise.all([A.waitForEvent('popup'), A.click('[data-wp="callpop"]')]);
    await pop.setViewportSize({ width: 1920, height: 1080 });
    let free = false;
    for (let i = 0; i < 10 && !free; i++) {
      await sleep(500);
      free = await A.evaluate(() => __wpCall.snapshot().free);
    }
    ck('free link: A on a copy, nothing downloading -> free', free);
    ck('free link: not pure call', !(await A.evaluate(() => __wpCall.snapshot().pure)));
    let s1 = null,
      inH = 0;
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      s1 = await toA();
      inH = await inFromB();
      if (s1.tier === 4 && s1.capH === 1080 && inH >= 1000) break;
    }
    ck("free link: Bob big in A's video tab is sent 1080p", s1.tier === 4, s1);
    ck("free link: Bob's camera raised to 1080p for it", s1.capH === 1080 && s1.camH === 1080, s1);
    ck('free link: 1080 lines arrive at A', inH >= 1000, inH);
    await A.evaluate(() => {
      window.__e2eJob = { itemId: 'next-episode' };
    });
    let s2 = null;
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      s2 = await toA();
      if (s2.tier !== null && s2.tier <= 3) break;
    }
    ck('free link: a copy downloading -> not free', !(await A.evaluate(() => __wpCall.snapshot().free)));
    ck('free link: ...and Bob back to at most 720p for A', s2.tier !== null && s2.tier <= 3, s2);
    await pop.close();
    await A.evaluate(() => {
      delete window.__wpPlayHealth;
      window.__e2eJob = null;
    });
    await A.click('[data-wp="settings"]');
    await A.selectOption('.wp-person[data-user="Bob"] .wp-person-pick', '');
    await A.selectOption('[data-wp="setcammax"]', '0');
    await A.click('#wp-settings-close');
    // the photos step below expects 720p cameras: wait out the 30 s capture hold
    for (let i = 0; i < 45 && part('photos'); i++) {
      await sleep(1000);
      const s = await toA();
      if (s.capH === 720 && s.camH === 720) break;
    }
  }
  // ---- call photos: off by default; everyone on -> A photographs Bob (Chrome) and Cara (WebKit)
  // at their cameras' best, saved as a file; the subject sees it; one person off -> no shutter ----
  if (part('photos')) {
    const jpegSize = buf => {
      for (let i = 2; i < buf.length - 9;) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const m = buf[i + 1];
        if (m >= 0xc0 && m <= 0xc2) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        i += 2 + buf.readUInt16BE(i + 2);
      }
      return null;
    };
    const shutters = () =>
      A.$$eval('.wp-tile:not(.wp-tile--self)', ts =>
        ts.map(t => ({
          name: t.querySelector('.wp-tile-name').textContent,
          shown: !t.querySelector('[data-wp="shot"]').hidden
        }))
      );
    ck(
      'photos: off by default -> no shutter',
      (await shutters()).every(s => !s.shown),
      await shutters()
    );
    // another page of Bob's browser has his camera too: Chrome says yes to 1080p then, and leaves it as it was
    const holder = await (await cr2.newContext()).newPage();
    await holder.goto(SHELLS + '/?u=Holder');
    await holder.evaluate(async () => {
      window.held = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
    });
    await A.click('[data-wp="settings"]');
    await A.check('[data-wp="setphotos"]');
    await A.click('#wp-settings-close');
    for (const p of all.slice(1)) await p.evaluate(() => __wpCall.setPhotos(true));
    let sh = [];
    for (let i = 0; i < 20; i++) {
      await sleep(300);
      sh = await shutters();
      if (sh.length === want && sh.every(s => s.shown)) break;
    }
    ck('photos: everyone on -> a shutter on every camera', sh.length === want && sh.every(s => s.shown), sh);
    // ...and every camera is held at 1080p (a photo of a 1080p camera is then a frame already there)
    // while every link still gets its own tier
    const camH = p =>
      p.evaluate(() => {
        const t = __wpCall._debug.S.local.getVideoTracks()[0];
        return { capH: __wpCall.snapshot().capH, camH: t.getSettings().height };
      });
    let held = [];
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      held = await Promise.all([A, B].map(camH));
      if (held.every(h => h.capH === 1080)) break;
    }
    ck(
      "photos on: Bob's camera, also open elsewhere, stays at 720p",
      held[1].capH === 1080 && held[1].camH === 720,
      held
    );
    await holder.context().close(); // (asked again, it goes up now)
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      held = await Promise.all([A, B].map(camH));
      if (held.every(h => h.capH === 1080 && h.camH === 1080)) break;
    }
    ck(
      'photos on: the cameras are held at 1080p',
      held.every(h => h.capH === 1080 && h.camH === 1080),
      held
    );
    // what goes out on each link: its tier re-applied for the bigger camera, at most 720 lines
    const sent = p =>
      p.evaluate(() =>
        Promise.all(
          Object.values(__wpCall._debug.peers()).map(pr =>
            pr.pc.getStats().then(r => {
              const l = [];
              r.forEach(x => l.push(x));
              return { tier: pr.applied.v, outH: window.__WP_CALL_TEST__.collectStats(l).outH };
            })
          )
        )
      );
    let out = [];
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      out = await Promise.all([A, B].map(sent));
      if (out.every(x => x.every(o => o.tier >= 0 && o.tier <= 3 && o.outH > 0 && o.outH <= 720))) break;
    }
    ck(
      'photos on: every link still gets its own tier, at most 720p (nobody shows a camera big)',
      out.every(x => x.every(o => o.tier >= 0 && o.tier <= 3 && o.outH > 0 && o.outH <= 720)),
      out
    );
    const shoot = async name => {
      const btn = `.wp-tile:not(.wp-tile--self):has(.wp-tile-name:text-is("${name}")) [data-wp="shot"]`;
      const [dl] = await Promise.all([A.waitForEvent('download', { timeout: 25000 }), A.click(btn)]);
      const file = await dl.path();
      return { name: dl.suggestedFilename(), size: jpegSize(require('fs').readFileSync(file)), file };
    };
    const camB = await B.evaluate(() => {
      const t = __wpCall._debug.S.local.getVideoTracks()[0],
        c = t.getCapabilities ? t.getCapabilities() : {};
      return { max: c.height && c.height.max, cur: t.getSettings().height };
    });
    const pb = await shoot('Bob').catch(e => ({ err: e.message }));
    ck(
      "photos: A's photo of Bob saved as a JPEG named for him",
      /^watchparty-Bob-\d{8}-\d{6}\.jpg$/.test(pb.name || '') && !!pb.size,
      pb
    );
    ck(
      "photos: taken at Bob's camera's best, not the stream's 720p",
      !!pb.size && pb.size.h > camB.cur && pb.size.h >= Math.min(camB.max || 0, 2160) - 2,
      { photo: pb.size, cam: camB }
    );
    const bSaw = await B.evaluate(() =>
      [].map.call(document.querySelectorAll('.wp-shot'), e => e.textContent).join(' | ')
    );
    ck('photos: Bob is shown the photo A took of him', /Alice took a photo of you/.test(bSaw), bSaw);
    const bVideo = await B.evaluate(() => {
      const t = __wpCall._debug.S.local.getVideoTracks()[0];
      return t.getSettings().height;
    });
    ck("photos: Bob's camera back at the call size afterwards", bVideo === camB.cur, [bVideo, camB.cur]);
    if (C) {
      await sleep(2200); // one request per photographer every 2 s
      const pc = await shoot('Cara').catch(e => ({ err: e.message }));
      ck(
        'photos: a subject without ImageCapture (WebKit, Firefox) answers with a JPEG',
        !!pc.size && pc.size.w > 0,
        pc
      );
    }
    let pev = [];
    for (let i = 0; i < 10; i++) {
      await sleep(500);
      pev = (await calls()).events.filter(e => e.ev === 'photo');
      if (pev.some(e => e.user === 'Bob' && /^of-me/.test(e.detail))) break;
    }
    ck(
      'photos: telemetry has the photo and how long it took, both sides, no image data',
      pev.some(e => e.user === 'Alice' && /^taken \d+x\d+ \d+ms$/.test(e.detail)) &&
        pev.some(e => e.user === 'Bob' && /^of-me \d+x\d+ \d+ms( p2p)?$/.test(e.detail)) &&
        pev.every(e => (e.detail || '').length < 60),
      pev.map(e => e.user + ':' + e.detail)
    );
    // both on current code, mesh: the JPEG went on the pair's photo channel, not through the chat socket
    ck(
      'photos: Chrome to Chrome, the bytes go peer to peer',
      pev.some(e => e.user === 'Bob' && / p2p$/.test(e.detail)),
      pev.map(e => e.user + ':' + e.detail)
    );
    ck(
      'photos: none came out dark (the subject waits for a lit, settled frame)',
      !pev.some(e => / dark$/.test(e.detail || '')),
      pev.map(e => e.user + ':' + e.detail)
    );
    // a pair without its photo channel: the photo comes over the server, in base64 parts, and is whole. (The fake
    // camera's flat picture is one part, 80 KB; with a real one's grain it is several.)
    await A.evaluate(id => __wpCall._debug.peers()[id].photoCh.close(), await B.evaluate(() => __wpCall.snapshot().id));
    await B.evaluate(() => {
      const grab = ImageCapture.prototype.grabFrame;
      ImageCapture.prototype.grabFrame = async function () {
        const frame = await grab.call(this),
          pic = new OffscreenCanvas(frame.width, frame.height),
          g = pic.getContext('2d'),
          grain = new ImageData(1000, 600);
        g.drawImage(frame, 0, 0);
        for (let i = 0; i < grain.data.length; i++) grain.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
        g.putImageData(grain, 0, 0);
        return pic.transferToImageBitmap();
      };
    });
    await sleep(2200);
    const ps = await shoot('Bob').catch(e => ({ err: e.message }));
    const whole =
      ps.file &&
      (await A.evaluate(
        async b64 => {
          const jpeg = await (await fetch('data:image/jpeg;base64,' + b64)).blob();
          return createImageBitmap(jpeg).then(
            pic => ({ w: pic.width, h: pic.height }),
            () => null
          );
        },
        require('fs').readFileSync(ps.file, 'base64')
      ));
    const bytes = ps.file ? require('fs').statSync(ps.file).size : 0;
    ck(
      'photos: one that comes over the server, in several parts, is whole, at the same size',
      !!whole && !!pb.size && whole.w === pb.size.w && whole.h === pb.size.h && bytes > 400000,
      { ps, whole, bytes }
    );
    let ofBob = [];
    for (let i = 0; i < 10 && ofBob.length < 2; i++) {
      await sleep(500);
      ofBob = (await calls()).events.filter(e => e.user === 'Bob' && /^of-me/.test(e.detail || '')).map(e => e.detail);
    }
    ck('photos: ...and it did come that way', ofBob.length === 2 && ofBob.some(d => /ms$/.test(d)), ofBob);
    await B.evaluate(() => __wpCall.setPhotos(false));
    for (let i = 0; i < 20; i++) {
      await sleep(300);
      sh = await shutters();
      if (sh.every(s => !s.shown)) break;
    }
    ck(
      "photos: one person off -> nobody's shutter",
      sh.every(s => !s.shown),
      sh
    );
    const forced = await A.evaluate(() => {
      const id = Object.keys(__wpCall.snapshot().peers)[0];
      return __wpCall.takePhoto(id).then(
        () => 'taken',
        e => e.reason
      );
    });
    ck('photos: and a forced request is refused', forced === 'not-everyone', forced);
    for (let i = 0; i < 45; i++) {
      await sleep(1000);
      held = await Promise.all([A, B].map(camH));
      if (held.every(h => h.capH === 720 && h.camH === 720)) break;
    }
    ck(
      'photos off: the cameras go back to 720p after the hold',
      held.every(h => h.capH === 720 && h.camH === 720),
      held
    );
  }
  await A.screenshot({ path: path.join(OUT, 'e2e-A.png') });
  if (C) await C.screenshot({ path: path.join(OUT, `e2e-C-${THIRD.toLowerCase()}.png`) });
  await cr.close();
  await cr2.close();
  if (wk) await wk.close();
  srv.kill();
  shells.kill();
  console.log(fails.length ? 'E2E FAIL: ' + fails.join('; ') : 'E2E OK');
  process.exit(fails.length ? 1 : 0);
})().catch(e => {
  console.error('ERR', e.message);
  try {
    srv.kill();
    shells.kill();
  } catch (x) {}
  process.exit(1);
});
