// Spike S1 (2026-09-28 spec §6): a 3-person call through LiveKit on server, driven from this machine.
// Signaling reaches server's loopback-only :7880 through an ssh tunnel (in production: the watchparty
// proxy); MEDIA goes to server's tailnet IP (UDP 7882 / TCP 7881) exactly as it would for a guest.
// Checks: everyone receives everyone's camera; the path is a tailnet address; the publisher sends
// 3 simulcast layers; a LOW subscription really drops the received size; livekit-server CPU on server.
// Needs: livekit-server running on server, its key/secret in ~/livekit/keys there,
//        `npm install --no-save livekit-client` here. Usage: node tests/e2e_call/sfu_spike.js [people]
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const http = require('http'),
  crypto = require('crypto'),
  fs = require('fs'),
  path = require('path');
const N = +(process.argv[2] || 3);
// SFU_SIGNAL=wss://watchparty.<tailnet>/sfu : signaling through the PRODUCTION proxy instead of an ssh tunnel
const SIGNAL = process.env.SFU_SIGNAL || 'ws://127.0.0.1:17880';
// SFU_REMOTE_PORT: server-side signaling port the ssh tunnel targets (e.g. a side-by-side container)
const REMOTE_PORT = process.env.SFU_REMOTE_PORT || '7880';
// SFU_CPU_CMD: server command printing "cpu% rssKB" (default: the native livekit-server process)
const CPU_CMD = process.env.SFU_CPU_CMD || 'ps -o %cpu=,rss= -p $(pgrep livekit-server | head -1)';
// SFU_HOLD_S: after the checks, keep the call up this long and re-check everyone still receives (NAT/proxy idle expiry)
const HOLD_S = +(process.env.SFU_HOLD_S || 0);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const UMD = path.join(__dirname, '..', '..', 'node_modules', 'livekit-client', 'dist', 'livekit-client.umd.js');

const [KEY, SECRET] = execFileSync('ssh', ['user@server', 'cat ~/livekit/keys']).toString().trim().split('\n');
function b64u(b) {
  return Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function token(identity, room) {
  const now = Math.floor(Date.now() / 1000);
  const body = {
    iss: KEY,
    sub: identity,
    name: identity,
    nbf: now - 5,
    exp: now + 600,
    video: { room, roomJoin: true, canPublish: true, canSubscribe: true }
  };
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify(body));
  return h + '.' + b64u(crypto.createHmac('sha256', SECRET).update(h).digest());
}

const PAGE = `<!doctype html><meta charset=utf-8><script src="/lk.js"></script><body><script>
window.join = async (url, tok) => {
  const L = LivekitClient;
  const room = window.room = new L.Room({ adaptiveStream: false, dynacast: true,
    videoCaptureDefaults: { resolution: L.VideoPresets.h720.resolution },
    publishDefaults: { simulcast: true, videoSimulcastLayers: [L.VideoPresets.h180, L.VideoPresets.h360] } });
  room.on(L.RoomEvent.TrackSubscribed, (t) => { const el = t.attach(); el.muted = true; document.body.appendChild(el); });
  const t0 = performance.now();
  await room.connect(url, tok);
  const tc = performance.now() - t0;
  await room.localParticipant.enableCameraAndMicrophone();
  return tc;
};
window.stats = async () => {
  const L = LivekitClient, out = { remote: {} };
  for (const p of window.room.remoteParticipants.values()) {
    for (const pub of p.trackPublications.values()) {
      if (pub.kind !== 'video' || !pub.track) continue;
      const rep = await pub.track.getRTCStatsReport(), by = {};
      rep.forEach(s => by[s.id] = s);
      rep.forEach(s => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') out.remote[p.identity] = { h: s.frameHeight, fps: s.framesPerSecond, dec: s.framesDecoded, kB: Math.round(s.bytesReceived / 1024) };
        if (s.type === 'transport' && s.selectedCandidatePairId) {
          const pr = by[s.selectedCandidatePairId] || {}, rc = by[pr.remoteCandidateId] || {};
          out.path = (rc.protocol || '?') + ' ' + rc.address + ':' + rc.port + ' rtt=' + pr.currentRoundTripTime;
        }
      });
    }
  }
  const lv = window.room.localParticipant.getTrackPublication(L.Track.Source.Camera);
  if (lv && lv.track) { const ss = await lv.track.getSenderStats(); out.layers = ss.map(s => (s.rid || '-') + ':' + s.frameHeight + 'p/' + Math.round((s.targetBitrate || 0) / 1000) + 'k'); }
  return out;
};
window.setLow = (who) => { const L = LivekitClient;
  for (const p of window.room.remoteParticipants.values()) if (p.identity === who)
    for (const pub of p.trackPublications.values()) if (pub.kind === 'video') pub.setVideoQuality(L.VideoQuality.LOW); };
</script>`;

(async () => {
  const lk = fs.readFileSync(UMD);
  const web = http.createServer((q, r) => {
    if (q.url === '/lk.js') {
      r.setHeader('content-type', 'text/javascript');
      r.end(lk);
    } else {
      r.setHeader('content-type', 'text/html');
      r.end(PAGE);
    }
  });
  await new Promise(r => web.listen(8795, '127.0.0.1', r));
  const tun = spawn(
    'ssh',
    ['-N', '-o', 'ExitOnForwardFailure=yes', '-L', '17880:127.0.0.1:' + REMOTE_PORT, 'user@server'],
    { stdio: 'ignore' }
  );
  await sleep(2000);
  const browser = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required'
    ]
  });
  const room = 'spike-' + Date.now(),
    pages = [];
  try {
    for (let i = 0; i < N; i++) {
      const pg = await (await browser.newContext()).newPage();
      pg.on('console', m => {
        if (m.type() === 'error') console.log('p' + i, m.text());
      });
      await pg.goto('http://127.0.0.1:8795/');
      const tc = await pg.evaluate(([u, t]) => join(u, t), [SIGNAL, token('p' + i, room)]);
      console.log('p' + i, 'connected in', Math.round(tc), 'ms');
      pages.push(pg);
    }
    await sleep(15000);
    let ok = true;
    for (let i = 0; i < N; i++) {
      const s = await pages[i].evaluate(() => stats());
      console.log('p' + i, JSON.stringify(s));
      const got = Object.values(s.remote).filter(v => v.dec > 50).length;
      if (got !== N - 1) {
        ok = false;
        console.log('  FAIL: receives', got, 'of', N - 1);
      }
      if (!/100\.115\.213\.91|fd7a:/.test(s.path || '')) {
        ok = false;
        console.log('  FAIL: path not tailnet');
      }
    }
    const cpu = execFileSync('ssh', ['user@server', CPU_CMD]).toString().trim();
    console.log('livekit-server cpu%% rssKB:', cpu);
    // LOW subscription: p0 asks for p1 at the lowest layer
    const before = (await pages[0].evaluate(() => stats())).remote.p1;
    await pages[0].evaluate(() => setLow('p1'));
    await sleep(8000);
    const after = (await pages[0].evaluate(() => stats())).remote.p1;
    console.log('p0 sees p1: before', before.h + 'p', 'after LOW', after.h + 'p');
    if (!(after.h < before.h)) {
      ok = false;
      console.log('  FAIL: LOW did not drop the layer');
    }
    if (HOLD_S) {
      const dec0 = await Promise.all(pages.map(pg => pg.evaluate(() => stats())));
      await sleep(HOLD_S * 1000);
      for (let i = 0; i < N; i++) {
        const s = await pages[i].evaluate(() => stats());
        const grew = Object.keys(s.remote).filter(
          k => s.remote[k].dec > ((dec0[i].remote[k] || {}).dec || 0) + 50
        ).length;
        console.log('p' + i, 'after hold', HOLD_S + 's:', grew, 'of', N - 1, 'still decoding;', s.path);
        if (grew !== N - 1) {
          ok = false;
          console.log('  FAIL: media stopped during hold');
        }
      }
      console.log('cpu%% rssKB after hold:', execFileSync('ssh', ['user@server', CPU_CMD]).toString().trim());
    }
    console.log(ok ? 'SPIKE OK' : 'SPIKE FAIL');
  } finally {
    await browser.close();
    tun.kill();
    web.close();
  }
})().catch(e => {
  console.error(e);
  process.exit(1);
});
