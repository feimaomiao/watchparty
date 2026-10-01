// The auto-hidden dock under a REAL mouse (headless Chrome never runs hover from synthetic events
// the way a person does), with its saved spot at every edge and corner:
//   1. it never changes size or moves: reappearing, hovered, or dragged through all four corners
//      (it used to be a small pill that grew on hover -- left/up at the right/bottom edges, so the
//      pill jumped out from under the mouse),
//   2. it is one row (a fixed box measured near the right edge shrank to the room left and wrapped),
//   3. a click in the first moments after it reappears under the mouse never reaches Leave (the
//      click was aimed at the Jellyfin page under the hidden dock),
//   4. Leave still works when clicked on purpose.
// Usage: node web/run-dock-hover.js   Exit 0 = ok, 1 = failure, 2 = playwright missing.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.log('SKIP dock hover: playwright not installed (npm install)'); process.exit(2); }
const dir = __dirname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
// served from loopback, not file:// (keeps localStorage and the page origin ordinary)
const srv = http.createServer((q, r) => {
  const f = path.join(dir, path.basename(q.url.split('?')[0]));
  fs.readFile(f, (e, b) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); r.end(b); });
}).listen(0, '127.0.0.1');
srv.on('listening', async () => {
  const base = 'http://127.0.0.1:' + srv.address().port + '/pw-dock-hover.html';
  const browser = await chromium.launch({ channel: 'chrome' });
  const fails = [];
  const dockBox = p => p.evaluate(() => { const r = document.querySelector('.wp-dock').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
  try {
    const W = 1400, H = 900, same = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
    for (const [fx, fy] of [[0, 0], [0.5, 0], [1, 0], [0, 0.5], [1, 0.5], [0, 1], [0.5, 1], [1, 1]]) {
      const tag = 'pos=' + fx + ',' + fy + ': ';
      const p = await browser.newPage({ viewport: { width: W, height: H } });
      await p.goto(base + '?pos=' + fx + ',' + fy);
      await p.waitForSelector('.wp-dock');
      await p.mouse.move(W / 2, H / 2);
      await p.waitForTimeout(200);
      const b0 = await dockBox(p);
      if (b0.h > 60) fails.push(tag + 'dock wrapped (h=' + b0.h + ', w=' + b0.w + ')');
      // Leave's spot, then idle until the dock hides
      const lv = await p.evaluate(() => { const q = document.querySelector('[data-wp=callleave]').getBoundingClientRect(); return [q.x + q.width / 2, q.y + q.height / 2]; });
      await p.waitForTimeout(3600);
      if (!(await p.evaluate(() => document.querySelector('.wp-dock').classList.contains('wp-dock--gone')))) fails.push(tag + 'did not hide when the mouse stopped');
      await p.mouse.move(lv[0], lv[1], { steps: 4 });                // moving onto it: it reappears under the mouse
      await p.mouse.down(); await p.mouse.up();                       // the click aimed at the page under it
      await p.waitForTimeout(100);
      const b1 = await dockBox(p);
      if (!same(b0, b1)) fails.push(tag + 'reappeared at another size/spot ' + JSON.stringify([b0, b1]));
      if (await p.evaluate(() => window.__left || 0)) fails.push(tag + 'a click right after it reappeared left the call');
      await p.mouse.move(b0.x + b0.w / 2, b0.y + b0.h / 2, { steps: 4 });   // hovered
      await p.waitForTimeout(200);
      const b2 = await dockBox(p);
      if (!same(b0, b2)) fails.push(tag + 'hover changed it ' + JSON.stringify([b0, b2]));
      await p.waitForTimeout(500);
      await p.mouse.move(lv[0], lv[1], { steps: 2 }); await p.mouse.down(); await p.mouse.up();
      await p.waitForTimeout(100);
      if ((await p.evaluate(() => window.__left || 0)) !== 1) fails.push(tag + 'a deliberate Leave click did not leave');
      // dragged by the grip through all four corners: never a different size
      const g = await p.evaluate(() => { const r = document.querySelector('.wp-dk-grip').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
      await p.mouse.move(g[0], g[1]); await p.mouse.down();
      const sizes = new Set();
      let at = g;
      for (const t of [[W - 1, H - 1], [W - 1, 1], [1, 1], [1, H - 1], [W / 2, H / 2]]) {
        for (let i = 1; i <= 8; i++) {
          await p.mouse.move(at[0] + (t[0] - at[0]) * i / 8, at[1] + (t[1] - at[1]) * i / 8);
          const b = await dockBox(p); sizes.add(b.w + 'x' + b.h);
        }
        at = t;
      }
      await p.mouse.up(); await p.waitForTimeout(100);
      const b3 = await dockBox(p); sizes.add(b3.w + 'x' + b3.h);
      if (sizes.size !== 1 || !sizes.has(b0.w + 'x' + b0.h)) fails.push(tag + 'size changed while dragged: ' + [...sizes].join(' '));
      await p.close();
    }
  } catch (e) { fails.push('RUNNER_ERROR: ' + e.message); }
  await browser.close(); srv.close();
  console.log(fails.length ? 'FAIL dock hover: ' + fails.join('; ') : 'ok   dock hover');
  process.exit(fails.length ? 1 : 0);
});
