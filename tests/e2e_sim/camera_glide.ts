import fs from 'node:fs';
import path from 'node:path';
import { number, shape, text } from '../../web/src/shared/shape.ts';
import * as L from './lib.ts';
import { Browser } from './cdp.ts';

type Who = 'bob' | 'self';
interface Shown {
  who: Who;
  at: string;
  fly: boolean;
  lit: number | null;
  shape: 'tall' | 'wide' | null;
  seen: boolean;
  pic: boolean;
  paused: boolean;
  tile: Box;
  box: Box;
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
declare global {
  interface Window {
    __glide: { t: number; cams: Shown[] }[];
    __gliding: boolean;
  }
}
const readFrame = shape({ data: text, sessionId: number }, {});
const mode = process.argv.includes('float') ? 'float' : 'sidebar',
  shots = process.argv.slice(2).find(a => a !== 'float'),
  port = L.freePort();
const watch = () => {
  const out: Window['__glide'] = (window.__glide = []);
  window.__gliding = true;
  const step = () => {
    if (!window.__gliding) return;
    const flys = [...document.querySelectorAll('.wp-fly')].filter(f => f instanceof HTMLCanvasElement);
    const box = (e: Element) => {
      const r = e.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    };
    out.push({
      t: Math.round(performance.now()),
      cams: [...document.querySelectorAll('.wp-tile')].map(t => {
        const self = t.classList.contains('wp-tile--self'),
          fly = flys.find(f => f.classList.contains('wp-fly--self') === self),
          v = t.querySelector('video'),
          on = t.parentElement,
          win = t.closest('.wp-vbox') || t;
        if (!v || !on) throw new Error('a camera with no picture, or no place');
        let lit: number | null = null;
        if (fly) {
          const d = fly.getContext('2d')?.getImageData(0, 0, fly.width, fly.height).data;
          if (!d) throw new Error('a stand-in with nothing drawn on it');
          lit = 0;
          for (let i = 0; i < d.length; i += 4 * 997) for (const c of d.subarray(i, i + 3)) lit += c;
        }
        return {
          who: self ? 'self' : 'bob',
          at: on.getAttribute('data-wp') || on.className,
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
const srv = await L.startServer(port);
const brA = await Browser.launch({ headless: true, size: '1400,900' }),
  brB = await Browser.launch({ headless: true });
let bad = 1;
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  const movie = await L.itemId(ta, 'WP Test A', 'Movie');
  const A = await brA.newTab('about:blank');
  await L.openRoom(A, ta, srv.url + '/room?item=' + movie);
  const room = await L.roomId(A);
  const B = await brB.newTab('about:blank');
  await L.openRoom(B, tb, srv.url + '/room/' + room);
  await A.eval(m => {
    localStorage.setItem('wp_dock_hide', '0');
    localStorage.setItem('wp_video_mode', m);
  }, mode);
  await L.until(async () => ((await L.state(A)).rs ?? 0) >= 3 && ((await L.state(B)).rs ?? 0) >= 3, 30000);
  for (const t of [A, B]) await L.until(() => t.eval(() => !!(window.__wpCall && window.__wpCall.join)), 15000);
  await Promise.all([A, B].map(t => t.eval(() => window.__wpCall.join({ cam: true }).then(() => true))));
  const live = () =>
    A.eval(() => {
      const v = [...document.querySelectorAll('.wp-tile video')].filter(x => x instanceof HTMLVideoElement);
      return v.length === 2 && v.every(x => x.readyState >= 2 && !x.paused);
    });
  L.ck('both cameras are up', !!(await L.until(live, 25000)));
  await A.click('#wp-pp');
  await L.until(async () => !(await L.state(A)).paused, 30000);
  await L.sleep(2500);

  const frames: string[] = [];
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    brA.on(m => {
      if (m.method !== 'Page.screencastFrame') return;
      const f = readFrame(m.params);
      if (!f) throw new Error('a picture of the screen that is none');
      frames.push(f.data);
      void A.send('Page.screencastFrameAck', { sessionId: f.sessionId });
    });
  }
  const go = async (name: string, act: () => Promise<unknown>, want: RegExp) => {
    frames.length = 0;
    if (shots) await A.send('Page.startScreencast', { format: 'jpeg', quality: 70, everyNthFrame: 1 });
    await A.eval(watch);
    await act();
    await L.sleep(2500);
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
    const how = (who: Who) => {
      const s = rec.map(x => {
        const c = x.cams.find(c => c.who === who);
        if (!c) throw new Error(name + ': a frame without ' + who);
        return { ...c, t: x.t };
      });
      const flew = s.filter(c => c.fly),
        [first] = s,
        end = s.at(-1);
      if (!first || !end) throw new Error(name + ': no frame was seen');
      const far = (a: Shown, b: Shown) => Math.hypot(b.box.x - a.box.x, b.box.y - a.box.y);
      let jump = 0,
        prev = first;
      for (const c of s) {
        jump = Math.max(jump, far(prev, c));
        prev = c;
      }
      return {
        way: Math.round(far(first, end)),
        jump: Math.round(jump),
        flew: flew.length,
        ms: (flew.at(-1)?.t ?? 0) - (flew[0]?.t ?? 0),
        blank: s.filter(c => (c.fly ? !(c.lit && c.lit > 0) : !(c.seen && c.pic))).length,
        pics: new Set(flew.map(c => c.lit)).size,
        shape: Array.from(new Set(flew.map(c => c.shape))).join(),
        end: end.at
      };
    };
    const r = { bob: how('bob'), self: how('self') },
      last = rec.at(-1)?.cams ?? [];
    L.note(name, r);
    L.ck(name + ': there', last.length === 2 && last.every(c => want.test(c.at)), last);
    L.ck(
      name + ': nothing left behind',
      last.every(c => !c.fly && c.seen && c.pic && !c.paused),
      last
    );
    return r;
  };
  const glided = (name: string, r: Awaited<ReturnType<typeof go>>) =>
    (['bob', 'self'] as const).forEach(w => {
      L.ck(name + ': ' + w + ' is never blank', r[w].blank === 0, r[w]);
      L.ck(name + ': ' + w + ' moves in steps', r[w].flew > 5 && r[w].jump < r[w].way * 0.5, r[w]);
    });
  const pure = () => A.click('[data-wp="callpure"]'),
    home = () => A.eval(() => window.__wpRoomApp.goHome()),
    back = () => A.click('#wp-mini');
  const base = mode === 'float' ? /wp-vbox/ : /^callgrid$/;
  const way: [name: string, act: () => Promise<unknown>, want: RegExp][] = [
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
  L.ck('on and off again: back from where they had got to', r.bob.flew > 12 && r.bob.jump < 545, r);
  await A.click('[data-wp="turn"]');
  await L.sleep(500);
  const turned: typeof way = [
    ['turned, side to pure', pure, /^stage$/],
    ['turned, pure to side', pure, base]
  ];
  for (const [name, act, want] of turned) {
    const s = await go(name, act, want);
    glided(name, s);
    L.ck(name + ': bob is on his side, you are not', s.bob.shape === 'tall' && s.self.shape === 'wide', s);
  }
  for (let i = 0; i < 3; i++) await A.click('[data-wp="turn"]');
  await L.sleep(500);
  await A.eval(() => window.__wpHost.openSettings('call'));
  await L.sleep(800);
  const other = mode === 'float' ? 'sidebar' : 'float',
    sit = (m: string) => () => A.click('[data-wp="setvideo"] [data-mode="' + m + '"]'),
    swap = () => A.click('[data-wp="setpure"]');
  const sheet: typeof way = [
    ['Settings pure on', swap, /^stage$/],
    ['Settings pure off', swap, base],
    ['Settings ' + other, sit(other), other === 'float' ? /wp-vbox/ : /^callgrid$/],
    ['Settings ' + mode, sit(mode), base]
  ];
  for (const [name, act, want] of sheet) glided(name, await go(name, act, want));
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
  await A.click('#wp-settings-close');
  await L.sleep(800);
  await A.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const q = await go('reduced motion', pure, /^stage$/);
  L.ck('reduced motion: nothing glides', q.bob.flew === 0 && q.self.flew === 0, q);
  const heals = srv.grep(/tile-heal/);
  L.ck('the camera watchdog had nothing to put right', heals.length === 0, heals);
  bad = 0;
} catch (e) {
  L.ck('ran without an error', false, String((e instanceof Error && e.stack) || e));
} finally {
  await brA.close();
  await brB.close();
  srv.stop();
}
process.exit(L.summary('camera_glide ' + mode) || bad ? 1 : 0);
