// The auto-hidden dock under a REAL mouse (headless Chrome never runs hover from synthetic events
// the way a person does): hovering the small pill grows the full dock, and
//   1. the pill stays under the pointer (it used to grow sideways and put Leave there, so a
//      click aimed at the pill -- or the Jellyfin page under it -- left the call),
//   2. a click in the first moments after growing never reaches a control other than the pill,
//   3. near the right edge the full dock is ONE row (it was measured where the pill sat, shrank
//      to the few px left of the edge and wrapped into three),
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
  const dockBox = p => p.evaluate(() => { const r = document.querySelector('.wp-dock').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  try {
    for (const fx of [0, 0.25, 0.5, 0.75, 1]) {
      const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      await p.goto(base + '?pos=' + fx + ',0.1');
      await p.waitForSelector('.wp-dock');
      await p.mouse.move(5, 890);
      await p.waitForTimeout(3600);                                  // idle: the dock hides
      let b = await dockBox(p);
      await p.mouse.move(b.x + b.w / 2, b.y + b.h + 60, { steps: 5 }); // movement: back as the small pill
      await p.waitForTimeout(300);
      b = await dockBox(p);
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      await p.mouse.move(cx, cy, { steps: 8 });                      // onto it: the full dock
      await p.waitForTimeout(200);
      const r = await p.evaluate(([x, y]) => {
        const e = document.elementFromPoint(x, y), d = document.querySelector('.wp-dock').getBoundingClientRect();
        return { onPill: !!(e && e.closest('.wp-btn')), under: e && (e.dataset.wp || e.className), mini: document.querySelector('.wp-dock').classList.contains('wp-dock--mini'), w: d.width, h: d.height };
      }, [cx, cy]);
      const tag = 'fx=' + fx + ': ';
      if (r.mini) fails.push(tag + 'hover did not grow the dock');
      if (r.h > 60) fails.push(tag + 'full dock wrapped (h=' + Math.round(r.h) + ', w=' + Math.round(r.w) + ')');
      if (fx < 1 && !r.onPill) fails.push(tag + 'pill not under the pointer after growing (under: ' + r.under + ')');
      await p.mouse.down(); await p.mouse.up();                      // the click that used to leave
      await p.waitForTimeout(100);
      if (await p.evaluate(() => window.__left || 0)) fails.push(tag + 'a click right after growing left the call');
      await p.mouse.move(cx + 1, cy); await p.waitForTimeout(700);
      const lv = await p.evaluate(() => { const q = document.querySelector('[data-wp=callleave]').getBoundingClientRect(); return [q.x + q.width / 2, q.y + q.height / 2]; });
      await p.mouse.move(lv[0], lv[1], { steps: 4 }); await p.mouse.down(); await p.mouse.up();
      await p.waitForTimeout(100);
      if ((await p.evaluate(() => window.__left || 0)) !== 1) fails.push(tag + 'a deliberate Leave click did not leave');
      await p.close();
    }
  } catch (e) { fails.push('RUNNER_ERROR: ' + e.message); }
  await browser.close(); srv.close();
  console.log(fails.length ? 'FAIL dock hover: ' + fails.join('; ') : 'ok   dock hover');
  process.exit(fails.length ? 1 : 0);
});
