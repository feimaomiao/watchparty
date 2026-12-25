// The voice-isolation gate (our patch to web/rnnoise-worklet.js), measured: RNNoise runs in an
// OfflineAudioContext in headless Chrome over a fixture of short phrases (macOS `say`) laid at
// known times over steady static, once as upstream (gate off) and once gated. Against the
// ungated output it checks that the gaps between phrases drop by >= 20 dB, that each phrase's
// first 30 ms survives, and that the phrases keep their level. "First" = where the phrase
// becomes audible in RNNoise's own output (10 dB over its noise floor): an S over white static
// is gone before the gate sees it (RNNoise removes it with the noise), while a T, Ch or K comes
// through RNNoise but is not VOICED, so RNNoise's voice probability ignores it for 60-110 ms
// (2026-10-11): that is what the gate must not clip. Deterministic (seeded noise, offline render).
// Manual, not in run-tests.sh (needs macOS `say`). Usage (repo root):
//   node tests/e2e_call/voicegate_check.ts            VG_TABLE=1 for the per-phrase numbers;
//   VG_GATE='{"loudDb":99}' tries other gate settings (processorOptions.gate) against the same checks
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { parseJson } from '../../web/src/shared/json.ts';
import { number, shape } from '../../web/src/shared/shape.ts';
import toolchain from '../toolchain.ts';

const { CHROME, playwright } = toolchain;
const { chromium } = playwright;
const WEB = path.join(import.meta.dirname, '..', '..', 'web');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-vg-'));
const RATE = 48000,
  ms = (n: number) => Math.round((n * RATE) / 1000);
// (what the page has no say in stays as it came: the worklet reads more of it than `pre`)
const settings = process.env.VG_GATE && shape({}, { pre: number })(parseJson(process.env.VG_GATE));
if (process.env.VG_GATE && !settings) throw new Error('VG_GATE is no JSON object');
const GATE = settings || true;
const PHRASES = [
  'Pass the popcorn.',
  'So, what happens next?',
  'Hey!',
  'Toph is the best.',
  'Fire Nation, attack.',
  'Seven.',
  'Check the subtitles.',
  'Kyoshi warriors!'
];

/** A sample, 0 past the end. */
const at = (x: Float32Array, i: number) => x[i] ?? 0;

function readWav(file: string) {
  // mono 16-bit PCM; skips any extra chunks
  const b = fs.readFileSync(file);
  let p = 12,
    data: Buffer | null = null;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4),
      len = b.readUInt32LE(p + 4);
    if (id === 'data') {
      data = b.subarray(p + 8, p + 8 + len);
      break;
    }
    p += 8 + len + (len & 1);
  }
  if (!data) throw new Error('no sound in ' + file);
  const s = new Float32Array(data.length / 2);
  for (let i = 0; i < s.length; i++) s[i] = data.readInt16LE(i * 2) / 32768;
  return s;
}
function envelope(x: Float32Array, win: number) {
  // RMS per window
  const n = Math.floor(x.length / win),
    e = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let a = 0;
    for (const v of x.subarray(k * win, (k + 1) * win)) a += v * v;
    e[k] = Math.sqrt(a / win);
  }
  return e;
}
function phrase(text: string, i: number) {
  const aiff = path.join(TMP, i + '.aiff'),
    wav = path.join(TMP, i + '.wav');
  execFileSync('say', ['-o', aiff, text]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', aiff, wav]);
  let s = readWav(wav);
  const win = ms(5),
    e = envelope(s, win),
    max = Math.max(...e);
  let a = 0,
    z = e.length - 1;
  while (a < z && at(e, a) < max * 0.01) a++;
  while (z > a && at(e, z) < max * 0.01) z--;
  s = s.slice(a * win, (z + 1) * win); // trimmed to the speech itself
  let peak = 0;
  for (const v of s) peak = Math.max(peak, Math.abs(v));
  return s.map(v => (v * 0.5) / peak);
}
// steady static (seeded white noise, -30 dBFS RMS) plus a little mains hum; phrases at known
// times after a 4 s lead-in (RNNoise needs seconds to learn a steady noise)
function fixture() {
  const ph = PHRASES.map(phrase),
    gap = ms(1600);
  let n = ms(4000);
  const words = ph.map((p, k) => {
    const start = n;
    n += p.length + gap;
    return { text: PHRASES[k] ?? '', start, end: start + p.length };
  });
  const mix = new Float32Array(n);
  let seed = 20261011;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < n; i++) mix[i] = (rnd() * 2 - 1) * 0.0548 + 0.01 * Math.sin((2 * Math.PI * 60 * i) / RATE);
  words.forEach(({ start }, k) => {
    ph[k]?.forEach((v, i) => (mix[start + i] = at(mix, start + i) + v));
  });
  return { mix, words };
}

function serve(mix: Float32Array<ArrayBuffer>): Promise<http.Server> {
  const types = new Map([
    ['.js', 'text/javascript'],
    ['.wasm', 'application/wasm']
  ]);
  const srv = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><title>vg</title>');
      return;
    }
    if (req.url === '/mix.f32') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.from(mix.buffer));
      return;
    }
    const f = path.join(WEB, path.basename(req.url ?? ''));
    if (!fs.existsSync(f)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': types.get(path.extname(f)) || 'application/octet-stream' });
    res.end(fs.readFileSync(f));
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}
// one offline render through the worklet; gate = processorOptions.gate (undefined = upstream)
function render(page: Page, gate?: typeof GATE) {
  return page
    .evaluate(async gate => {
      const mix = new Float32Array(await (await fetch('/mix.f32')).arrayBuffer());
      const ctx = new OfflineAudioContext(1, mix.length, 48000);
      await ctx.audioWorklet.addModule('/rnnoise-worklet.js');
      const simd = WebAssembly.validate(
        new Uint8Array([
          0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11
        ])
      );
      const wasm = await (await fetch(simd ? '/rnnoise_simd.wasm' : '/rnnoise.wasm')).arrayBuffer();
      const node = new AudioWorkletNode(ctx, '@sapphi-red/web-noise-suppressor/rnnoise', {
        processorOptions: { maxChannels: 1, wasmBinary: wasm, gate: gate }
      });
      const ready = new Promise(r => {
        node.port.onmessage = e => {
          if (e.data === 'ready') r(true);
        };
      });
      const buf = ctx.createBuffer(1, mix.length, 48000);
      buf.copyToChannel(mix, 0);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(node);
      node.connect(ctx.destination);
      src.start();
      // The processor drops its input until its wasm is in, so start only once it is: else the
      // first quantum is dropped on a cold load and not on a warm one, the 480-sample frames fall
      // on different samples, and two renders of the same input differ (measured 2026-10-11).
      if (!(await Promise.race([ready, new Promise(r => setTimeout(r, 10000))])))
        throw new Error('worklet never ready');
      const out = (await ctx.startRendering()).getChannelData(0);
      let s = '';
      const u8 = new Uint8Array(out.buffer);
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
      return btoa(s);
    }, gate)
    .then(b64 => {
      const b = Buffer.from(b64, 'base64');
      return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
    });
}
// the worklet's delay, found rather than assumed: the lag that best lines output up with the input
function lagOf(out: Float32Array, mix: Float32Array, w: { start: number; end: number }) {
  let best = 0,
    bestC = -Infinity;
  for (let L = 0; L <= 2400; L += 16) {
    let c = 0;
    for (let i = w.start; i < w.end; i += 4) c += at(out, i + L) * at(mix, i);
    if (c > bestC) {
      bestC = c;
      best = L;
    }
  }
  for (let L = Math.max(0, best - 16); L <= best + 16; L++) {
    let c = 0;
    for (let i = w.start; i < w.end; i++) c += at(out, i + L) * at(mix, i);
    if (c > bestC) {
      bestC = c;
      best = L;
    }
  }
  return best;
}
const rms = (x: Float32Array, a: number, b: number, lag: number) => {
  let s = 0;
  for (let i = a; i < b; i++) s += at(x, i + lag) ** 2;
  return Math.sqrt(s / Math.max(1, b - a));
};
const db = (r: number) => 20 * Math.log10(r);

const fx = fixture();
const srv = await serve(fx.mix);
const browser = await chromium.launch({ executablePath: CHROME });
const page = await browser.newPage();
const address = srv.address();
if (!address || typeof address === 'string') throw new Error('a server with no port');
await page.goto('http://127.0.0.1:' + address.port + '/');
const off = await render(page, undefined),
  on = await render(page, GATE);
const again = await render(page, undefined);
let same = true;
for (let i = 0; i < off.length && same; i++) same = off[i] === again[i];
await browser.close();
srv.close();
const [w0] = fx.words;
if (!w0) throw new Error('no phrases');
const lagOff = lagOf(off, fx.mix, w0),
  lagOn = lagOf(on, fx.mix, w0);
console.log('worklet delay: upstream', lagOff, 'samples, gated', lagOn, `(+${((lagOn - lagOff) / 48).toFixed(1)} ms)`);
// the noise floor RNNoise leaves between phrases (ungated): where each phrase becomes audible
const gapWin = fx.words
  .map((w, k) => {
    const next = fx.words[k + 1]?.start ?? fx.mix.length - ms(100);
    return [w.end + ms(500), next - ms(60)] as const; // past the hold and release, short of the next pre-open
  })
  .filter(([a, b]) => b - a > ms(300));
const floor = gapWin.map(([a, b]) => rms(off, a, b, lagOff)).sort((x, y) => x - y)[gapWin.length >> 1] ?? NaN;
const gaps = gapWin.map(([a, b]) => ({
  off: rms(off, a, b, lagOff),
  on: rms(on, a, b, lagOn),
  raw: rms(fx.mix, a, b, 0)
}));
const rows = fx.words.map(w => {
  let ao = w.start - ms(50);
  while (ao < w.end && rms(off, ao, ao + ms(5), lagOff) < floor * Math.pow(10, 10 / 20)) ao += ms(5);
  const first = rms(on, ao - ms(5), ao + ms(30), lagOn) / rms(off, ao - ms(5), ao + ms(30), lagOff);
  const first10 = rms(on, ao, ao + ms(10), lagOn) / rms(off, ao, ao + ms(10), lagOff);
  const body = rms(on, w.start, w.end, lagOn) / rms(off, w.start, w.end, lagOff);
  const tail = rms(on, w.end - ms(100), w.end, lagOn) / rms(off, w.end - ms(100), w.end, lagOff);
  return {
    text: w.text,
    audibleAfterMs: Math.round((ao - w.start) / 48),
    first10ms: +first10.toFixed(2),
    first30ms: +first.toFixed(2),
    whole: +body.toFixed(2),
    last100ms: +tail.toFixed(2)
  };
});
if (process.env.VG_TABLE) console.table(rows);
const gdb = gaps.map(g => db(g.on / g.off)).sort((x, y) => x - y);
const med = (a: number[]) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? NaN;
console.log(
  'gaps: raw',
  db(med(gaps.map(g => g.raw))).toFixed(1),
  'dBFS, RNNoise',
  db(med(gaps.map(g => g.off))).toFixed(1),
  'dBFS, gated',
  db(med(gaps.map(g => g.on))).toFixed(1),
  'dBFS; gate vs RNNoise per gap (dB):',
  gdb.map(x => +x.toFixed(1))
);
console.log(
  'per phrase, gated / RNNoise (1 = unchanged):',
  rows.map(r => r.text + ' ' + r.first30ms + '/' + r.whole + '/' + r.last100ms).join('  |  ')
);
let fails = 0;
const ck = (n: string, c: boolean, info?: unknown) => {
  console.log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails++;
};
ck('renders are repeatable (the comparison means something)', same);
// the gate reads 512 samples further behind per pre-open frame (default 1: +10.7 ms); every
// ms of it is ms the voice trails the picture, so hold it to exactly that
const pre = (GATE === true ? undefined : GATE.pre) ?? 1;
ck(
  `the gate adds exactly ${((512 * pre) / 48).toFixed(1)} ms of delay (pre ${pre})`,
  Math.abs(lagOn - lagOff - 512 * pre) <= 16,
  { lagOff, lagOn }
);
ck(
  'every gap between phrases drops by >= 20 dB below RNNoise alone',
  (gdb.at(-1) ?? NaN) <= -20,
  gdb.map(x => +x.toFixed(1))
);
ck(
  'each phrase keeps >= 70% of its first 30 ms (median >= 85%)',
  rows.every(r => r.first30ms >= 0.7) && med(rows.map(r => r.first30ms)) >= 0.85,
  rows.map(r => r.first30ms)
);
ck(
  'each phrase keeps >= 90% of its level overall',
  rows.every(r => r.whole >= 0.9),
  rows.map(r => r.whole)
);
ck(
  'each phrase keeps >= 80% of its last 100 ms',
  rows.every(r => r.last100ms >= 0.8),
  rows.map(r => r.last100ms)
);
console.log(fails ? 'VOICEGATE FAIL' : 'VOICEGATE OK');
process.exit(fails ? 1 : 0);
