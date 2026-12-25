// End-to-end: the homepage's side panel and Settings (name and color for the chat) and the way to /admin, against the
// REAL watchparty server and a REAL Jellyfin: the homepage's harness
// (tests/harness/render-test-room-home.html) stubs every server answer, and who is an administrator is
// Jellyfin's word. Two headless Chromes, signed in with Quick Connect as on the real page: wp-alice
// (a Jellyfin administrator) and wp-bob.
//   1. both homepages' side panels show the viewer's own name; only the administrator's has Server
//      settings, and that page opens with her own Jellyfin name and password; the guide (help.html) is
//      at the top of the page
//   2. a name typed in Settings is saved by the server and drawn from its answer; a color too; a dark
//      one comes back lifted; a reload shows the same (nothing is only this page's), still on Settings
//   3. a room open in another tab hears it: her next chat line there is under the new name; the
//      account picture uploaded on the homepage (a real PNG, placed and shrunk by the page) is on her chat
//      lines and her face in that room, on his screen, at once, and on his homepage's listing; Remove takes
//      it away again; the dock's ⚙ opens the room's Settings at the chat's part, which link to /admin for her, not for him
//   4. /admin, entered as Jellyfin's dashboard is: her Server settings link opens it (in the same tab) with the sign-in
//      this browser has (no prompt, nothing typed), a session that ran out is renewed unseen; his
//      browser gets the sign-in page, where an administrator's name and password open it; the shared
//      password opens nothing; signing out on the homepage ends her session there too; a browser
//      signed in nowhere uses Quick Connect from /admin's sign-in page and lands on the page it asked for
// Not in run-tests.sh: .github/workflows/e2e.yml runs it. It needs the throwaway Jellyfin's two accounts and no media:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh   (WP_SPTEST_URL for one somewhere else)
//   node tests/e2e_room/home_profile.ts [screenshot-dir]
import type { BrowserContext, Page } from 'playwright';
import { profileOf, readRooms } from '../../web/src/home/api.ts';
import * as L from './lib.ts';

const SHOTS = process.argv[2]; // a folder: home.png (her side panel open) and room-settings.png go there
const shot = L.camera(SHOTS);
// the server's own word, asked as the page asks it
const wp = async (pathq: string, token: string): Promise<unknown> => {
  const r = await fetch(srv.url + pathq, { headers: { 'X-Jellyfin-Token': token } });
  if (!r.ok) throw new Error(pathq + ' ' + r.status);
  return r.json();
};
const profile = async (token: string) => profileOf(await wp('/profile', token));
const basic = (name: string, word: string) =>
  fetch(srv.url + '/admin', {
    headers: { Authorization: 'Basic ' + Buffer.from(name + ':' + word).toString('base64') }
  }).then(r => r.status);

// the homepage's "you": what the side panel (her name at its top, Server settings) and Settings show
const you = (p: Page) =>
  p.evaluate(() => {
    const name = document.getElementById('wp-mename'),
      pop = document.getElementById('wp-you'),
      admin = document.querySelector<HTMLAnchorElement>('#wp-nav-admin'),
      nick = pop?.querySelector<HTMLInputElement>('[data-wp="setnick"]'),
      note = pop?.querySelector<HTMLElement>('[data-wp="setmenote"]');
    if (!name || !pop || !nick || !admin) return null;
    return {
      panel: document.getElementById('wp-nav')?.classList.contains('wp-nav-in'),
      seen: name.getBoundingClientRect().width > 0 && getComputedStyle(name).visibility === 'visible',
      name: name.textContent,
      color: getComputedStyle(name).color,
      open: document.getElementById('wp-settings')?.hidden === false,
      field: nick.value,
      sees: pop.querySelector('[data-wp="setme"]')?.textContent,
      swatch: pop.querySelector('.wp-swatch[aria-pressed="true"]')?.getAttribute('data-hex'),
      admin: !admin.hidden,
      adminHref: admin.href,
      note: note?.hidden ? '' : note?.textContent
    };
  });
const rgb = (hex: string) => 'rgb(' + [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ') + ')';

const srv = await L.serve({ adminPassword: 'wp-shared-pw' });
const browser = await L.launch();
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  const ctxA = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
    ctxB = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  const A = await ctxA.newPage(),
    B = await ctxB.newPage();
  let roomsAnswers = 0; // on his page
  B.on('response', r => {
    if (/\/rooms\.json/.test(r.url()) && r.ok()) roomsAnswers++;
  });

  // 1. the homepage, signed in: your name, and for the administrator the way to /admin
  await L.signIn(A, ta, srv.url + '/');
  await L.signIn(B, tb, srv.url + '/');
  await A.click('#wp-navbtn'); // the side panel
  await B.click('#wp-navbtn');
  const a0 = await L.until(async () => {
    const s = await you(A);
    return s && s.panel && s.seen && s.name === 'wp-alice' ? s : null;
  }, 10000);
  L.ck("1 the administrator's side panel shows her account name", !!a0, a0 || (await you(A)));
  const b0 = await L.until(async () => {
    const s = await you(B);
    return s && s.panel && s.seen && s.name === 'wp-bob' ? s : null;
  }, 10000);
  L.ck("1 the viewer's shows his", !!b0, b0 || (await you(B)));
  const a1 = await L.until(async () => {
    const s = await you(A);
    return s && s.panel && s.admin ? s : null;
  }, 10000);
  L.ck(
    '1 her side panel has Server settings, to this server /admin',
    !!a1 && a1.adminHref === srv.url + '/admin',
    a1 || (await you(A))
  );
  // the guide (web/help.html): the ? at the top of the page, and the page it leads to is served
  const help = await A.evaluate(() => {
    const a = document.querySelector<HTMLAnchorElement>('.wp-home-top a[data-wp-help]');
    return a ? { href: a.href, shown: a.getBoundingClientRect().width > 0 } : null;
  });
  const helpPage = help ? await fetch(help.href).then(r => r.status + ' ' + r.headers.get('content-type')) : '';
  L.ck(
    '1 the guide is one click from the homepage (? at the top), and served',
    !!help && help.href === srv.url + '/help.html' && help.shown && /^200 text\/html/.test(helpPage),
    { help, helpPage }
  );
  await shot(A, 'home.png');
  await L.until(() => roomsAnswers > 0, 10000);
  const b1 = await you(B);
  L.ck('1 his has no such link (the rooms answered ' + roomsAnswers + '×)', !!b1 && b1.panel && !b1.admin, b1);
  await A.click('#wp-nav-settings'); // Settings: the name and color
  await B.click('#wp-nav-settings');
  const onSettings = [await you(A), await you(B)].map(s => !!s && s.open && !s.panel);
  L.ck('1 Settings, from the panel: the name and color, the panel closed', onSettings[0] && onSettings[1], onSettings);
  const adminSays = async (token: string) => readRooms(await wp('/rooms.json', token))?.admin;
  const flags = [await adminSays(ta), await adminSays(tb)];
  L.ck("1 /rooms.json: Jellyfin's word on each", flags[0] === true && flags[1] === false, flags);
  const opens = [await basic('wp-alice', L.PW), await basic('wp-bob', L.PW)];
  L.ck('1 /admin opens with her Jellyfin sign-in, not with his', opens[0] === 200 && opens[1] === 401, opens);

  // 2. a name and a color, saved by the server and drawn from its answer
  await A.fill('#wp-you [data-wp="setnick"]', '  Ally\u0007  ');
  await A.press('#wp-you [data-wp="setnick"]', 'Enter');
  const a2 = await L.until(async () => {
    const s = await you(A);
    return s && s.name === 'Ally' && s.sees === 'Ally' ? s : null;
  }, 8000);
  L.ck('2 a name: cleaned, and shown as everyone will see it', !!a2 && a2.field === 'Ally', a2 || (await you(A)));
  const p2 = await profile(ta);
  L.ck('2 the server has it, under her account', p2.user === 'wp-alice' && p2.nick === 'Ally', p2);
  await A.click('#wp-you .wp-swatch[data-hex="#1abc9c"]');
  const a3 = await L.until(async () => {
    const s = await you(A);
    return s && s.color === rgb('#1abc9c') && s.swatch === '#1abc9c' ? s : null;
  }, 8000);
  L.ck('2 a color: her name is drawn in it, its swatch is the one on', !!a3, a3 || (await you(A)));
  // any color (the browser's own picker): a dark one comes back lifted, and the page draws the answer
  await A.$eval('#wp-you [data-wp="setcolorown"]', own => {
    // (as the browser's picker does it: not by the field's own setter, which React hears, and input before change)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(own, '#000033');
    for (const type of ['input', 'change']) own.dispatchEvent(new Event(type, { bubbles: true }));
  });
  const lifted = await L.until(async () => {
    const p = await profile(ta);
    return p.color && p.color !== '#1abc9c' ? p : null;
  }, 8000);
  L.ck('2 a dark color: the server keeps a lighter one', !!lifted && lifted.color !== '#000033', lifted);
  const a4 = await L.until(async () => {
    const s = await you(A);
    return lifted?.color && s && s.color === rgb(lifted.color) ? s : null;
  }, 8000);
  L.ck('2 ...and the page shows that one, not the one picked', !!a4, a4 || (await you(A)));
  await A.click('#wp-you [data-wp="setcolor0"]');
  const a5 = await L.until(async () => {
    const s = await you(A);
    return (await profile(ta)).color === '' && s && s.color === a0?.color ? s : null;
  }, 8000);
  L.ck('2 Default color: none kept, the hue of her account name again', !!a5, a5 || (await you(A)));
  await A.click('#wp-you .wp-swatch[data-hex="#ff9f40"]');
  await L.until(async () => (await profile(ta)).color === '#ff9f40', 8000);
  await A.reload();
  const a6 = await L.until(async () => {
    const s = await you(A);
    return s && s.name === 'Ally' && s.color === rgb('#ff9f40') ? s : null;
  }, 10000);
  L.ck('2 after a reload: the same name and color (the server holds them)', !!a6, a6 || (await you(A)));
  L.ck('2 ...and still on Settings', !!a6 && a6.open, a6);
  const b2 = await you(B);
  L.ck("2 the viewer's own are untouched", !!b2 && b2.name === 'wp-bob', b2);

  // 3. a room open in another tab hears it
  const made = await L.makeRoom(srv, ta, { name: 'profile check' });
  const A2 = await ctxA.newPage(),
    B2 = await ctxB.newPage();
  await A2.goto(srv.url + '/room/' + made);
  await B2.goto(srv.url + '/room/' + made);
  const inRoom = (p: Page) =>
    L.until(() => p.evaluate(() => !!document.querySelector('.wp-panel [data-wp="input"]')), 15000);
  L.ck('3 both are in a room, its chat up', (await inRoom(A2)) && (await inRoom(B2)), made);
  const say = (p: Page, words: string) =>
    p.$eval(
      '.wp-panel [data-wp="input"]',
      (box: HTMLTextAreaElement, t) => {
        box.value = t;
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      },
      words
    );
  const chat = (p: Page) =>
    p.evaluate(() => document.querySelector<HTMLElement>('.wp-panel [data-wp="msgs"]')?.textContent ?? '');
  await say(A2, 'first line');
  const first = await L.until(async () => (/first line/.test(await chat(B2)) ? await chat(B2) : null), 8000);
  L.ck('3 her line in the room is under the name from the homepage', !!first && /Ally/.test(first), first);
  await A.bringToFront(); // (still on Settings)
  await A.fill('#wp-you [data-wp="setnick"]', 'Alice the Second');
  await A.press('#wp-you [data-wp="setnick"]', 'Enter');
  await L.until(async () => (await profile(ta)).nick === 'Alice the Second', 8000);
  await say(A2, 'second line');
  const second = await L.until(async () => (/second line/.test(await chat(B2)) ? await chat(B2) : null), 8000);
  L.ck(
    '3 renamed on the homepage: her next line in the open room is under the new name',
    !!second && /Alice the Second[\s\S]*second line/.test(second),
    second
  );
  // her account picture: a PNG as a phone would give it (wide, bigger than what is kept), from the homepage
  const png = await A.evaluate(() => {
    const c = document.createElement('canvas'),
      g = c.getContext('2d');
    if (!g) throw new Error('no canvas');
    c.width = 3000;
    c.height = 2000;
    g.fillStyle = '#2f7f86';
    g.fillRect(0, 0, 3000, 2000);
    g.fillStyle = '#f2c9a1';
    g.beginPath();
    g.arc(1500, 800, 420, 0, 7);
    g.fill();
    g.fillStyle = '#d9573f';
    g.beginPath();
    g.ellipse(1500, 1900, 800, 620, 0, 0, 7);
    g.fill();
    return c.toDataURL('image/png').replace(/^.*,/, '');
  });
  await A.bringToFront();
  await A.setInputFiles('#wp-you [data-wp="setpicfile"]', {
    name: 'me.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64')
  });
  await A.waitForSelector('#wp-you [data-wp="setpicbox"]:not([hidden])', { timeout: 10000 });
  // dragged with the mouse, as a person would: the picture follows, so its middle is no longer the middle
  const px = () =>
    A.$eval('[data-wp="setpiccanvas"]', (c: HTMLCanvasElement) => [
      ...(c.getContext('2d')?.getImageData(128, 100, 1, 1).data ?? [])
    ]);
  const mid = await px();
  const circle = await A.locator('[data-wp="setpiccanvas"]').boundingBox();
  if (!circle) throw new Error('nowhere to place the picture');
  const drag = async (dx: number) => {
    await A.mouse.move(circle.x + 80, circle.y + 80);
    await A.mouse.down();
    await A.mouse.move(circle.x + 80 + dx, circle.y + 80, { steps: 4 });
    await A.mouse.up();
  };
  await drag(60);
  const moved = await px();
  await drag(-35); // (it stopped at its edge on the way there: 40 of the 60 px)
  L.ck('3 a picture picked: placed by dragging it', String(mid) !== String(moved), { mid, moved });
  await shot(A, 'picture-place.png');
  await A.click('#wp-you [data-wp="setpicsave"]');
  const withPic = await L.until(async () => {
    const p = await profile(ta);
    return p.pic ? p : null;
  }, 8000);
  const file = withPic ? await fetch(srv.url + '/pictures/' + withPic.pic + '.jpg') : null,
    bytes = file ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0);
  L.ck(
    '3 ...kept by the server as a small JPEG, the old name and color with it',
    !!file && file.ok && bytes[0] === 0xff && bytes.length < 60000 && withPic?.nick === 'Alice the Second',
    { withPic, bytes: bytes.length }
  );
  // (naturalWidth: the picture really loaded; one that can't is taken out)
  const loaded = (p: Page, sel: string) =>
    p.evaluate(
      s =>
        [...document.querySelectorAll<HTMLImageElement>(s)]
          .filter(i => i.naturalWidth === 256)
          .map(i => i.src.split('/').pop()?.replace('.jpg', '')),
      sel
    );
  const picSeen = withPic
    ? await L.until(async () => {
        const rows = await loaded(B2, '.wp-panel .wp-user-pic'),
          here = await loaded(B2, '.wp-info-face .wp-face-pic'),
          own = await loaded(A, '#wp-meface img, #wp-you [data-wp="setpic"] img');
        return rows.length &&
          here.length === 1 &&
          own.length === 2 &&
          rows.concat(here, own).every(x => x === withPic.pic)
          ? { rows, here, own }
          : null;
      }, 8000)
    : null;
  L.ck('3 ...on her chat lines and her face in the room, on his screen, with no reload', !!picSeen, picSeen);
  await B.reload(); // (his homepage: the listing; its own poll is 15 s)
  await B.evaluate(() => (location.hash = ''));
  const listed = await L.until(async () => (await loaded(B, '.wp-card-face .wp-face-pic')).length, 10000);
  L.ck("3 ...and on his homepage's listing of the room", !!listed, listed);
  if (SHOTS) {
    await shot(B, 'picture-home.png');
    await B2.bringToFront();
    await B2.click('.wp-dock .wp-btn'); // (the chat, with her lines in it)
    await shot(B2, 'picture-room.png');
    await shot(A, 'picture-settings.png');
  }
  await A.bringToFront();
  await A.click('#wp-you [data-wp="setpic0"]');
  const gone = await L.until(
    async () =>
      !(await profile(ta)).pic && (await B2.evaluate(() => !document.querySelector('.wp-user-pic, .wp-face-pic'))),
    8000
  );
  const left = withPic ? (await fetch(srv.url + '/pictures/' + withPic.pic + '.jpg', { cache: 'no-store' })).status : 0;
  L.ck('3 Remove: gone from the room and from the server', gone && left === 404, { gone, left });
  // the room's Settings, from the dock's ⚙ (at its Chat, the overlay's parts in the sheet): the way to
  // /admin for her, none for him; the guide is the room's ? at the top
  const serverSec = async (p: Page, picture?: string) => {
    await p.bringToFront();
    await p.click('[data-wp="settings"]');
    await L.until(
      () =>
        p.evaluate(
          () => document.getElementById('wp-settings')?.hidden === false && !!document.getElementById('wp-set-chat')
        ),
      5000
    );
    await L.sleep(1500); // (the room asks /rooms.json once)
    const got = await p.evaluate(() => {
      const sec = document.getElementById('wp-set-server'),
        chat = document.getElementById('wp-set-chat'),
        help = document.querySelector<HTMLAnchorElement>('#wp-top [data-wp-help]');
      if (!sec || !chat) throw new Error('Settings without a part');
      return {
        atChat:
          chat.getBoundingClientRect().height > 0 &&
          [...document.querySelectorAll('.wp-set-part')].filter(x => x.getBoundingClientRect().height > 0).length === 1,
        shown: !sec.hidden,
        href: document.querySelector<HTMLAnchorElement>('#wp-set-admin')?.href,
        you:
          !chat.querySelector('[data-wp="setnick"]') && document.querySelectorAll('[data-wp="setnick"]').length === 1,
        help: help && help.getBoundingClientRect().width > 0 ? help.href : ''
      };
    });
    if (picture) await shot(p, picture);
    await p.keyboard.press('Escape');
    return got;
  };
  const sa = await serverSec(A2, 'room-settings.png'),
    sb = await serverSec(B2);
  L.ck("3 the dock's ⚙ opens the room's Settings at the chat's part", sa.atChat && sb.atChat, [sa, sb]);
  L.ck("3 ...with one name field in it (Settings > You), none of the chat's own", sa.you && sb.you, [sa.you, sb.you]);
  L.ck("3 the room's Settings link to /admin for her", sa.shown && sa.href === srv.url + '/admin', sa);
  L.ck('3 ...and not for him', !sb.shown, sb);
  L.ck(
    '3 both have the guide at the top of the room',
    sa.help === srv.url + '/help.html' && sb.help === srv.url + '/help.html',
    [sa.help, sb.help]
  );

  // 4. /admin with the sign-in the browser already has
  type Who = 'A' | 'B';
  const seen: { who: Who; what: string; status: number; prompt: string }[] = []; // every answer about /admin
  const note = (who: Who, c: BrowserContext) =>
    c.on('response', r => {
      const u = new URL(r.url());
      if (u.origin === srv.url && /^\/admin/.test(u.pathname))
        seen.push({
          who,
          what: r.request().method() + ' ' + u.pathname,
          status: r.status(),
          prompt: r.headers()['www-authenticate'] || ''
        });
    });
  note('A', ctxA);
  note('B', ctxB);
  const answers = (who: Who, what: string) => seen.filter(x => x.who === who && x.what === what).map(x => x.status);
  await A.bringToFront();
  await A.goto(srv.url + '/');
  await A.click('#wp-navbtn');
  await A.waitForSelector('#wp-nav-admin:not([hidden])', { timeout: 10000 });
  const tabs = ctxA.pages().length;
  await Promise.all([A.waitForURL(srv.url + '/admin', { timeout: 15000 }), A.click('#wp-nav-admin')]);
  L.ck('4 Server settings opens in this tab, not a new one', ctxA.pages().length === tabs, ctxA.pages().length - tabs);
  const adminA = A; // (the homepage's tab is /admin now)
  const inA = await adminA.waitForSelector('#adminForm', { state: 'attached', timeout: 15000 }).then(
    () => true,
    () => false
  );
  L.ck(
    '4 her Server settings link opens /admin: one click, nothing typed',
    inA && adminA.url() === srv.url + '/admin',
    {
      url: adminA.url(),
      seen: seen.filter(x => x.who === 'A')
    }
  );
  L.ck(
    '4 ...by the sign-in page handing over her Jellyfin sign-in (401, a session, 200)',
    JSON.stringify(answers('A', 'GET /admin')) === '[401,200]' &&
      JSON.stringify(answers('A', 'POST /admin/session')) === '[200]',
    seen.filter(x => x.who === 'A')
  );
  const jarA = (await ctxA.cookies(srv.url + '/admin')).find(c => c.name === 'wp_admin');
  L.ck(
    '4 the session is a cookie no script reads and no other site sends, gone with the browser',
    !!jarA && jarA.httpOnly && jarA.sameSite === 'Strict' && jarA.path === '/admin' && jarA.expires === -1,
    jarA && { httpOnly: jarA.httpOnly, sameSite: jarA.sameSite, path: jarA.path, expires: jarA.expires }
  );
  await adminA.reload();
  const stillA = await adminA.waitForSelector('#adminForm', { state: 'attached', timeout: 10000 }).then(
    () => true,
    () => false
  );
  L.ck(
    '4 a reload stays in on the session (nothing asked again)',
    stillA && answers('A', 'POST /admin/session').length === 1 && answers('A', 'GET /admin').slice(-1)[0] === 200,
    seen.filter(x => x.who === 'A')
  );
  await shot(adminA, 'admin.png');
  // the session gone (it ran out, the server restarted): the page's next request opens another, unseen
  await ctxA.clearCookies({ name: 'wp_admin' });
  const renewed = await adminA.evaluate(async () => {
    const r = await window.__wpAdminFetch?.(location.pathname + '/calls.json', { cache: 'no-store' });
    return r?.status;
  });
  L.ck(
    '4 a session that ran out is renewed by the page with her sign-in, and the request answered',
    renewed === 200 && JSON.stringify(answers('A', 'GET /admin/calls.json').slice(-2)) === '[401,200]',
    { renewed, seen: seen.filter(x => x.who === 'A').slice(-4) }
  );

  // his browser: signed in to the site, and no administrator
  await B.bringToFront();
  await B.goto(srv.url + '/admin');
  const askB = await L.until(
    () =>
      B.evaluate(() => {
        const f = document.getElementById('signin');
        return f && !f.hidden ? document.getElementById('note')?.textContent : null;
      }),
    10000
  );
  L.ck(
    "4 his browser gets the sign-in page, told his account isn't an administrator",
    /isn't an administrator/.test(askB || ''),
    askB
  );
  L.ck(
    '4 ...his Jellyfin sign-in was refused, and nothing of the settings was sent',
    JSON.stringify(answers('B', 'POST /admin/session')) === '[403]' &&
      (await B.evaluate(
        () => !document.getElementById('adminForm') && !/jellyfinPublicUrl/.test(document.documentElement.innerHTML)
      )),
    seen.filter(x => x.who === 'B')
  );
  await shot(B, 'admin-signin.png');
  await B.fill('#name', 'wp-bob');
  await B.fill('#password', L.PW);
  await B.click('#go');
  const noB = await L.until(
    () =>
      B.evaluate(() =>
        document.getElementById('note')?.className === 'note bad' ? document.getElementById('note')?.textContent : null
      ),
    10000
  );
  L.ck(
    '4 his own name and password open nothing',
    /isn't a Jellyfin administrator's name and password/.test(noB || ''),
    noB
  );
  await B.fill('#name', 'wp-alice');
  await B.fill('#password', L.PW);
  await B.click('#go');
  const inB = await B.waitForSelector('#adminForm', { state: 'attached', timeout: 15000 }).then(
    () => true,
    () => false
  );
  L.ck("4 an administrator's name and password typed there open it", inB, seen.filter(x => x.who === 'B').slice(-4));
  // a link on another site (the chat on Jellyfin's pages) arrives without the cookie: the sign-in
  // page finds the session this browser holds, and goes in on the page the link named
  await ctxB.route('http://localhost:8797/elsewhere', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<a id="l" href="' + srv.url + '/admin#rooms">Server settings</a>'
    })
  );
  const X = await ctxB.newPage(),
    mark = seen.length;
  await X.goto('http://localhost:8797/elsewhere');
  await X.click('#l');
  const viaLink = await L.until(
    () =>
      X.evaluate(() => {
        const p = document.getElementById('page-rooms');
        return !!document.getElementById('adminForm') && !!p && !p.hidden ? location.pathname + location.hash : null;
      }),
    15000
  );
  const linkSeen = seen.slice(mark).filter(x => x.who === 'B' && !/calls\.json|\.(css|js)$/.test(x.what));
  L.ck(
    "4 a link from another site: in on the session the browser holds (its cookie didn't come with the link)",
    viaLink === '/admin#rooms' &&
      JSON.stringify(linkSeen.map(x => x.what + ' ' + x.status)) ===
        JSON.stringify(['GET /admin 401', 'GET /admin/session 200', 'GET /admin 200']),
    { viaLink, linkSeen }
  );
  await X.close();
  L.ck(
    "4 no answer ever raised the browser's own password prompt",
    seen.length > 8 && seen.every(x => !x.prompt),
    seen.filter(x => x.prompt)
  );
  const shared = await basic('admin', 'wp-shared-pw');
  L.ck('4 the shared password opens nothing while Jellyfin is asked', shared === 401, shared);

  // signing out on the homepage ends her session at /admin too
  const live = () =>
    adminA.evaluate(() => fetch(location.pathname + '/session', { cache: 'no-store' }).then(r => r.status));
  const before = await live();
  const homeA = await ctxA.newPage(); // (the homepage again, beside /admin)
  await homeA.goto(srv.url + '/');
  await homeA.click('#wp-navbtn');
  await homeA.click('#wp-home-signout');
  const after = await L.until(async () => ((await live()) === 401 ? 401 : null), 10000, 300);
  L.ck('4 signing out on the homepage ends the session at /admin', before === 200 && after === 401, { before, after });
  await adminA.reload();
  const outA = await L.until(
    () =>
      adminA.evaluate(() => {
        const f = document.getElementById('signin');
        return !!f && !f.hidden && !document.getElementById('adminForm');
      }),
    10000
  );
  L.ck('4 ...and /admin asks her to sign in again', !!outA);

  // a browser signed in nowhere, at /admin#calls: Use Quick Connect (the home page's sign-in), and back
  const ctxC = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
    C = await ctxC.newPage();
  await C.goto(srv.url + '/admin#calls');
  const offered = await L.until(
    () =>
      C.evaluate(() => {
        const f = document.getElementById('signin'),
          q = document.getElementById('qc');
        return f && !f.hidden
          ? { qc: !!q && !q.hidden && q.textContent, note: document.getElementById('note')?.textContent }
          : null;
      }),
    10000
  );
  L.ck(
    '4 signed in nowhere: the sign-in page, with Use Quick Connect under the form',
    !!offered && offered.qc === 'Use Quick Connect' && offered.note === '',
    offered
  );
  await shot(C, 'admin-signin-fresh.png');
  await C.click('#qc');
  const codeC = await L.until(
    () =>
      C.evaluate(() => {
        const c = document.getElementById('wp-code');
        return c && /^\d{6}$/.test(c.textContent) ? c.textContent : null;
      }),
    20000
  );
  L.ck("4 it is the home page's Quick Connect sign-in", !!codeC && new URL(C.url()).pathname === '/', C.url());
  await L.jf('/QuickConnect/Authorize?code=' + codeC, ta, { method: 'POST' });
  const backC = await L.until(
    () =>
      C.evaluate(() => {
        const p = document.getElementById('page-calls');
        return !!document.getElementById('adminForm') && !!p && !p.hidden ? location.pathname + location.hash : null;
      }),
    20000
  );
  L.ck(
    '4 the code approved: the tab is back at /admin, in, on the page it asked for',
    backC === '/admin#calls',
    backC || C.url()
  );
  L.ck(
    '4 ...and signed in on the site too (the one sign-in)',
    await C.evaluate(() => {
      const auth: unknown = JSON.parse(localStorage.getItem('wp_room_auth') ?? 'null');
      return typeof auth === 'object' && auth !== null && 'token' in auth && !!auth.token;
    })
  );
  await ctxC.close();
} catch (e) {
  L.crashed(e);
} finally {
  await browser.close();
  srv.stop();
}
L.finish('home_profile', srv);
