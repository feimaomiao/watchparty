// Direct (browser to browser) vs relayed (through a TURN server) — the same 2-person call measured
// both ways between this machine and a second one reached over ssh. Manual, needs:
//   * the second machine ($BENCH_SSH, an ssh destination): Playwright's Chromium in ~/wpbench-tmp
//     (npm i playwright; npx playwright install chromium) and node on its PATH for a non-interactive ssh command
//   * a TURN server (coturn) at $TURN_HOST, user "wpbench", password in $TURN_PW (on the second
//     machine, if its CPU column should mean anything)
//   Pages load over loopback on BOTH machines (the second's through ssh reverse tunnels), so each is a
//   secure context without flags and nothing is exposed on the network; the MEDIA path is
//   whatever ICE picks between the two machines (direct) or the TURN server (relay).
// Both callers are pinned to 720p (the display-sized cap would otherwise throttle the comparison).
// Usage (repo root): BENCH_SSH=user@host TURN_HOST=<ip> TURN_PW=... node tests/e2e_call/relay_bench.js [seconds]
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'),
  path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const SRV = path.join(__dirname, 'servers.py');
const TURN = process.env.TURN_HOST,
  PW = process.env.TURN_PW,
  REMOTE = process.env.BENCH_SSH;
const MEASURE_S = +(process.argv[2] || 45);
if (!TURN || !PW || !REMOTE) {
  console.error('need BENCH_SSH, TURN_HOST, TURN_PW');
  process.exit(2);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ARGS = [
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--mute-audio',
  '--autoplay-policy=no-user-gesture-required'
];

function startRemoteBrowser() {
  // launchServer on the second machine (loopback there), reached through an ssh tunnel
  const js =
    "const {chromium}=require('playwright');chromium.launchServer({headless:true,host:'127.0.0.1',port:9333,args:" +
    JSON.stringify(ARGS) +
    "}).then(s=>console.log('WS '+s.wsEndpoint()))";
  // -L: drive its browser from here; -R: its "localhost:8810/8797" are this machine's test servers
  const p = spawn(
    'ssh',
    [
      '-o',
      'ExitOnForwardFailure=yes',
      '-L',
      '9333:127.0.0.1:9333',
      '-R',
      '8810:127.0.0.1:8810',
      '-R',
      '8797:127.0.0.1:8797',
      REMOTE,
      'cd ~/wpbench-tmp && exec node -e ' + JSON.stringify(js)
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  return new Promise((resolve, reject) => {
    let buf = '';
    p.stdout.on('data', d => {
      buf += d;
      const m = buf.match(/WS (ws:\/\/\S+)/);
      if (m) resolve({ proc: p, ws: m[1] });
    });
    p.stderr.on('data', d => {
      if (/error/i.test(String(d))) console.error('remote:', String(d).trim());
    });
    setTimeout(() => reject(new Error('remote browser did not start')), 30000);
  });
}
function turnCpu() {
  try {
    return +execFileSync('ssh', [REMOTE, 'ps -o %cpu= -p $(pgrep -f bin/turnserver | head -1)']).toString().trim();
  } catch (e) {
    return null;
  }
}

async function sampleStats(page) {
  return page.evaluate(async () => {
    const pr = Object.values(__wpCall._debug.peers())[0];
    if (!pr) return null;
    const byId = {},
      list = [];
    (await pr.pc.getStats()).forEach(s => {
      byId[s.id] = s;
      list.push(s);
    });
    const out = { t: Date.now() };
    let pair = null;
    list.forEach(s => {
      if (s.type === 'transport' && s.selectedCandidatePairId) pair = byId[s.selectedCandidatePairId];
    });
    if (!pair)
      list.forEach(s => {
        if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
      });
    if (pair) {
      const lc = byId[pair.localCandidateId] || {},
        rc = byId[pair.remoteCandidateId] || {};
      out.rtt = pair.currentRoundTripTime;
      out.avail = pair.availableOutgoingBitrate;
      out.path = (lc.candidateType || '?') + '>' + (rc.candidateType || '?');
      const net = a => (!a ? '?' : /^100\./.test(a) ? 'tailnet' : /^(10|192\.168|172)\./.test(a) ? 'lan' : 'other');
      out.net = net(lc.address) + '>' + net(rc.address);
    }
    list.forEach(s => {
      if (s.type === 'inbound-rtp' && s.kind === 'video')
        Object.assign(out, {
          inBytes: s.bytesReceived,
          h: s.frameHeight,
          fps: s.framesPerSecond,
          freezes: s.freezeCount || 0,
          freezeS: s.totalFreezesDuration || 0,
          dropped: s.framesDropped || 0,
          recvV: s.packetsReceived,
          lostV: s.packetsLost
        });
      if (s.type === 'inbound-rtp' && s.kind === 'audio')
        Object.assign(out, {
          jitterA: s.jitter,
          recvA: s.packetsReceived,
          lostA: s.packetsLost,
          concealed: s.concealedSamples,
          samples: s.totalSamplesReceived
        });
      if (s.type === 'outbound-rtp' && s.kind === 'video')
        Object.assign(out, { outBytes: s.bytesSent, limit: s.qualityLimitationReason });
    });
    return out;
  });
}

async function run(mode, local, remote) {
  const ice =
    mode === 'relay'
      ? {
          iceServers: [{ urls: 'turn:' + TURN + ':3478?transport=udp', username: 'wpbench', credential: PW }],
          iceTransportPolicy: 'relay'
        }
      : null;
  const init = ice => {
    window.__wpCallIce = ice;
  };
  const open = async (browser, user, host) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.grantPermissions(['camera', 'microphone']);
    await ctx.addInitScript(init, ice);
    const p = await ctx.newPage();
    await p.goto('http://' + host + ':8810/?u=' + user);
    await p.waitForSelector('.wp-dock [data-wp="callbtn"]:not([hidden])', { timeout: 20000 });
    return p;
  };
  const A = await open(local, 'Alice', '127.0.0.1'),
    B = await open(remote, 'Bob', 'localhost');
  const t0 = Date.now();
  for (const p of [A, B]) {
    await p.click('.wp-dock [data-wp="callbtn"]');
    await p.click('.wp-dock [data-wp="callbtncam"]');
  }
  try {
    await A.waitForFunction(() => Object.values(__wpCall.snapshot().peers).some(p => p.state === 'connected'), null, {
      timeout: 30000
    });
  } catch (e) {
    // show why: ICE states and every candidate each side gathered/received
    for (const [n, p] of [
      ['local', A],
      ['remote', B]
    ])
      console.log(
        n,
        JSON.stringify(
          await p.evaluate(async () => {
            const pr = Object.values(__wpCall._debug.peers())[0];
            if (!pr) {
              const sn = __wpCall.snapshot();
              return {
                noPeer: true,
                inCall: sn.inCall,
                members: sn.members.map(m => m.user),
                secure: window.isSecureContext,
                md: !!navigator.mediaDevices,
                sys: ((window.__WATCHPARTY_TEST__ || {}).notices || []).map(n => n.text).slice(-3),
                ws: !!window.__WATCHPARTY_BASE && window.__WATCHPARTY_BASE
              };
            }
            const c = [];
            (await pr.pc.getStats()).forEach(s => {
              if (/candidate$/.test(s.type))
                c.push(s.type[0] + ':' + s.candidateType + ':' + s.address + ':' + s.protocol);
              if (s.type === 'candidate-pair') c.push('pair:' + s.state);
            });
            return { ice: pr.pc.iceConnectionState, conn: pr.pc.connectionState, gather: pr.pc.iceGatheringState, c };
          })
        )
      );
    throw e;
  }
  const connectMs = Date.now() - t0;
  // both pinned to 720p: no display-sized cap, and ask the other side for 720p
  for (const p of [A, B])
    await p.evaluate(() => {
      const C = __wpCall;
      C.setDisplayHeight = function () {};
      C._debug.S.displayV = 3;
      Object.values(C._debug.peers()).forEach(pr => {
        try {
          pr.ctl.send(JSON.stringify({ t: 'caps', down: { v: 3, a: 2 } }));
        } catch (e) {}
      });
    });
  await sleep(15000); // warm-up: bandwidth estimate + encoder ramp
  const a0 = await sampleStats(A),
    b0 = await sampleStats(B),
    cpu = [];
  const rows = { A: [], B: [] };
  for (let i = 0; i < MEASURE_S / 5; i++) {
    await sleep(5000);
    rows.A.push(await sampleStats(A));
    rows.B.push(await sampleStats(B));
    if (mode === 'relay') cpu.push(turnCpu());
  }
  const a1 = rows.A[rows.A.length - 1],
    b1 = rows.B[rows.B.length - 1];
  const side = (s0, s1, rs) => {
    const dt = (s1.t - s0.t) / 1000,
      med = xs => {
        xs = xs.filter(x => x != null).sort((p, q) => p - q);
        return xs.length ? xs[Math.floor(xs.length / 2)] : null;
      };
    const recv = s1.recvV - s0.recvV + (s1.recvA - s0.recvA),
      lost = s1.lostV - s0.lostV + (s1.lostA - s0.lostA);
    return {
      path: s1.path,
      net: s1.net,
      rttMs: med(rs.map(r => r.rtt)) * 1000,
      jitterMs: med(rs.map(r => r.jitterA)) * 1000,
      lossPct: recv + lost > 0 ? (lost * 100) / (recv + lost) : 0,
      inKbps: ((s1.inBytes - s0.inBytes) * 8) / dt / 1000,
      outKbps: ((s1.outBytes - s0.outBytes) * 8) / dt / 1000,
      availKbps: med(rs.map(r => r.avail)) / 1000,
      h: med(rs.map(r => r.h)),
      fps: med(rs.map(r => r.fps)),
      freezes: s1.freezes - s0.freezes,
      freezeS: s1.freezeS - s0.freezeS,
      dropped: s1.dropped - s0.dropped,
      concealedPct: s1.samples > s0.samples ? ((s1.concealed - s0.concealed) * 100) / (s1.samples - s0.samples) : 0,
      limit: s1.limit
    };
  };
  const res = {
    mode,
    connectMs,
    A: side(a0, a1, rows.A),
    B: side(b0, b1, rows.B),
    turnCpu: cpu.length ? Math.max(...cpu.filter(x => x != null)) : null
  };
  await A.context().close();
  await B.context().close();
  return res;
}

(async () => {
  const srv = spawn(PY, [SRV], { stdio: 'ignore' }),
    sh = spawn(PY, [SRV, 'shells'], { stdio: 'ignore' }); // loopback
  await sleep(3500);
  const rb = await startRemoteBrowser();
  const remote = await chromium.connect(rb.ws.replace(/:\/\/[^/]+/, '://127.0.0.1:9333'));
  const local = await chromium.launch({ channel: 'chrome', args: ARGS });
  const results = [];
  try {
    for (const mode of ['direct', 'relay', 'relay', 'direct']) {
      const r = await run(mode, local, remote);
      results.push(r);
      const f = (x, d) => (x == null || isNaN(x) ? '—' : (+x).toFixed(d === undefined ? 0 : d));
      const line = s =>
        `${s.path} ${s.net} rtt ${f(s.rttMs, 1)}ms jit ${f(s.jitterMs, 1)}ms loss ${f(s.lossPct, 2)}% in ${f(s.inKbps)}k out ${f(s.outKbps)}k avail ${f(s.availKbps)}k ${f(s.h)}p@${f(s.fps)} freezes ${s.freezes}/${f(s.freezeS, 1)}s drop ${s.dropped} conceal ${f(s.concealedPct, 2)}% lim ${s.limit}`;
      console.log(
        `${mode.padEnd(6)} connect ${r.connectMs} ms${r.turnCpu != null ? ' | relay cpu ' + r.turnCpu + '%' : ''}\n  local<-remote: ${line(r.A)}\n  remote<-local: ${line(r.B)}`
      );
    }
  } finally {
    await local.close();
    await remote.close();
    rb.proc.kill();
    srv.kill();
    sh.kill();
    fs.writeFileSync(path.join(require('os').tmpdir(), 'relay_bench.json'), JSON.stringify(results, null, 1));
  }
})().catch(e => {
  console.error('ERR', e.message);
  process.exit(1);
});
