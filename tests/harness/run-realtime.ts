// Runs the real-time browser harnesses (tests/harness/realtime-*.html) — the ones that drive real
// RTCPeerConnections, which never settle under --virtual-time-budget and can't use --dump-dom
// (it dumps at the load event). Uses the system Chrome or Firefox, fake camera/mic.
// Usage: node tests/harness/run-realtime.ts [moz-firefox] [files...]   (default: every tests/harness/realtime-*.html)
// Exit 0 = all *_OK, 1 = a failure, 2 = playwright missing (npm install in the repo root).
import fs from 'node:fs';
import path from 'node:path';
import { Missing } from '../toolchain.ts';

const harness = await import('./serve.ts').catch((e: unknown) => {
  if (!(e instanceof Missing)) throw e;
  console.log('SKIP realtime harnesses: playwright not installed (npm install)');
  process.exit(2);
});
const { serve, launch } = harness;
const dir = import.meta.dirname,
  asked = process.argv.slice(2).filter(a => a.endsWith('.html'));
const files = asked.length
  ? asked
  : fs
      .readdirSync(dir)
      .filter(f => /^realtime-.*\.html$/.test(f))
      .map(f => path.join(dir, f));
const srv = await serve();
const browser = await launch([
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio'
]); // the fake mic beeps; keep call audio off the real speakers
let failed = 0;
for (const f of files) {
  const page = await browser.newPage();
  const t0 = Date.now();
  let title: string;
  try {
    await page.goto(srv.url + '/' + path.basename(f)); // (Firefox: each file:// page is an origin of its own)
    await page.waitForFunction(() => !/_PENDING$/.test(document.title), null, { timeout: 220000 });
    title = await page.title();
  } catch (e) {
    title = 'RUNNER_ERROR: ' + (e instanceof Error ? e.message : String(e));
  }
  const ok = /_OK$/.test(title);
  if (!ok) failed++;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${path.basename(f)} ${((Date.now() - t0) / 1000).toFixed(1)}s ${ok ? '' : title}`
  );
  await page.close();
}
await browser.close();
srv.close();
process.exit(failed ? 1 : 0);
