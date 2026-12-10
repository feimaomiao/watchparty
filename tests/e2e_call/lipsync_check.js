// Lip sync with voice isolation, measured the way a viewer sees it. Alice's "camera" flashes white
// and her "mic" says "ba" at the same instant every 2 s, both driven by ONE AudioContext clock (a
// getUserMedia stand-in: canvas + WebAudio; Chrome's file-fed fake camera drifts ~30 ms per 2 s
// against its fake mic and drops frames, so it can't be the reference). Bob timestamps every flash
// on Alice's picture and every "ba" onset in her voice; the skew is voice minus picture. The
// stand-in's own latencies are unknown constants, so the absolute skew means nothing: what voice
// isolation ADDS is the change when Alice turns it on and off again in the same call. The browser
// can't lip-sync that away: the processed track is stamped when it leaves the WebAudio graph.
// Measured 2026-10-13 (headless Chrome, gate lookahead 2 frames): +70 ms, median of 19 on/off steps
// over 10 minutes, flat. One step is only good to +-30-60 ms (Bob's picture moves in 2-frame steps),
// so compare runs of 20 windows, not 4. Canvas frames carry no camera capture metadata: this can't
// judge a fix that delays a real camera.
// Manual, not in run-tests.sh (needs ports 8797/8810 free, macOS `say`). Usage (repo root):
//   node tests/e2e_call/lipsync_check.js                 4 windows of 24 s (about 2.5 minutes)
//   LS_WINDOWS=20 node tests/e2e_call/lipsync_check.js   longer: does the added delay grow?
//   LS_DEBUG=1 prints every flash/onset gap and skew
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const SRV = path.join(__dirname, 'servers.py');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-ls-'));
const PERIOD = 2000,
  WIN_MS = +(process.env.LS_WIN_MS || 24000),
  WINDOWS = +(process.env.LS_WINDOWS || 4);

function readWav(file) {
  // the 16-bit mono PCM afconvert writes
  const b = fs.readFileSync(file);
  let o = 12,
    data = null;
  while (o + 8 <= b.length) {
    const id = b.toString('ascii', o, o + 4),
      n = b.readUInt32LE(o + 4);
    if (id === 'data') {
      data = b.subarray(o + 8, o + 8 + n);
      break;
    }
    o += 8 + n + (n & 1);
  }
  const s = new Float32Array(data.length / 2);
  for (let i = 0; i < s.length; i++) s[i] = data.readInt16LE(i * 2) / 32768;
  return s;
}
// "ba" from its first audible sample, 0.6 s, peak 0.5. A voiced onset: RNNoise passes it, where it
// would eat a click or the burst of a "t".
function baClip() {
  const aiff = path.join(TMP, 'ba.aiff'),
    wav = path.join(TMP, 'ba.wav');
  execFileSync('say', ['-o', aiff, 'ba']);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', aiff, wav]);
  const ba = readWav(wav);
  let peak = 0;
  for (const x of ba) peak = Math.max(peak, Math.abs(x));
  let on = 0;
  while (on < ba.length && Math.abs(ba[on]) < peak * 0.05) on++;
  return Array.from(ba.subarray(on, on + 48000 * 0.6), x => +((x * 0.5) / peak).toFixed(5));
}
// Alice's getUserMedia: a canvas that is white for 100 ms from each tick and a WebAudio track
// that starts "ba" on each tick (over a faint hiss), ticks every PERIOD on the context's clock.
function clapper({ ba, period }) {
  const md = navigator.mediaDevices;
  let k = null;
  function start() {
    if (k) return k;
    const ac = new AudioContext({ sampleRate: 48000 });
    const buf = ac.createBuffer(1, ba.length, 48000);
    buf.copyToChannel(Float32Array.from(ba), 0);
    const hiss = ac.createBuffer(1, 48000, 48000),
      h = hiss.getChannelData(0);
    for (let i = 0; i < h.length; i++) h[i] = (Math.random() * 2 - 1) * 0.001;
    const dst = ac.createMediaStreamDestination(),
      hs = ac.createBufferSource();
    hs.buffer = hiss;
    hs.loop = true;
    hs.connect(dst);
    hs.start();
    const t0 = ac.currentTime + 0.5;
    let next = 0;
    const sched = () => {
      while (t0 + next * period < ac.currentTime + 1) {
        const s = ac.createBufferSource();
        s.buffer = buf;
        s.connect(dst);
        s.start(t0 + next * period);
        next++;
      }
    };
    sched();
    setInterval(sched, 200);
    const cv = document.createElement('canvas');
    cv.width = 320;
    cv.height = 240;
    const g = cv.getContext('2d'),
      vt = cv.captureStream(0).getVideoTracks()[0];
    let white = null,
      last = 0;
    setInterval(() => {
      const t = ac.currentTime - t0,
        w = t >= 0 && t % period < 0.1,
        now = performance.now();
      if (w === white && now - last < 33) return;
      g.fillStyle = w ? '#fff' : '#000';
      g.fillRect(0, 0, 320, 240);
      vt.requestFrame();
      white = w;
      last = now;
    }, 4);
    return (k = { audio: dst.stream.getAudioTracks()[0], video: vt });
  }
  md.getUserMedia = function (c) {
    const s = start(),
      out = new MediaStream();
    if (c && c.audio) out.addTrack(s.audio.clone());
    if (c && c.video) out.addTrack(s.video.clone());
    return Promise.resolve(out);
  };
}

// In Bob's page: Alice's picture (a <video> of the same remote stream: the same lip-synced pair)
// and voice for ms. Picture: mean brightness per frame at its expected display time. Voice: a
// 1 ms peak envelope from an AudioWorklet, mapped to performance.now() by the smallest observed
// (arrival - context time) — a constant offset, which cancels between windows anyway.
async function measure(page, ms) {
  return page.evaluate(async ms => {
    const peer = Object.values(__wpCall._debug.peers()).find(p => p.remote && p.remote.getVideoTracks().length);
    if (!peer) return { err: 'no peer with video' };
    let v = window.__lsV;
    if (!v) {
      v = window.__lsV = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.srcObject = peer.remote;
      v.style.cssText = 'position:fixed;left:0;top:0;width:160px;height:120px;z-index:2147483647';
      document.body.appendChild(v);
      await v.play();
    }
    const cv = document.createElement('canvas');
    cv.width = 16;
    cv.height = 12;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    const vid = [];
    let live = true;
    const cb = (now, md) => {
      if (!live) return;
      cx.drawImage(v, 0, 0, 16, 12);
      const d = cx.getImageData(0, 0, 16, 12).data;
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s += d[i];
      vid.push([md.expectedDisplayTime || now, s / (d.length / 4)]);
      v.requestVideoFrameCallback(cb);
    };
    v.requestVideoFrameCallback(cb);
    const ac = new AudioContext({ sampleRate: 48000 });
    const code = `class E extends AudioWorkletProcessor { constructor() { super(); this.b = []; this.m = 0; this.k = 0; this.t0 = null; }
      process(i) { const x = i[0] && i[0][0]; if (!x) return true;
        for (let j = 0; j < x.length; j++) { const a = Math.abs(x[j]); if (a > this.m) this.m = a;
          if (++this.k === 48) { if (this.t0 === null) this.t0 = currentTime + (j + 1 - 48) / sampleRate;
            this.b.push(this.m); this.m = 0; this.k = 0;
            if (this.b.length >= 100) { this.port.postMessage({ t0: this.t0, b: this.b }); this.b = []; this.t0 = null; } } }
        return true; } } registerProcessor('wp-env', E);`;
    await ac.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    const node = new AudioWorkletNode(ac, 'wp-env');
    const src = ac.createMediaStreamSource(new MediaStream(peer.remote.getAudioTracks()));
    const sink = ac.createGain();
    sink.gain.value = 0;
    src.connect(node);
    node.connect(sink);
    sink.connect(ac.destination);
    const chunks = [];
    let off = Infinity;
    node.port.onmessage = e => {
      const end = e.data.t0 * 1000 + e.data.b.length;
      off = Math.min(off, performance.now() - end);
      chunks.push(e.data);
    };
    await ac.resume();
    await new Promise(r => setTimeout(r, ms));
    live = false;
    node.port.onmessage = null;
    await ac.close();
    const env = [];
    for (const c of chunks) for (let i = 0; i < c.b.length; i++) env.push([c.t0 * 1000 + i + off, c.b[i]]);
    return { vid, env };
  }, ms);
}
function flashes(vid) {
  let lo = Infinity,
    hi = -Infinity;
  for (const [, l] of vid) {
    lo = Math.min(lo, l);
    hi = Math.max(hi, l);
  }
  const mid = (lo + hi) / 2,
    out = [];
  for (let i = 1; i < vid.length; i++) if (vid[i][1] > mid && vid[i - 1][1] <= mid) out.push(vid[i][0]);
  return { at: out, lo, hi };
}
function onsets(env) {
  const vals = env.map(e => e[1]).sort((a, b) => a - b);
  const p99 = vals[Math.floor(vals.length * 0.99)] || 0,
    thr = p99 * 0.1,
    out = [];
  let quietSince = null;
  for (const [t, x] of env) {
    if (x < thr) {
      if (quietSince === null) quietSince = t;
      continue;
    }
    if (quietSince !== null && t - quietSince >= 300) out.push(t);
    quietSince = null;
  }
  return { at: out, p99 };
}
const median = a => {
  const s = a.slice().sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
function skews(m) {
  const f = flashes(m.vid),
    o = onsets(m.env),
    out = [];
  for (const a of o.at) {
    let best = null;
    for (const v of f.at) if (best === null || Math.abs(a - v) < Math.abs(a - best)) best = v;
    if (best !== null && Math.abs(a - best) < PERIOD / 2) out.push(a - best);
  }
  if (process.env.LS_DEBUG) {
    const d = a => a.slice(1).map((x, i) => Math.round(x - a[i]));
    console.log(
      '  flash gaps',
      d(f.at).join(' '),
      '\n  onset gaps',
      d(o.at).join(' '),
      '\n  skews',
      out.map(Math.round).join(' ')
    );
  }
  return {
    n: out.length,
    flashes: f.at.length,
    onsets: o.at.length,
    med: median(out),
    spread: out.length ? Math.max(...out) - Math.min(...out) : NaN,
    luma: [Math.round(f.lo), Math.round(f.hi)],
    p99: +o.p99.toFixed(3)
  };
}

(async () => {
  const srv = spawn(PY, [SRV], { stdio: 'ignore' });
  const sh = spawn(PY, [SRV, 'shells'], { stdio: 'ignore' });
  await sleep(3500);
  const base = [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required'
  ];
  const crA = await chromium.launch({ channel: 'chrome', args: base });
  const crB = await chromium.launch({ channel: 'chrome', args: base });
  async function open(cr, user, clap) {
    const ctx = await cr.newContext({ viewport: { width: 1100, height: 760 } });
    await ctx.grantPermissions(['camera', 'microphone']);
    if (clap) await ctx.addInitScript(clapper, { ba: baClip(), period: PERIOD / 1000 });
    await ctx.addInitScript(() => {
      try {
        localStorage.setItem('wp_voiceiso', '0');
        localStorage.setItem('wp_dock_hide', '0');
      } catch (e) {}
    });
    const p = await ctx.newPage();
    p.on('pageerror', e => console.log(user, 'pageerror', e.message));
    await p.goto('http://127.0.0.1:8810/?u=' + user);
    await p.waitForSelector('.wp-dock [data-wp="callbtn"]:not([hidden])', { timeout: 15000 });
    return p;
  }
  const A = await open(crA, 'Alice', true),
    B = await open(crB, 'Bob');
  await A.click('.wp-dock [data-wp="callbtn"]');
  await A.click('.wp-dock [data-wp="callbtncam"]');
  await sleep(800);
  await B.click('.wp-dock [data-wp="callbtn"]');
  await B.click('.wp-dock [data-wp="callbtncam"]');
  await B.waitForFunction(
    () => Object.values(__wpCall.snapshot().peers).some(p => p.state === 'connected' && p.hasVideo),
    null,
    { timeout: 20000 }
  );
  await sleep(6000);
  const rows = [];
  for (let w = 0; w < WINDOWS; w++) {
    const on = w % 2 === 1;
    await A.evaluate(on => __wpCall.setVoiceIso(on), on);
    await A.waitForFunction(on => __wpCall._debug.S.vi.state === (on ? 'on' : 'off'), on, { timeout: 8000 });
    await sleep(6000); // RNNoise settles, any receiver resync is done
    const m = await measure(B, WIN_MS);
    if (m.err) {
      console.log('ERR', m.err);
      break;
    }
    const s = skews(m),
      sent = await A.evaluate(() => {
        const p = Object.values(__wpCall._debug.peers())[0],
          S = __wpCall._debug.S;
        return p.tx.audio.sender.track === S.vi.track
          ? 'processed'
          : p.tx.audio.sender.track === S.local.getAudioTracks()[0]
            ? 'raw'
            : 'other';
      });
    rows.push(Object.assign({ w, iso: on ? 'on' : 'off', sent }, s));
    console.log(JSON.stringify(rows[rows.length - 1]));
  }
  await crA.close();
  await crB.close();
  srv.kill();
  sh.kill();
  await sleep(500);
  const off = rows.filter(r => r.iso === 'off').map(r => r.med),
    on = rows.filter(r => r.iso === 'on').map(r => r.med);
  const pairs = [];
  for (let i = 1; i < rows.length; i++) pairs.push((rows[i].iso === 'on' ? 1 : -1) * (rows[i].med - rows[i - 1].med));
  console.log(
    'voice isolation adds (each on/off step):',
    pairs.map(x => Math.round(x)).join(' '),
    'ms; median',
    Math.round(median(pairs)),
    'ms'
  );
  console.log('off windows', off.map(Math.round), 'on windows', on.map(Math.round));
})().catch(e => {
  console.error('ERR', e.stack || e.message);
  process.exit(1);
});
