// Screenshots of the camera views in a real 5-person call (spec 2026-09-28 §5b): Speaker view in
// the sidebar and as one floating window, Everyone with Cameras shown = 2 and the "+N" chip open,
// and the settings panel. Real server + overlay + call.js, fake cameras.
// Manual visual check, not in run-tests.sh (needs ports 8797/8810 free, ~60 s).
// Usage (repo root): node tests/e2e_call/views_shots.js <screenshot-dir>
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const PY = require('fs').existsSync(path.join(ROOT, '.venv/bin/python'))
  ? path.join(ROOT, '.venv/bin/python')
  : 'python3';
const SRV = path.join(ROOT, 'tests/e2e_call/servers.py');
const OUT = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let srv, shells;
(async () => {
  srv = spawn(PY, [SRV], { stdio: 'ignore' });
  await sleep(1500);
  shells = spawn(PY, [SRV, 'shells'], { stdio: 'ignore' });
  await sleep(1200);
  const cr = await chromium.launch({
    channel: 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio']
  });
  const pages = [];
  for (const user of ['Alice', 'Bob', 'Cara', 'Dan', 'Eve']) {
    const ctx = await cr.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.grantPermissions(['camera', 'microphone']);
    const p = await ctx.newPage();
    p.on('pageerror', e => console.log(user, 'pageerror', e.message));
    await p.goto('http://127.0.0.1:8810/?u=' + user);
    await p.waitForFunction(() => !!document.querySelector('.wp-btn'), null, { timeout: 15000 });
    await p.click('.wp-btn');
    await p.waitForFunction(() => {
      const b = document.querySelector('[data-wp="callbtn"]');
      return b && !b.hidden && !b.disabled;
    });
    await p.click('[data-wp="callbtn"]');
    await p.click('[data-wp="callbtncam"]');
    pages.push(p);
    console.log('joined', user);
    await sleep(800);
  }
  const A = pages[0];
  await A.waitForFunction(() => document.querySelectorAll('.wp-tile:not(.wp-tile--self) video').length >= 4, null, {
    timeout: 30000
  });
  await sleep(4000);
  const shot = async name => {
    await A.mouse.move(700, 450);
    await sleep(800);
    await A.screenshot({ path: `${OUT}/${name}.png` });
    console.log('shot', name);
  };
  // the dock's gear opens the Settings sheet (servers.py's shell has one); its Close closes it
  const settings = async on => {
    const open = await A.evaluate(() => !document.getElementById('wp-settings').hidden);
    if (open !== on) await A.click(on ? '[data-wp="settings"]' : '#wp-settings-close');
  };
  const pick = async (sel, v) => {
    await settings(true);
    await A.click(`[data-wp="${sel}"] [data-mode="${v}"]`);
    await settings(false);
  };
  await shot('v1-everyone-sidebar-4');
  await pick('setview', 'speaker');
  await shot('v2-speaker-sidebar');
  await pick('setvideo', 'float');
  await shot('v3-speaker-floating');
  await pick('setview', 'everyone');
  await settings(true);
  await A.selectOption('[data-wp="setcammax"]', '2');
  await settings(false);
  await A.click('[data-wp="camsmore"]');
  await shot('v4-everyone-floating-2-plus');
  await settings(true);
  await sleep(500);
  await A.screenshot({ path: `${OUT}/v5-settings.png` });
  console.log('shot v5-settings');
  await cr.close();
  srv.kill();
  shells.kill();
})().catch(e => {
  console.error('ERR', e.message);
  try {
    srv.kill();
    shells.kill();
  } catch (x) {}
  process.exit(1);
});
