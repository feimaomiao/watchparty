// Call device settings in a REAL 2-person call with Chrome's fake devices (3 mics, 3 speakers, 2
// cameras): pick a mic mid-call (the track sent to Bob changes, Bob keeps hearing), echo
// cancellation off really re-opens the mic with it off (Chrome ignores applyConstraints for it),
// switching mic under voice isolation keeps the same processed track + running context, picking a
// speaker moves call audio (sinkId), also of a voice above 100% where only an element has a speaker, per-person volume/mute on this side, switching camera, and a
// saved mic that no longer exists falls back to the default with a note.
// Not in run-tests.sh: .github/workflows/e2e.yml runs it. Usage (repo root):
//   node tests/e2e_call/devices_check.ts
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { Page } from 'playwright';
import type { Stat } from '../../web/src/call/stats.ts';
import { parseJson } from '../../web/src/shared/json.ts';
import { flag, shape } from '../../web/src/shared/shape.ts';
import toolchain from '../toolchain.ts';
import { SHELLS } from './addresses.ts';

declare global {
  interface Window {
    /** What plays straight from a context, on the default speaker. */
    __toDefault: Set<AudioNode>;
  }
}
const { PY, CHROME, playwright } = toolchain;
const { chromium } = playwright;
const SRV = path.join(import.meta.dirname, 'servers.py');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let fails = 0;
const ck = (n: string, c: unknown, info?: unknown) => {
  console.log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails++;
};
/** The one of a picker's options that has `name` in it, and its value. */
const option = (p: Page, picker: string, name: string) =>
  p.$eval(
    `[data-wp="${picker}"]`,
    (s: HTMLSelectElement, name) => {
      const found = [...s.options].find(o => o.textContent.includes(name));
      if (!found) throw new Error('no ' + name);
      return { value: found.value, label: found.textContent };
    },
    name
  );
/** A person's volume, as its slider sets it: the first one's, or `who`'s. */
const setVol = (p: Page, pct: number, who = '.wp-person') =>
  p.$eval(
    who + ' input',
    (s: HTMLInputElement, pct) => {
      s.value = String(pct);
      s.dispatchEvent(new Event('input', { bubbles: true }));
    },
    pct
  );

const srv = spawn(PY, [SRV], { stdio: 'ignore' }),
  sh = spawn(PY, [SRV, 'shells'], { stdio: 'ignore' });
await sleep(3500);
const cr = await chromium.launch({
  executablePath: CHROME,
  args: [
    '--use-fake-device-for-media-stream=device-count=2',
    '--use-fake-ui-for-media-stream',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required'
  ]
});
async function open(user: string, init?: () => void) {
  const ctx = await cr.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.grantPermissions(['camera', 'microphone']);
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('wp_dock_hide', '0'); // (a headless mouse never moves: keep the dock up)
    } catch {}
  });
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage();
  await p.goto(SHELLS + '/?u=' + user);
  await p.waitForSelector('.wp-dock [data-wp="callbtn"]:not([hidden])', { timeout: 15000 });
  return p;
}
// Alice starts with a saved mic id that doesn't exist (an unplugged USB mic)
const A = await open('Alice', () => {
  try {
    localStorage.setItem('wp_dev_mic', 'no-such-mic');
  } catch {}
});
const B = await open('Bob');
await A.click('.wp-dock [data-wp="callbtn"]');
await A.click('[data-wp="callbtncam"]'); // Call -> Video
await sleep(800);
await B.click('.wp-dock [data-wp="callbtn"]');
await B.click('[data-wp="callbtnvoice"]');
await A.waitForFunction(
  () => Object.values(window.__wpCall.snapshot().peers).some(p => p.state === 'connected'),
  null,
  {
    timeout: 20000
  }
);
await sleep(1500);
const miss = await A.evaluate(() => window.__wpCall.snapshot().local.devMiss.mic);
ck('saved mic missing: joined anyway on the default, flagged', miss === true);
await A.click('.wp-dock [data-wp="settings"]'); // (the devices and the people in the call: one sheet)
await sleep(600);
ck(
  '...and the settings say so',
  await A.evaluate(() => {
    const n = document.querySelector<HTMLElement>('[data-wp="micnote"]');
    return !!n && n.style.display !== 'none' && /not found/.test(n.textContent);
  })
);
const names = (picker: string) =>
  A.$eval(`[data-wp="${picker}"]`, (s: HTMLSelectElement) => [...s.options].map(o => o.textContent));
const lists = { mic: await names('devmic'), cam: await names('devcam'), spk: await names('devspk') };
ck(
  'pickers list the fake devices by name',
  lists.mic.some(t => /Fake/.test(t)) && lists.spk.some(t => /Fake/.test(t)),
  lists
);

const bytesB = () =>
  B.evaluate(async () => {
    const [pr] = Object.values(window.__wpCall._debug.peers());
    if (!pr) throw new Error('nobody else in the call');
    let b = 0;
    (await pr.pc.getStats()).forEach((s: Stat) => {
      if (s.type === 'inbound-rtp' && s.kind === 'audio') b += s.bytesReceived ?? 0;
    });
    return b;
  });
const sent = () =>
  A.evaluate(() => {
    const { S } = window.__wpCall._debug,
      t = Object.values(window.__wpCall._debug.peers())[0]?.tx.audio?.sender.track,
      raw = S.local?.getAudioTracks()[0];
    if (!t || !raw) throw new Error('no voice in the call');
    return {
      sentId: t.id,
      rawId: raw.id,
      rawLabel: raw.label,
      ec: raw.getSettings().echoCancellation,
      sentIsRaw: t === raw,
      viSame: S.vi.track && t === S.vi.track,
      viCtx: S.vi.ac?.state,
      viSrcTrack: S.vi.src?.mediaStream.getAudioTracks()[0]?.id
    };
  });

// ---- 1 switch mic (no voice isolation) ----
const s0 = await sent(),
  b0 = await bytesB();
await A.selectOption('[data-wp="devmic"]', (await option(A, 'devmic', 'Fake Audio Input 1')).value);
await sleep(1500);
const s1 = await sent();
ck(
  'mic switch: the track sent to Bob changed to the chosen mic',
  s1.sentId !== s0.sentId && s1.sentIsRaw && /Fake Audio Input 1/.test(s1.rawLabel),
  [s0.rawLabel, s1.rawLabel]
);
ck(
  'mic switch: the missing-device note is gone',
  await A.evaluate(() => !window.__wpCall.snapshot().local.devMiss.mic)
);
await sleep(1500);
ck('mic switch: Bob keeps receiving audio', (await bytesB()) > b0, [b0, await bytesB()]);

// ---- 2 echo cancellation off really takes effect (re-opened mic) ----
await A.click('[data-wp="procec"]');
await sleep(1500);
const s2 = await sent();
ck(
  'echo cancellation off: fresh mic with it off, sent to Bob',
  s2.ec === false && s2.sentId !== s1.sentId && s2.sentIsRaw,
  s2
);
const before2 = await A.$eval('[data-wp="procec"]', (box: HTMLInputElement) => {
  const r = box.getBoundingClientRect();
  return { checked: box.checked, top: Math.round(r.top), vis: r.height > 0 };
});
await A.click('[data-wp="procec"]');
await sleep(1200);
const after2 = await A.$eval('[data-wp="procec"]', (box: HTMLInputElement) => ({
  checked: box.checked,
  proc: window.__wpCall._debug.S.proc,
  ls: localStorage.getItem('wp_mic_ec')
}));
ck('...and back on', (await sent()).ec === true, { before2, after2 });

// ---- 3 voice isolation on, then switch mic under it ----
await A.click('[data-wp="setvoiceiso"]');
await A.waitForFunction(() => window.__wpCall._debug.S.vi.state !== 'starting', null, { timeout: 5000 });
await sleep(300);
const v0 = await sent();
ck('voice isolation on: processed track sent', v0.viSame && v0.viCtx === 'running', v0);
await A.selectOption('[data-wp="devmic"]', (await option(A, 'devmic', 'Fake Audio Input 2')).value);
await sleep(1500);
const v1 = await sent();
ck(
  'mic switch under voice isolation: same processed track, context still running',
  v1.viSame && v1.sentId === v0.sentId && v1.viCtx === 'running',
  v1
);
ck(
  '...its source moved to the new mic',
  v1.viSrcTrack === v1.rawId && v1.rawId !== v0.rawId && /Fake Audio Input 2/.test(v1.rawLabel),
  v1
);
await A.click('[data-wp="setvoiceiso"]');
await sleep(500);

// ---- 4 speaker + per-person volume ----
const spk = await option(A, 'devspk', 'Output 1');
await A.selectOption('[data-wp="devspk"]', spk.value);
await sleep(800);
ck(
  'speaker: call audio moved to the chosen output',
  await A.$$eval('[data-wp-call-audio]', (all: HTMLAudioElement[], id) => all.every(a => a.sinkId === id), spk.value),
  spk.label
);
const volume = (p: Page) => p.$eval('[data-wp-call-audio]', (a: HTMLAudioElement) => a.volume);
await setVol(A, 40);
await sleep(300);
ck("volume: Bob plays at 40% on Alice's side only", (await volume(A)) === 0.4 && (await volume(B)) === 1);
await A.click('.wp-person-mute');
await sleep(300);
ck("mute (local): Bob silent on Alice's side", (await volume(A)) === 0);
const kept = parseJson(await A.evaluate(() => localStorage.getItem('wp_call_vol')));
ck('...remembered by name', shape({ Bob: shape({ m: flag }, {}) }, {})(kept)?.Bob.m);
await A.click('.wp-person-mute');
// past 100%: Bob through a gain (+ limiter) in a playback context on the chosen speaker
const boostState = () =>
  A.$eval('[data-wp-call-audio]', (el: HTMLAudioElement) => {
    const [pr] = Object.values(window.__wpCall._debug.peers());
    if (!pr) throw new Error('nobody else in the call');
    const b = pr.boost,
      ctx = b?.gain.context;
    return {
      boost: !!b,
      gain: b ? b.v : null,
      ctx: ctx?.state,
      sink: ctx instanceof AudioContext ? ctx.sinkId : null,
      elMuted: el.muted,
      elVol: el.volume,
      pct: document.querySelector('.wp-person-pct')?.textContent
    };
  });
await setVol(A, 150);
await sleep(600);
const b150 = await boostState();
ck(
  "volume 150%: Bob through a 1.5x gain on Alice's chosen speaker, his element playing muted; the row says 150%",
  b150.boost &&
    b150.gain === 1.5 &&
    b150.ctx === 'running' &&
    b150.sink === spk.value &&
    b150.elMuted === true &&
    b150.pct === '150%',
  b150
);
const lvl = await A.evaluate(
  () =>
    new Promise<{ sum: number; peak: number; ratio: number | null }>(res => {
      // the voice really is louder: sample by sample, after vs before
      const b = Object.values(window.__wpCall._debug.peers())[0]?.boost;
      if (!b) throw new Error('no voice past 100%');
      const ctx = b.gain.context,
        a0 = ctx.createAnalyser(),
        a1 = ctx.createAnalyser();
      b.src.connect(a0);
      b.lim.connect(a1);
      const x0 = new Float32Array(a0.fftSize),
        x1 = new Float32Array(a1.fftSize);
      let s0 = 0,
        s1 = 0,
        n = 0,
        peak = 0;
      const iv = setInterval(() => {
        a0.getFloatTimeDomainData(x0);
        a1.getFloatTimeDomainData(x1);
        for (const [i, sample] of x0.entries()) {
          const a = Math.abs(sample);
          peak = Math.max(peak, a);
          if (a > 1e-4 && a < 0.3) {
            s0 += a;
            s1 += Math.abs(x1[i] ?? 0);
          }
        }
        n++; // (the clipper's linear range)
        if (n >= 40) {
          clearInterval(iv);
          b.src.disconnect(a0);
          b.lim.disconnect(a1);
          res({ sum: +s0.toFixed(1), peak: +peak.toFixed(3), ratio: s0 ? +(s1 / s0).toFixed(3) : null });
        }
      }, 25);
    })
);
ck(
  "...and it is louder: 1.5x the voice's own level (below the clipper's knee)",
  lvl.sum > 0 && lvl.ratio !== null && Math.abs(lvl.ratio - 1.5) < 0.05,
  lvl
);
await setVol(A, 200);
await sleep(400);
ck('volume 200%: a 2x gain', (await boostState()).gain === 2, await boostState());
await A.click('.wp-person-mute');
await sleep(300);
const bm = await boostState();
ck('mute while boosted: silent (no gain path, element at 0)', !bm.boost && bm.elVol === 0, bm);
await A.click('.wp-person-mute');
await setVol(A, 100);
await sleep(400);
const b100 = await boostState();
ck(
  'back to 100%: the element alone again, unmuted, at full',
  !b100.boost && b100.elMuted === false && b100.elVol === 1,
  b100
);

// Firefox and Safari can give an element a speaker, but not an AudioContext: Cara's browser is one of those
const C = await open('Cara', () => {
  delete AudioContext.prototype.setSinkId;
  const direct = (window.__toDefault = new Set());
  const heard = (name: 'connect' | 'disconnect', hear: (node: AudioNode, to: unknown) => void) => {
    const real: unknown = Reflect.get(AudioNode.prototype, name);
    if (typeof real !== 'function') throw new Error('no ' + name);
    Reflect.set(AudioNode.prototype, name, function (this: AudioNode, ...args: unknown[]): unknown {
      hear(this, args[0]);
      const done: unknown = Reflect.apply(real, this, args);
      return done;
    });
  };
  heard('connect', (node, to) => void (to === node.context.destination && direct.add(node)));
  heard('disconnect', node => void direct.delete(node));
});
await C.click('.wp-dock [data-wp="callbtn"]');
await C.click('[data-wp="callbtnvoice"]');
await C.waitForFunction(
  () => Object.values(window.__wpCall.snapshot().peers).filter(p => p.state === 'connected').length === 2,
  null,
  { timeout: 20000 }
);
await C.click('.wp-dock [data-wp="settings"]');
const heard = () =>
  C.evaluate(async () => {
    const bob = Object.values(window.__wpCall._debug.peers()).find(p => p.user === 'Bob');
    if (!bob) throw new Error('no Bob in the call');
    const ctx = bob.boost?.gain.context,
      el = document.querySelector<HTMLAudioElement>('[data-wp-call-boost]');
    let loud = 0;
    if (el?.srcObject instanceof MediaStream && ctx instanceof AudioContext) {
      const ear = ctx.createAnalyser();
      ctx.createMediaStreamSource(el.srcObject).connect(ear);
      const x = new Float32Array(ear.fftSize);
      for (let i = 0; i < 60; i++) {
        await new Promise(done => setTimeout(done, 25));
        ear.getFloatTimeDomainData(x);
        loud = Math.max(loud, ...x);
      }
    }
    return {
      boost: !!bob.boost,
      ctx: ctx?.state,
      spk: el && !el.paused && !el.muted ? el.sinkId : null,
      loud: +loud.toFixed(2),
      onDefault: window.__toDefault.size > 0
    };
  });
await setVol(C, 150, '.wp-person[data-user="Bob"]');
await sleep(600);
const h0 = await heard();
ck(
  'no speaker for a context: at 150% with no speaker chosen, from the context',
  h0.boost && h0.onDefault && h0.spk === null,
  h0
);
const spkC = (await option(C, 'devspk', 'Output 1')).value;
await C.selectOption('[data-wp="devspk"]', spkC);
await sleep(600);
const h1 = await heard();
ck(
  '...with one chosen, on that one alone',
  h1.boost && h1.ctx === 'running' && h1.spk === spkC && h1.loud > 0.1 && !h1.onDefault,
  { ...h1, spkC }
);
await C.selectOption('[data-wp="devspk"]', '');
await sleep(600);
const h2 = await heard();
ck('...and back on the default', h2.boost && h2.spk === '' && h2.loud > 0.1 && !h2.onDefault, h2);
await C.context().close();

// ---- 5 camera switch (2 fake cameras) ----
const cams = await A.$eval('[data-wp="devcam"]', (s: HTMLSelectElement) =>
  [...s.options].map(o => o.value).filter(Boolean)
);
const [, second] = cams;
if (second) {
  const camera = () =>
    A.evaluate(() => {
      const t = Object.values(window.__wpCall._debug.peers())[0]?.tx.video?.sender.track;
      if (!t) throw new Error('no picture is sent');
      return { id: t.id, dev: t.getSettings().deviceId };
    });
  const c0 = await camera();
  await A.selectOption('[data-wp="devcam"]', second);
  await sleep(1500);
  const c1 = await camera();
  ck('camera switch: the video sent to Bob comes from the chosen camera', c1.id !== c0.id && c1.dev === second, c1);
  await sleep(1500);
  ck(
    "camera switch: Bob's tile still live",
    await B.evaluate(() => {
      const v = document.querySelector<HTMLVideoElement>('.wp-tile:not(.wp-tile--self) video');
      return !!v && v.videoWidth > 0;
    })
  );
} else ck('camera switch (needs 2 fake cameras)', false, cams);

await cr.close();
srv.kill();
sh.kill();
console.log(fails ? 'DEVICES FAIL' : 'DEVICES OK');
process.exit(fails ? 1 : 0);
