// Screenshots of each call layout (Sidebar, Split, chat off, Theater, drag, unread, fullscreen) in a real
// 2-person call: real server + overlay + call.js, fake cameras, a canvas stand-in for the movie.
// Manual visual check, not in run-tests.sh (needs ports 8797/8810 free, ~30 s).
// Usage (repo root): node tests/e2e_call/layout_shots.js <screenshot-dir>
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const PY = require('fs').existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const SRV = path.join(ROOT, 'tests/e2e_call/servers.py');
const OUT = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const srv = spawn(PY, [SRV], { stdio: 'ignore' }); await sleep(1500);
  const shells = spawn(PY, [SRV, 'shells'], { stdio: 'ignore' }); await sleep(1200);
  const cr = await chromium.launch({ channel: 'chrome', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'] });
  async function open(user) {
    const ctx = await cr.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.grantPermissions(['camera', 'microphone']);
    const p = await ctx.newPage();
    p.on('pageerror', e => console.log(user, 'pageerror', e.message));
    await p.goto('http://127.0.0.1:8810/?u=' + user);
    // a stand-in movie: full-window player like Jellyfin's, so the docked shrink rules apply
    await p.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
      const g = c.getContext('2d'); let t = 0;
      setInterval(() => { const gr = g.createLinearGradient(0, 0, 1280, 720); gr.addColorStop(0, '#1d3557'); gr.addColorStop(1, '#6d2e46');
        g.fillStyle = gr; g.fillRect(0, 0, 1280, 720); g.fillStyle = 'rgba(255,255,255,.85)'; g.font = 'bold 64px sans-serif';
        g.fillText('THE MOVIE', 460, 380); g.font = '28px sans-serif'; g.fillText('00:' + String(12 + (t++ % 40)).padStart(2, '0'), 590, 430); }, 200);
      const v = document.getElementById('movie'); v.srcObject = c.captureStream(5); v.play();
      v.className = 'htmlvideoplayer';
      v.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;background:#000;object-fit:contain';
      document.body.style.margin = '0'; document.body.style.background = '#000';
    });
    await p.waitForSelector('.wp-btn', { timeout: 15000 });
    await p.click('.wp-btn');
    await p.waitForFunction(() => { const b = document.querySelector('[data-wp="callbtn"]'); return b && !b.hidden; }, null, { timeout: 15000 });
    return p;
  }
  const A = await open('Alice'), B = await open('Bob');
  const shot = async (name) => { await A.mouse.move(700, 450); await sleep(700); await A.screenshot({ path: `${OUT}/${name}.png` }); console.log('shot', name); };
  const settings = async () => { await A.click('.wp-panel [data-wp="settings"]'); await sleep(250); };
  const pick = async (lay) => { await settings(); await A.click(`[data-wp-lay="${lay}"]`); await sleep(150); await settings(); await sleep(300); };
  const say = (t) => B.evaluate(t => { const i = document.querySelector('[data-wp="input"]'); i.value = t; i.form.requestSubmit(); }, t);
  // Bob starts a call; Alice sees it in her header (Join + video button at the widest), then from the pill
  await B.click('[data-wp="callbtn"]'); await sleep(1500);
  const head = await (await A.$('.wp-head')).boundingBox();
  await A.screenshot({ path: `${OUT}/0a-header-live.png`, clip: { x: head.x, y: head.y, width: head.width, height: head.height } });
  console.log('header fits:', JSON.stringify(await A.evaluate(() => { const h = document.querySelector('.wp-head'); const out = [];
    h.querySelectorAll(':scope > *').forEach(el => { if (el.hidden || getComputedStyle(el).display === 'none') return; const r = el.getBoundingClientRect();
      out.push([el.dataset.wp || el.className, Math.round(r.width), el.scrollWidth > el.clientWidth + 1 ? 'CLIPPED' : 'ok']); });
    return { overflow: h.scrollWidth > h.clientWidth + 1, items: out }; })));
  await A.click('.wp-panel [data-wp="close"]'); await sleep(400);
  await A.screenshot({ path: `${OUT}/0b-join-pill.png` }); console.log('shot 0b-join-pill');
  await A.click('.wp-joinpill [data-wp="pillvideo"]');
  await B.click('[data-wp="callcam"]');
  await A.waitForFunction(() => { const v = document.querySelector('.wp-tile video'); return v && v.videoWidth > 0; }, null, { timeout: 20000 });
  console.log('pill video join:', JSON.stringify(await A.evaluate(() => ({ camOn: __wpCall.snapshot().local.cam, panelOpen: document.body.classList.contains('wp-open') }))));
  await say('this part is so good'); await sleep(300); await say('wait for the twist'); await sleep(1200);
  await shot('1-sidebar');
  await settings(); await A.screenshot({ path: `${OUT}/1b-settings.png` }); console.log('shot 1b-settings'); await settings();
  await pick('split'); await shot('2-split');
  await A.click('[data-wp="callchat"]'); await sleep(500); await shot('3-split-chatoff');
  await A.click('[data-wp="callchat"]'); await sleep(300);
  await pick('theater'); await shot('4-theater-docked-chat');
  await settings(); await A.check('[data-wp="laychatfloat"]'); await sleep(150); await settings(); await sleep(400);
  await shot('4a-theater-float-chat');
  // the floating chat must go see-through after 8 s even though call.js re-emits ~1/s (fake mic)
  await A.evaluate(() => document.activeElement && document.activeElement.blur());
  await A.mouse.move(400, 300); await sleep(9500);
  const idle = await A.evaluate(() => document.body.classList.contains('wp-chat-idle'));
  console.log((idle ? 'ok  ' : 'FAIL') + ' floating chat went see-through after 9.5 s idle in a live call');
  await A.screenshot({ path: `${OUT}/4b-theater-idle.png` });
  const f = await A.$('.wp-float'); const r = await f.boundingBox();
  await A.mouse.move(r.x + r.width / 2, r.y + r.height / 3); await sleep(400);
  await A.screenshot({ path: `${OUT}/5-theater-hover.png` }); console.log('shot 5-theater-hover');
  // drag the camera to the bottom-left, then chat off from the floater
  await A.mouse.down(); await A.mouse.move(r.x - 300, r.y + 200, { steps: 8 }); await A.mouse.move(60, 560, { steps: 8 }); await A.mouse.up();
  await A.click('.wp-float [data-wp="callchat"]', { force: true });
  await sleep(500);
  await shot('6-theater-dragged-chatoff');
  await say('you there?'); await sleep(800);
  const r2 = await (await A.$('.wp-float')).boundingBox();
  await A.mouse.move(r2.x + r2.width / 2, r2.y + r2.height / 3); await sleep(400);
  await A.screenshot({ path: `${OUT}/7-theater-unread.png` }); console.log('shot 7-theater-unread');
  // chat back on; Sidebar with the (global) floating chat: camera column + chat beside it
  await A.click('.wp-float [data-wp="callchat"]', { force: true }); await sleep(300);
  await pick('sidebar');
  await say('floating now');
  await A.mouse.move(300, 300); await sleep(900); await A.screenshot({ path: `${OUT}/9-sidebar-floatchat.png` }); console.log('shot 9-sidebar-floatchat');
  await A.evaluate(() => document.activeElement && document.activeElement.blur());
  await sleep(9000); await A.screenshot({ path: `${OUT}/9b-sidebar-floatchat-idle.png` }); console.log('shot 9b-sidebar-floatchat-idle');
  // drag the chat by its header to the top-left of the movie, and turn the resting background down
  const hb = await (await A.$('.wp-panel .wp-title')).boundingBox();
  await A.mouse.move(hb.x + 10, hb.y + 8); await A.mouse.down();
  await A.mouse.move(300, 200, { steps: 6 }); await A.mouse.move(40, 30, { steps: 6 }); await A.mouse.up();
  await settings();
  await A.$eval('[data-wp="layalpha"]', el => { el.value = '20'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await settings(); await A.mouse.move(600, 700); await sleep(600);
  await A.screenshot({ path: `${OUT}/9c-chat-dragged-20pct.png` }); console.log('shot 9c-chat-dragged-20pct',
    JSON.stringify(await A.evaluate(() => { const r = document.querySelector('.wp-panel').getBoundingClientRect(); return [r.left, r.top].map(Math.round); })));
  // back to Theater for the fullscreen check
  await pick('theater');
  // true fullscreen the way Jellyfin does it (whole page), from a real click
  await A.evaluate(() => document.addEventListener('click', e => { if (e.target.id === 'movie' || e.target === document.body) document.documentElement.requestFullscreen(); }, { once: true }));
  await A.mouse.click(900, 200); await sleep(1200);
  console.log('fullscreen:', JSON.stringify(await A.evaluate(() => { const f = document.querySelector('.wp-float'), q = f.getBoundingClientRect();
    const h = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
    return { fsEl: document.fullscreenElement === document.documentElement, floatOnTop: !!(h && f.contains(h)), rect: [q.left, q.top, q.width, q.height].map(Math.round) }; })));
  await A.screenshot({ path: OUT + '/8-fullscreen.png' });
  console.log('float box', JSON.stringify(r2), 'pos pref', await A.evaluate(() => localStorage.getItem('wp_float_pos')));
  await cr.close(); srv.kill(); shells.kill();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
