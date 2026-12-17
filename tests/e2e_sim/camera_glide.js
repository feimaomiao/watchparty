// The cameras glide to their new place (overlay-call.js flyTo, 2026-12-16) between the side column, the half
// screen of the room's home and pure call, in a real call in a real room. Every frame of each change is
// looked at: the picture shown for each camera (the stand-in while there is one, else its tile) is never
// missing, moves there in steps, and ends exactly on its tile, with nothing left behind.
//   sidebar -> pure -> sidebar -> home (half) -> pure -> half -> sidebar; pure on and off again mid-way;
//   a camera turned on its side; the same from the Settings sheet (and column <-> windows), behind it; then with reduced motion: no stand-in at all.
//   node tests/e2e_sim/camera_glide.js [float] [screenshot-dir]      (lib.js has the setup)
const L = require('./lib');
const fs = require('fs'),
  path = require('path');
const mode = process.argv.includes('float') ? 'float' : 'sidebar',
  shots = process.argv.slice(2).find(a => a !== 'float'),
  port = +(process.env.WP_SIM_PORT || 8813);
// runs in the page: what is shown for each camera, every frame, until stop
const watch = () => {
  const out = (window.__glide = []);
  window.__gliding = true;
  const step = () => {
    if (!window.__gliding) return;
    const flys = [].slice.call(document.querySelectorAll('.wp-fly'));
    const box = e => {
      const r = e.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height].map(Math.round);
    };
    out.push({
      t: Math.round(performance.now()),
      cams: [].slice.call(document.querySelectorAll('.wp-tile')).map(t => {
        const self = t.classList.contains('wp-tile--self'),
          fly = flys.find(f => f.classList.contains('wp-fly--self') === self),
          v = t.querySelector('video'),
          win = t.closest('.wp-vbox') || t;
        let lit = null;
        if (fly) {
          const d = fly.getContext('2d').getImageData(0, 0, fly.width, fly.height).data;
          lit = 0;
          for (let i = 0; i < d.length; i += 4 * 997) lit += d[i] + d[i + 1] + d[i + 2];
        }
        return {
          who: self ? 'self' : 'bob',
          at: t.parentNode.getAttribute('data-wp') || t.parentNode.className,
          fly: !!fly,
          lit,
          shape: fly ? (fly.width < fly.height ? 'tall' : 'wide') : null,
          seen: +getComputedStyle(win).opacity > 0.9 && +getComputedStyle(t).opacity > 0.9,
          pic: v.readyState >= 2,
          paused: v.paused,
          tile: box(t),
          box: box(fly || t)
        };
      })
    });
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
};
(async () => {
  const srv = await L.startServer(port);
  const brA = await L.Browser.launch({ headless: true, size: '1400,900' }),
    brB = await L.Browser.launch({ headless: true });
  let bad = 1;
  try {
    const ta = await L.login('wp-alice'),
      tb = await L.login('wp-bob');
    const movie = await L.itemId(ta, 'WP Test A', 'Movie');
    const A = await brA.newTab('about:blank');
    await L.openRoom(A, ta, srv.url + '/room?item=' + movie);
    const room = await L.until(() => A.eval(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 8000);
    const B = await brB.newTab('about:blank');
    await L.openRoom(B, tb, srv.url + '/room/' + room);
    await A.eval(m => {
      localStorage.setItem('wp_dock_hide', '0');
      localStorage.setItem('wp_video_mode', m);
    }, mode);
    await L.until(async () => (await L.state(A)).rs >= 3 && (await L.state(B)).rs >= 3, 30000);
    for (const t of [A, B]) await L.until(() => t.eval(() => !!(window.__wpCall && window.__wpCall.join)), 15000);
    await Promise.all([A, B].map(t => t.eval(() => window.__wpCall.join({ cam: true }).then(() => true))));
    const live = () =>
      A.eval(() => {
        const v = [].slice.call(document.querySelectorAll('.wp-tile video'));
        return v.length === 2 && v.every(x => x.readyState >= 2 && !x.paused);
      });
    L.ck('both cameras are up', !!(await L.until(live, 25000)));
    await L.click(A, '#wp-pp');
    await L.until(async () => !(await L.state(A)).paused, 30000);
    await L.sleep(2500);

    const frames = [];
    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      brA.on(m => {
        if (m.method !== 'Page.screencastFrame') return;
        frames.push(m.params.data);
        A.send('Page.screencastFrameAck', { sessionId: m.params.sessionId });
      });
    }
    const go = async (name, act, want, ms) => {
      frames.length = 0;
      if (shots) await A.send('Page.startScreencast', { format: 'jpeg', quality: 70, everyNthFrame: 1 });
      await A.eval(watch);
      await act();
      await L.sleep(ms || 2500);
      const rec = await A.eval(() => {
        window.__gliding = false;
        return window.__glide;
      });
      if (shots) {
        await A.send('Page.stopScreencast');
        frames.forEach((f, i) =>
          fs.writeFileSync(
            path.join(shots, name.replace(/\W+/g, '-') + '-' + String(i).padStart(3, '0') + '.jpg'),
            Buffer.from(f, 'base64')
          )
        );
      }
      const last = rec[rec.length - 1];
      const r = {};
      for (const who of ['bob', 'self']) {
        const s = rec.map(x =>
          Object.assign(
            { t: x.t },
            x.cams.find(c => c.who === who)
          )
        );
        const flew = s.filter(c => c.fly);
        let jump = 0;
        for (let i = 1; i < s.length; i++)
          jump = Math.max(jump, Math.hypot(s[i].box[0] - s[i - 1].box[0], s[i].box[1] - s[i - 1].box[1]));
        r[who] = {
          way: Math.round(Math.hypot(s[s.length - 1].box[0] - s[0].box[0], s[s.length - 1].box[1] - s[0].box[1])),
          jump: Math.round(jump),
          flew: flew.length,
          ms: flew.length ? flew[flew.length - 1].t - flew[0].t : 0,
          blank: s.filter(c => (c.fly ? !(c.lit > 0) : !(c.seen && c.pic))).length,
          pics: new Set(flew.map(c => c.lit)).size,
          shape: Array.from(new Set(flew.map(c => c.shape))).join(),
          end: s[s.length - 1].at
        };
      }
      L.note(name, r);
      L.ck(name + ': there', last.cams.length === 2 && last.cams.every(c => want.test(c.at)), last.cams);
      L.ck(
        name + ': nothing left behind',
        last.cams.every(c => !c.fly && c.seen && c.pic && !c.paused),
        last.cams
      );
      return r;
    };
    const glided = (name, r) =>
      ['bob', 'self'].forEach(w => {
        L.ck(name + ': ' + w + ' is never blank', r[w].blank === 0, r[w]);
        L.ck(name + ': ' + w + ' moves in steps', r[w].flew > 5 && r[w].jump < r[w].way * 0.5, r[w]);
      });
    const pure = () => A.realClick('[data-wp="callpure"]'),
      home = () => A.eval(() => window.__wpRoomApp.goHome()),
      back = () => L.click(A, '#wp-mini');
    const base = mode === 'float' ? /wp-vbox/ : /^callgrid$/;
    const way = [
      ['side to pure', pure, /^stage$/],
      ['pure to side', pure, base],
      ['side to half', home, /^slotstage$/],
      ['half to pure', pure, /^stage$/],
      ['pure to half', pure, /^slotstage$/],
      ['half to side', back, base]
    ];
    for (const [name, act, want] of way) glided(name, await go(name, act, want));
    const r = await go(
      'on and off again',
      async () => {
        await pure();
        await L.sleep(150);
        await pure();
      },
      base
    );
    L.ck('on and off again: never blank', r.bob.blank === 0 && r.self.blank === 0, r);
    L.ck('on and off again: back from where they had got to', r.bob.flew > 12 && r.bob.jump < 545, r); // (1090 apart)
    // a camera turned on its side (the tile's Rotate) glides on its side
    await L.click(A, '[data-wp="turn"]');
    await L.sleep(500);
    for (const [name, act, want] of [
      ['turned, side to pure', pure, /^stage$/],
      ['turned, pure to side', pure, base]
    ]) {
      const s = await go(name, act, want);
      glided(name, s);
      L.ck(name + ': bob is on his side, you are not', s.bob.shape === 'tall' && s.self.shape === 'wide', s);
    }
    for (let i = 0; i < 3; i++) await L.click(A, '[data-wp="turn"]');
    await L.sleep(500);
    // the switches in the Settings sheet: the cameras move behind it, never over it
    await A.eval(() => window.__wpHost.openSettings('call'));
    await L.sleep(800);
    const other = mode === 'float' ? 'sidebar' : 'float',
      sit = m => () => A.eval(x => document.querySelector('[data-wp="setvideo"] [data-mode="' + x + '"]').click(), m),
      swap = () => L.click(A, '[data-wp="setpure"]');
    for (const [name, act, want] of [
      ['Settings pure on', swap, /^stage$/],
      ['Settings pure off', swap, base],
      ['Settings ' + other, sit(other), other === 'float' ? /wp-vbox/ : /^callgrid$/],
      ['Settings ' + mode, sit(mode), base]
    ])
      glided(name, await go(name, act, want));
    const z = await A.eval(() => {
      const f = document.createElement('canvas');
      f.className = 'wp-fly';
      document.body.appendChild(f);
      const fly = +getComputedStyle(f).zIndex;
      f.remove();
      let e = document.querySelector('[data-wp="setpure"]'),
        sheet = 0;
      for (; e && e !== document.body; e = e.parentElement) sheet = +getComputedStyle(e).zIndex || sheet;
      return { fly, sheet };
    });
    L.ck('the Settings sheet is above a camera on its way', z.sheet > z.fly, z);
    await L.click(A, '#wp-settings-close');
    await L.sleep(800);
    await A.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const q = await go('reduced motion', pure, /^stage$/);
    L.ck('reduced motion: nothing glides', q.bob.flew === 0 && q.self.flew === 0, q);
    const heals = srv.grep(/tile-heal/);
    L.ck('the camera watchdog had nothing to put right', heals.length === 0, heals);
    bad = 0;
  } catch (e) {
    L.ck('ran without an error', false, String((e && e.stack) || e));
  } finally {
    await brA.close();
    await brB.close();
    srv.stop();
  }
  process.exit(L.summary('camera_glide ' + mode) || bad ? 1 : 0);
})();
