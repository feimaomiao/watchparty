// Voice isolation (RNNoise) in a REAL 2-person call: Chrome's fake mic plays a WAV (steady white
// noise, then speech made with macOS `say`). Alice has voice isolation on. Checks that it actually
// runs (not failed / silently suspended), that the track sent to Bob IS the processed one, that
// Bob still receives audio, and — measured on Alice's side, processed vs raw RMS — that noise is
// cut hard while speech mostly survives. Speech QUALITY can only be judged by ear on a real call.
// Manual, not in run-tests.sh (needs ports 8797/8810 free, macOS `say`). Usage (repo root):
//   node tests/e2e_call/voiceiso_check.js
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const SRV = path.join(__dirname, 'servers.py');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-vi-'));

function writeWav(file, samples, rate) {
  // mono 16-bit PCM
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + samples.length * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++)
    b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, b);
}
// Seeded, so every run feeds RNNoise the SAME noise. With fresh Math.random noise each run,
// about 1 run in 5 (measured 2026-09-28) RNNoise let that particular synthetic white noise
// through (34-43% for the whole call) while other runs cut it to <3%; speech was ~50% every
// time. That is the model on artificial input, not our pipeline — but a test must be stable.
function noiseWav() {
  const rate = 48000,
    n = rate * 10,
    s = new Float32Array(n);
  let seed = 20260928;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < n; i++) s[i] = (rnd() * 2 - 1) * 0.25;
  const f = path.join(TMP, 'noise.wav');
  writeWav(f, s, rate);
  return f;
}
function speechWav() {
  const aiff = path.join(TMP, 'speech.aiff'),
    wav = path.join(TMP, 'speech.wav');
  execFileSync('say', [
    '-o',
    aiff,
    'The quick brown fox jumps over the lazy dog. Watch party voice isolation test, one two three.'
  ]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', aiff, wav]);
  return wav;
}

async function run(wav, label) {
  const srv = spawn(PY, [SRV], { stdio: 'ignore' });
  const sh = spawn(PY, [SRV, 'shells'], { stdio: 'ignore' });
  await sleep(3500); // both fully up
  const cr = await chromium.launch({
    channel: 'chrome',
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--use-file-for-fake-audio-capture=' + wav,
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required'
    ]
  });
  async function open(user, vi) {
    const ctx = await cr.newContext({ viewport: { width: 1100, height: 760 } });
    await ctx.grantPermissions(['camera', 'microphone']);
    await ctx.addInitScript(v => {
      try {
        localStorage.setItem('wp_voiceiso', v ? '1' : '0');
      } catch (e) {}
      // the dock auto-hides 3 s after the mouse stops (977bffe) and a headless mouse never
      // moves: "never hide" keeps the Call buttons clickable (as in e2e_call.js)
      try {
        localStorage.setItem('wp_dock_hide', '0');
      } catch (e) {}
    }, vi);
    const p = await ctx.newPage();
    p.on('pageerror', e => console.log(user, 'pageerror', e.message));
    await p.goto('http://127.0.0.1:8810/?u=' + user);
    await p.waitForSelector('.wp-dock [data-wp="callbtn"]:not([hidden])', { timeout: 15000 });
    return p;
  }
  const A = await open('Alice', true),
    B = await open('Bob', false);
  await A.click('.wp-dock [data-wp="callbtn"]');
  await A.click('.wp-dock [data-wp="callbtnvoice"]'); // a real click: the AudioContext is made inside it
  await sleep(800);
  await B.click('.wp-dock [data-wp="callbtn"]');
  await B.click('.wp-dock [data-wp="callbtnvoice"]');
  await A.waitForFunction(
    () => {
      const s = __wpCall.snapshot();
      return s.local.voiceIso.state !== 'starting' && Object.values(s.peers).some(p => p.state === 'connected');
    },
    null,
    { timeout: 20000 }
  ).catch(() => {});
  // RNNoise needs a few seconds to learn a steady noise: measured 2026-09-28, the first 2 s
  // window ranged 0.7-13% (runs sampled then flaked at 23-34%), settling to 0.4-1.8% by ~6 s.
  // Measure once it has settled. VI_WINDOWS=1 prints the per-window ratios.
  await sleep(7000);
  const windows = [];
  {
    // three 2 s windows; judged on their median
    for (let w = 0; w < 3; w++) {
      const r = await A.evaluate(async () => {
        const S = __wpCall._debug.S,
          ac = new AudioContext();
        const mk = t => {
          const a = ac.createAnalyser();
          a.fftSize = 2048;
          ac.createMediaStreamSource(new MediaStream([t])).connect(a);
          return a;
        };
        const aR = mk(S.local.getAudioTracks()[0]),
          aV = mk(S.vi.track),
          b = new Float32Array(2048);
        let eR = 0,
          eV = 0;
        await ac.resume();
        for (let i = 0; i < 40; i++) {
          await new Promise(r => setTimeout(r, 50));
          aR.getFloatTimeDomainData(b);
          for (const x of b) eR += x * x;
          aV.getFloatTimeDomainData(b);
          for (const x of b) eV += x * x;
        }
        ac.close();
        return Math.sqrt(eV / eR);
      });
      windows.push(r);
      if (process.env.VI_WINDOWS) console.log('window', w, 'ratio', r.toFixed(3));
    }
  }
  const out = await A.evaluate(async () => {
    const S = __wpCall._debug.S,
      snap = __wpCall.snapshot();
    const peer = Object.values(__wpCall._debug.peers())[0];
    const sent = peer && peer.tx.audio && peer.tx.audio.sender.track;
    // processed vs raw RMS over ~2 s, in one context
    const ac = new AudioContext();
    const mk = t => {
      const a = ac.createAnalyser();
      a.fftSize = 2048;
      ac.createMediaStreamSource(new MediaStream([t])).connect(a);
      return a;
    };
    const raw = S.local.getAudioTracks()[0],
      aRaw = mk(raw),
      aVi = S.vi.track ? mk(S.vi.track) : null;
    const buf = new Float32Array(2048);
    let eR = 0,
      eV = 0,
      n = 0;
    await ac.resume();
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 50));
      aRaw.getFloatTimeDomainData(buf);
      for (const x of buf) eR += x * x;
      if (aVi) {
        aVi.getFloatTimeDomainData(buf);
        for (const x of buf) eV += x * x;
      }
      n += buf.length;
    }
    ac.close();
    return {
      state: snap.local.voiceIso.state,
      err: snap.local.voiceIso.err,
      ctx: S.vi.ac && S.vi.ac.state,
      sentIsProcessed: !!sent && sent === S.vi.track,
      rawRms: Math.sqrt(eR / n),
      viRms: Math.sqrt(eV / n)
    };
  });
  // the setting is a toggle: off mid-call -> raw mic sent, everything released; on again -> back
  await A.evaluate(() => __wpCall.setVoiceIso(false));
  await sleep(400);
  const off = await A.evaluate(() => {
    const S = __wpCall._debug.S,
      peer = Object.values(__wpCall._debug.peers())[0];
    return {
      state: S.vi.state,
      want: S.vi.want,
      released: !S.vi.ac && !S.vi.track && !S.vi.node,
      sentIsRaw: !!peer && peer.tx.audio.sender.track === S.local.getAudioTracks()[0],
      stored: localStorage.getItem('wp_voiceiso')
    };
  });
  await A.click('.wp-dock [data-wp="settings"]');
  await A.click('.wp-setpanel [data-tab="devices"]');
  await sleep(200);
  await A.click('[data-wp="setvoiceiso"]'); // back on through the real checkbox (a user click)
  await A.waitForFunction(() => __wpCall._debug.S.vi.state !== 'starting', null, { timeout: 5000 }).catch(() => {});
  await sleep(300);
  const on2 = await A.evaluate(() => {
    const S = __wpCall._debug.S,
      peer = Object.values(__wpCall._debug.peers())[0];
    return {
      state: S.vi.state,
      ctx: S.vi.ac && S.vi.ac.state,
      sentIsProcessed: !!peer && peer.tx.audio.sender.track === S.vi.track,
      note: document.querySelector('[data-wp="voiceisonote"]').textContent,
      stored: localStorage.getItem('wp_voiceiso')
    };
  });
  out.off = off;
  out.on2 = on2;
  const bLevel = await B.evaluate(async () => {
    let best = 0;
    for (let i = 0; i < 20; i++) {
      const s = __wpCall.snapshot();
      Object.values(s.peers).forEach(p => {
        best = Math.max(best, p.level || 0);
      });
      await new Promise(r => setTimeout(r, 150));
    }
    return best;
  });
  await cr.close();
  srv.kill();
  sh.kill();
  await sleep(500);
  const ratio = out.rawRms > 0 ? out.viRms / out.rawRms : null;
  console.log(
    label,
    JSON.stringify(Object.assign(out, { ratio: ratio && +ratio.toFixed(3), bobHearsLevel: +bLevel.toFixed(4) }))
  );
  const med = windows.slice().sort((a, b) => a - b)[1];
  return Object.assign(out, { ratio, bLevel, windows, med });
}

(async () => {
  let fails = 0;
  const ck = (n, c, info) => {
    console.log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
    if (!c) fails++;
  };
  const noise = await run(noiseWav(), 'noise ');
  ck('noise: voice isolation running (context running, not failed)', noise.state === 'on' && noise.ctx === 'running', [
    noise.state,
    noise.ctx,
    noise.err
  ]);
  ck('noise: the track sent to Bob is the processed one', noise.sentIsProcessed);
  ck(
    'noise: steady noise cut to under 20% of its raw level (median of 3 settled windows)',
    noise.state === 'on' && noise.viRms > 0 && noise.med < 0.2,
    noise.windows.map(x => +x.toFixed(3))
  );
  ck(
    'toggle OFF mid-call: raw mic sent, context/worklet/track released, remembered',
    noise.off.state === 'off' && noise.off.released && noise.off.sentIsRaw && noise.off.stored === '0',
    noise.off
  );
  ck(
    'toggle ON again (settings checkbox): running and sent again',
    noise.on2.state === 'on' && noise.on2.ctx === 'running' && noise.on2.sentIsProcessed && noise.on2.stored === '1',
    noise.on2
  );
  const speech = await run(speechWav(), 'speech');
  ck('speech: running and sent', speech.state === 'on' && speech.sentIsProcessed);
  ck(
    'speech: kept above 30% of its raw level (median of 3 windows)',
    speech.state === 'on' && speech.med > 0.3,
    speech.windows.map(x => +x.toFixed(3))
  );
  ck('speech: Bob receives audio', speech.bLevel > 0.001, speech.bLevel);
  console.log(fails ? 'VOICEISO FAIL' : 'VOICEISO OK');
  process.exit(fails ? 1 : 0);
})().catch(e => {
  console.error('ERR', e.message);
  process.exit(1);
});
