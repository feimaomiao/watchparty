import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser } from 'playwright';
import toolchain from '../toolchain.ts';
import { SHELLS } from './addresses.ts';
import { calls } from './calls.ts';

declare global {
  interface Window {
    __probeWorkers: number;
    __probeEnded: number;
  }
}
const { PY, CHROME, playwright } = toolchain;
const { chromium } = playwright;
const TEL = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wp-probe-')), 'telemetry.jsonl');
Object.assign(process.env, { WP_E2E_PROBE: '1', WP_E2E_TEL: TEL });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let fails = 0;
const ck = (name: string, ok: boolean, info?: unknown) => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!ok) fails++;
};
async function open(browser: Browser, user: string) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  await ctx.grantPermissions(['camera', 'microphone']);
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('wp_dock_hide', '0');
    } catch {}
    window.__probeWorkers = window.__probeEnded = 0;
    window.Worker = class extends Worker {
      constructor(url: string | URL) {
        super(url);
        window.__probeWorkers++;
      }
      terminate() {
        window.__probeEnded++;
        super.terminate();
      }
    };
  });
  const p = await ctx.newPage();
  await p.goto(SHELLS + '/?u=' + encodeURIComponent(user));
  await p.waitForSelector('.wp-btn', { timeout: 15000 });
  await p.click('.wp-btn');
  await p.waitForFunction(
    () => {
      const b = document.querySelector<HTMLElement>('[data-wp="callbtn"]');
      return b && !b.hidden;
    },
    null,
    { timeout: 15000 }
  );
  return p;
}
const srv = spawn(PY, [path.join(import.meta.dirname, 'servers.py')], { stdio: 'ignore' });
const shells = spawn(PY, [path.join(import.meta.dirname, 'servers.py'), 'shells'], { stdio: 'ignore' });
await sleep(2000);
const flags = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'];
const one = await chromium.launch({ executablePath: CHROME, args: flags }),
  two = await chromium.launch({ executablePath: CHROME, args: flags });
try {
  const A = await open(one, 'Alice'),
    B = await open(two, 'Bob');
  for (const p of [A, B]) {
    await p.click('[data-wp="callbtn"]');
    await p.click('[data-wp="callbtnvoice"]');
  }
  await A.waitForFunction(
    () => {
      const s = window.__wpCall && window.__wpCall.snapshot();
      return s && Object.values(s.peers).some(x => x.state === 'connected');
    },
    null,
    { timeout: 20000 }
  );
  ck('the two are in a call', true);
  await sleep(3000);
  for (const [name, p] of [
    ['Alice', A],
    ['Bob', B]
  ] as const) {
    const workers = await p.evaluate(() => window.__probeWorkers);
    ck(name + "'s page started the probe's Worker", workers === 1, workers);
  }
  const probed = async () => (await calls()).live[0]?.pairs.filter(r => r.relayN !== undefined) ?? [];
  let rows: Awaited<ReturnType<typeof probed>> = [];
  for (let i = 0; i < 50 && rows.length < 2; i++) {
    await sleep(1000);
    rows = await probed();
  }
  ck("both callers' rows carry the probe's numbers", rows.length === 2, rows.length);
  for (const r of rows) {
    const { relayN: n = NaN, relayP50: p50 = NaN, relayP99: p99 = NaN } = r;
    const got = {
      n: r.relayN,
      p50: r.relayP50,
      p99: r.relayP99,
      max: r.relayMax,
      gap: r.relayGapMs,
      late: r.relayLate,
      lost: r.relayLost,
      reopens: r.relayReopens
    };
    ck(r.user + ': about 30 s of packets came back', n > 1000 && n <= 1600, got);
    ck(r.user + ': round trips are loopback-quick', p50 <= 20 && p99 <= 250, got);
    ck(r.user + ': nothing lost, no reopen', r.relayLost === 0 && r.relayReopens === 0, got);
    ck(r.user + ': the direct call rides the same row', typeof r.rttMs === 'number' && !!r.cand, {
      rttMs: r.rttMs,
      cand: r.cand
    });
  }
  await A.evaluate(() => window.__wpCall.leave('test'));
  await sleep(500);
  const after = await A.evaluate(() => [window.__wpCall.inCall(), window.__probeEnded]);
  ck('leaving the call ends the Worker', after[0] === false && after[1] === 1, after);
  const tel = fs.existsSync(TEL) ? fs.readFileSync(TEL, 'utf8') : '';
  ck('the numbers are in telemetry.jsonl too', /"relayP50":/.test(tel));
} catch (e) {
  ck('ran to the end', false, (e instanceof Error ? e.message : String(e)).split('\n')[0]);
} finally {
  for (const b of [one, two]) await b.close().catch(() => {});
  srv.kill();
  shells.kill();
}
console.log(fails ? fails + ' FAILED' : 'relay probe: all ok');
process.exit(fails ? 1 : 0);
