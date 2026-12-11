// Screenshots of the layouts in a real 2-person call (chat Sidebar/Floating x video Sidebar/Floating,
// chat off, the sidebar on the left, the dock + settings, fullscreen): real server + overlay +
// call.js, fake cameras, a canvas stand-in for the movie.
// Manual visual check, not in run-tests.sh (needs ports 8797/8810 free, ~30 s).
// Usage (repo root): node tests/e2e_call/layout_shots.js <screenshot-dir>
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
(async () => {
  const srv = spawn(PY, [SRV], { stdio: 'ignore' });
  await sleep(1500);
  const shells = spawn(PY, [SRV, 'shells'], { stdio: 'ignore' });
  await sleep(1200);
  const cr = await chromium.launch({
    channel: 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio']
  });
  async function open(user) {
    const ctx = await cr.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.grantPermissions(['camera', 'microphone']);
    const p = await ctx.newPage();
    p.on('pageerror', e => console.log(user, 'pageerror', e.message));
    await p.goto('http://127.0.0.1:8810/?u=' + user);
    // a stand-in movie: full-window player like Jellyfin's, so the docked shrink rules apply
    await p.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 1280;
      c.height = 720;
      const g = c.getContext('2d');
      let t = 0;
      setInterval(() => {
        const gr = g.createLinearGradient(0, 0, 1280, 720);
        gr.addColorStop(0, '#1d3557');
        gr.addColorStop(1, '#6d2e46');
        g.fillStyle = gr;
        g.fillRect(0, 0, 1280, 720);
        g.fillStyle = 'rgba(255,255,255,.85)';
        g.font = 'bold 64px sans-serif';
        g.fillText('THE MOVIE', 460, 380);
        g.font = '28px sans-serif';
        g.fillText('00:' + String(12 + (t++ % 40)).padStart(2, '0'), 590, 430);
      }, 200);
      const v = document.getElementById('movie');
      v.srcObject = c.captureStream(5);
      v.play();
      v.className = 'htmlvideoplayer';
      v.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;background:#000;object-fit:contain';
      document.body.style.margin = '0';
      document.body.style.background = '#000';
    });
    await p.waitForSelector('.wp-btn', { timeout: 15000 });
    await p.click('.wp-btn');
    await p.waitForFunction(
      () => {
        const b = document.querySelector('[data-wp="callbtn"]');
        return b && !b.hidden;
      },
      null,
      { timeout: 15000 }
    );
    return p;
  }
  const A = await open('Alice'),
    B = await open('Bob');
  const shot = async name => {
    await A.mouse.move(700, 450);
    await sleep(700);
    await A.screenshot({ path: `${OUT}/${name}.png` });
    console.log('shot', name);
  };
  const settings = async on => {
    const open = await A.evaluate(() => {
      const s = document.querySelector('.wp-setpanel');
      return !!s && s.style.display !== 'none';
    });
    if (open !== on) {
      await A.click('.wp-dock [data-wp="settings"]');
      await sleep(250);
    }
  };
  const mode = async (which, m) => {
    await settings(true);
    await A.click(`.wp-setpanel [data-tab="${which === 'chat' ? 'general' : 'call'}"]`); // the tab that holds it
    await A.click(`[data-wp="set${which}"] [data-mode="${m}"]`);
    await sleep(150);
    await settings(false);
    await sleep(300);
  };
  const say = t =>
    B.evaluate(t => {
      const i = document.querySelector('[data-wp="input"]');
      i.value = t;
      i.form.requestSubmit();
    }, t);
  // Bob starts a call; Alice sees it in her dock and joins with the camera in one click
  await B.click('.wp-dock [data-wp="callbtn"]');
  await B.click('.wp-dock [data-wp="callbtnvoice"]');
  await sleep(1500);
  await A.click('.wp-btn');
  await sleep(300); // Alice closes her chat
  await A.screenshot({ path: `${OUT}/0-dock-live.png` });
  console.log('shot 0-dock-live');
  await A.click('.wp-dock [data-wp="callbtn"]');
  await sleep(300);
  await A.screenshot({ path: `${OUT}/0c-call-menu.png` });
  console.log('shot 0c-call-menu');
  await A.click('.wp-dock [data-wp="callbtncam"]');
  await B.click('.wp-dock [data-wp="callcam"]');
  await A.waitForFunction(
    () => {
      const v = document.querySelector('.wp-tile:not(.wp-tile--self) video');
      return v && v.videoWidth > 0;
    },
    null,
    { timeout: 20000 }
  );
  await say('this part is so good');
  await sleep(300);
  await say('wait for the twist');
  await sleep(800);
  await shot('1-video-column-chat-closed');
  await A.click('.wp-btn');
  await sleep(400);
  await shot('2-chat-sidebar-video-sidebar');
  await settings(true);
  await A.screenshot({ path: `${OUT}/2b-settings.png` });
  console.log('shot 2b-settings');
  await settings(false);
  await mode('chat', 'float');
  await shot('3-chat-float-video-sidebar');
  await mode('video', 'float');
  await shot('4-both-floating');
  await mode('chat', 'sidebar');
  await shot('5-chat-sidebar-video-float');
  // the floating chat must go see-through after 8 s even though call.js re-emits ~1/s (fake mic)
  await mode('chat', 'float');
  await A.evaluate(() => document.activeElement && document.activeElement.blur());
  await A.mouse.move(400, 300);
  await sleep(9500);
  const idle = await A.evaluate(() => document.body.classList.contains('wp-chat-idle'));
  console.log((idle ? 'ok  ' : 'FAIL') + ' floating chat went see-through after 9.5 s idle in a live call');
  await A.screenshot({ path: `${OUT}/6-both-floating-idle.png` });
  console.log('shot 6-both-floating-idle');
  // chat off, video sidebar: the camera column alone
  await mode('video', 'sidebar');
  await A.click('.wp-btn');
  await sleep(400); // close the chat: cameras keep their column
  await say('you there?');
  await sleep(600);
  await shot('7-chat-off-video-column');
  await A.click('.wp-btn');
  await sleep(300); // chat back on
  // drag the chat button to the left: the sidebar docks on the left
  await mode('chat', 'sidebar');
  const bb = await (await A.$('.wp-dk-grip')).boundingBox();
  await A.mouse.move(bb.x + 3, bb.y + 5);
  await A.mouse.down();
  await A.mouse.move(400, bb.y + 5, { steps: 6 });
  await A.mouse.move(40, bb.y + 5, { steps: 6 });
  await A.mouse.up();
  await sleep(500);
  console.log('side:', await A.evaluate(() => localStorage.getItem('wp_side')));
  await shot('8-left-sidebar');
  await mode('chat', 'float');
  await shot('9-left-camera-column-float-chat');
  // back to the right, both floating, for the fullscreen check
  const bb2 = await (await A.$('.wp-dk-grip')).boundingBox();
  await A.mouse.move(bb2.x + 3, bb2.y + 5);
  await A.mouse.down();
  await A.mouse.move(900, bb2.y + 5, { steps: 6 });
  await A.mouse.move(1400, bb2.y + 5, { steps: 6 });
  await A.mouse.up();
  await mode('video', 'float');
  const r2 = await (await A.$('.wp-vbox')).boundingBox();
  // true fullscreen the way Jellyfin does it (whole page), from a real click
  await A.evaluate(() =>
    document.addEventListener(
      'click',
      e => {
        if (e.target.id === 'movie' || e.target === document.body) document.documentElement.requestFullscreen();
      },
      { once: true }
    )
  );
  await A.mouse.click(900, 200);
  await sleep(1200);
  console.log(
    'fullscreen:',
    JSON.stringify(
      await A.evaluate(() => {
        const f = document.querySelector('.wp-vbox'),
          q = f.getBoundingClientRect();
        const h = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
        return {
          fsEl: document.fullscreenElement === document.documentElement,
          floatOnTop: !!(h && f.contains(h)),
          rect: [q.left, q.top, q.width, q.height].map(Math.round)
        };
      })
    )
  );
  await A.screenshot({ path: OUT + '/8-fullscreen.png' });
  console.log(
    'float box',
    JSON.stringify(r2),
    'pos pref',
    await A.evaluate(() => localStorage.getItem('wp_float_pos'))
  );
  await cr.close();
  srv.kill();
  shells.kill();
})().catch(e => {
  console.error('FAIL', e.message);
  process.exit(1);
});
