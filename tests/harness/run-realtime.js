// Runs the real-time browser harnesses (tests/harness/realtime-*.html) — the ones that drive real
// RTCPeerConnections, which never settle under --virtual-time-budget and can't use --dump-dom
// (it dumps at the load event). Uses the system Chrome, fake camera/mic.
// Usage: node tests/harness/run-realtime.js [files...]   (default: every tests/harness/realtime-*.html)
// Exit 0 = all *_OK, 1 = a failure, 2 = playwright missing (npm install in the repo root).
'use strict';
const fs = require('fs'),
  path = require('path');
let chromium;
try {
  ({ chromium } = require('../toolchain').playwright);
} catch (e) {
  console.log('SKIP realtime harnesses: playwright not installed (npm install)');
  process.exit(2);
}
const { CHROME } = require('../toolchain');
const dir = __dirname;
const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : fs
      .readdirSync(dir)
      .filter(f => /^realtime-.*\.html$/.test(f))
      .map(f => path.join(dir, f));
(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio'
    ]
  }); // the fake mic beeps; keep call audio off the real speakers
  let failed = 0;
  for (const f of files) {
    const page = await browser.newPage();
    const t0 = Date.now();
    let title;
    try {
      await page.goto('file://' + path.resolve(f));
      await page.waitForFunction(() => !/_PENDING$/.test(document.title), null, { timeout: 220000 });
      title = await page.title();
    } catch (e) {
      title = 'RUNNER_ERROR: ' + e.message;
    }
    const ok = /_OK$/.test(title);
    if (!ok) failed++;
    console.log(
      `${ok ? 'ok  ' : 'FAIL'} ${path.basename(f)} ${((Date.now() - t0) / 1000).toFixed(1)}s ${ok ? '' : title}`
    );
    await page.close();
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
