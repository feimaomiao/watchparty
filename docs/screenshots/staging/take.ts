// Stages a Friday-evening watch party in the real app and takes the README's five screenshots.
// run.sh starts Jellyfin and watchparty first and converts the PNGs; run it rather than this.
// Three people, each in their own Chrome with a still photo as the camera: Sam ("You", whose screen
// is shot), June and Theo. The page is 1440x810 drawn at 1.5x, the clock reads about 21:00, and
// times are shown 24-hour (en-GB).
const { chromium } = require('../../../tests/toolchain.ts').playwright;
const path = require('path');
const fs = require('fs');

const W = process.env.WP_SHOTS_DIR;
const JF = process.env.JF;
const WP = process.env.WP;
const PW = process.env.WP_SHOTS_PW;
const SHOTS = path.join(W, 'shots');
const PEOPLE = {
  sam: { name: 'Sam', color: '#7fb3ff' },
  june: { name: 'June', color: '#f2a6c8' },
  theo: { name: 'Theo', color: '#ffc46b' }
};
const AUTH = 'MediaBrowser Client="wp-shots", Device="stage", DeviceId="wp-shots-stage", Version="1.0"';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(what, fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out: ' + what);
    await sleep(250);
  }
}
// a zone where it is about 21:00 now, so the clocks read evening whenever this runs
function eveningZone() {
  if (process.env.WP_SHOTS_TZ) return process.env.WP_SHOTS_TZ;
  const off = ((21 - new Date().getUTCHours() + 36) % 24) - 12;
  return off === 0 ? 'Etc/GMT' : 'Etc/GMT' + (off > 0 ? '-' : '+') + Math.abs(off);
}

async function jf(url, token, opt) {
  const auth = AUTH + (token ? ', Token="' + token + '"' : '');
  const r = await fetch(
    JF + url,
    Object.assign({ headers: { Authorization: auth, 'Content-Type': 'application/json' } }, opt)
  );
  if (!r.ok) throw new Error(url + ' ' + r.status);
  return r.status === 204 ? null : r.json();
}
const login = who =>
  jf('/Users/AuthenticateByName', null, { method: 'POST', body: JSON.stringify({ Username: who, Pw: PW }) }).then(
    r => r.AccessToken
  );
async function wpPost(url, token, body, type) {
  const r = await fetch(WP + url, {
    method: 'POST',
    headers: { 'X-Jellyfin-Token': token, 'Content-Type': type || 'application/json' },
    body: type ? body : JSON.stringify(body)
  });
  if (!r.ok) throw new Error(url + ' ' + r.status + ' ' + (await r.text()));
  return r.json().catch(() => null);
}

async function launch(who, zone) {
  const ctx = await chromium.launchPersistentContext(path.join(W, 'browsers', who), {
    headless: true,
    viewport: { width: 1440, height: 810 },
    deviceScaleFactor: 1.5,
    locale: 'en-GB',
    timezoneId: zone,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--use-file-for-fake-video-capture=' + path.join(W, 'people', who + '-cam.y4m'),
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
      '--hide-scrollbars'
    ]
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  return { who, ctx, page };
}
// Quick Connect, the way a person signs in: the page shows a code and Jellyfin approves it
async function signIn(x) {
  await x.page.goto(WP + '/');
  const code = await until(
    'a Quick Connect code',
    () =>
      x.page.evaluate(() =>
        /^\d{6}$/.test((document.getElementById('wp-code') || {}).textContent)
          ? document.getElementById('wp-code').textContent
          : null
      ),
    30000
  );
  x.token = await login(x.who);
  await jf('/QuickConnect/Authorize?code=' + code, x.token, { method: 'POST' });
  await x.page.waitForFunction(() => document.getElementById('wp-signin').hidden, null, { timeout: 20000 });
}
const go = async (x, url) => {
  await x.page.goto(WP + url);
  if (url.startsWith('/room/'))
    await x.page.waitForFunction(
      () => window.__wpRoomApp && (document.getElementById('wp-roomname') || {}).textContent,
      null,
      {
        timeout: 30000
      }
    );
};
const shot = (x, name) =>
  x.page.screenshot({ path: path.join(SHOTS, name + '.png') }).then(() => console.log('shot', name));
const moveMouse = async (x, at) => {
  await x.page.mouse.move(at[0], at[1]);
  await x.page.mouse.move(at[0] + 3, at[1] + 4);
};
const openChat = x =>
  x.page.evaluate(() => {
    const p = document.querySelector('.wp-panel');
    if (!p || !p.offsetParent) window.__wpOverlay.chat();
  });
const say = (x, text) =>
  x.page.evaluate(t => {
    const ta = document.querySelector('.wp-panel [data-wp="input"]');
    ta.value = t;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }, text);
const react = (x, match, emoji) =>
  x.page.evaluate(
    ([m, e]) => {
      const msgs = [...document.querySelectorAll('.wp-panel .wp-msg[data-wp-id]')].filter(el =>
        el.textContent.includes(m)
      );
      if (!msgs.length) throw new Error('no message ' + m);
      const id = msgs[msgs.length - 1].getAttribute('data-wp-id');
      window.__WATCHPARTY_TEST__.state.ws.send(JSON.stringify({ type: 'react', id: id, emoji: e }));
    },
    [match, emoji]
  );
// a click in the page (some of these buttons sit under the call's panel)
const clickIn = (x, sel) => x.page.evaluate(s => document.querySelector(s).click(), sel);
const joinCall = x => x.page.evaluate(() => window.__wpCall.join({ cam: true }));
const paused = x => x.page.evaluate(() => document.querySelector('video').paused);
const copyState = (x, id) => x.page.evaluate(i => (window.__wpLocalCopy.status(i) || {}).state, id);

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const zone = eveningZone();
  const sam = await launch('sam', zone),
    june = await launch('june', zone),
    theo = await launch('theo', zone);
  const all = [sam, june, theo];

  // everyone signs in and sets a name, colour and picture
  for (const x of all) {
    await signIn(x);
    await wpPost('/profile', x.token, { nick: PEOPLE[x.who].name, color: PEOPLE[x.who].color });
    await wpPost(
      '/profile/picture',
      x.token,
      fs.readFileSync(path.join(W, 'people', x.who + '-avatar.jpg')),
      'image/jpeg'
    );
    // keep the dock up until the film plays
    await x.page.evaluate(() => localStorage.setItem('wp_dock_hide', '0'));
  }

  // the library and three rooms
  const items = (await jf('/Items?Recursive=true&IncludeItemTypes=Movie,Series,Episode', sam.token)).Items;
  const id = n => items.find(i => i.Name === n).Id;
  const sintel = id('Sintel'),
    cam = id('Caminandes'),
    eps = [id('Llama Drama'), id('Gran Dillama'), id('Llamigos')];
  // Jellyfin outlives a run and remembers how far each person got: start everyone from the beginning
  for (const x of all)
    for (const i of [sintel, ...eps]) await jf('/UserPlayedItems/' + i, x.token, { method: 'DELETE' });
  const room = async (x, name, shows) => (await wpPost('/rooms', x.token, { name, shows })).id;
  const sunday = await room(theo, 'Sunday cartoons', [{ series: cam, next: eps[2] }]);
  const llama = await room(june, 'Llama nights', [{ series: cam, next: eps[1] }]);
  const friday = await room(sam, 'Friday film club', [{ movie: sintel }, { series: cam, next: eps[0] }]);

  // lobby: Theo looked in on Sunday cartoons earlier; Sam and June wait in Friday film club
  await go(theo, '/room/' + sunday);
  await sleep(4000);
  await go(theo, '/');
  await go(sam, '/room/' + friday + '?item=' + sintel);
  await sleep(1500);
  await go(june, '/room/' + friday);
  await sleep(8000);
  await shot(sam, 'lobby');
  // from here a copy starts a second after the room goes quiet, not 15 s (and its "Downloading
  // ahead" pop-up stays out of the lobby picture above)
  for (const x of all) await x.page.evaluate(() => localStorage.setItem('wp_lc_room_quiet_ms', '1000'));

  // Theo stops by Llama nights, then joins; some chat before it starts
  await go(theo, '/room/' + llama);
  await sleep(4000);
  await go(theo, '/room/' + friday);
  await sleep(3000);
  for (const [x, text] of [
    [theo, 'made it, popcorn acquired 🍿'],
    [june, 'perfect timing'],
    [sam, 'does everyone have it downloaded?'],
    [theo, 'mine says ready'],
    [june, 'same here, press play!']
  ]) {
    await say(x, text);
    await sleep(1800);
  }

  // play, English subtitles, everyone on camera
  await sam.page.click('#wp-info-body [data-k="play"]');
  await sleep(3000);
  for (const x of all) await x.page.evaluate(() => window.__wpRoomApp.pickSub(0));
  for (const x of all) {
    await joinCall(x);
    await sleep(2500);
  }

  // each browser downloads its own copy (Sam also the next two episodes), then picks it up on reload
  console.log('waiting for the copies to download');
  await until(
    'the copies',
    async () => {
      for (const x of all) if ((await copyState(x, sintel)) !== 'done') return false;
      for (const e of eps.slice(0, 2)) if ((await copyState(sam, e)) !== 'done') return false;
      return true;
    },
    20 * 60000
  );
  for (const x of all) {
    await x.page.evaluate(() => localStorage.removeItem('wp_dock_hide'));
    await x.page.reload();
    await x.page.waitForFunction(
      () => window.__wpRoom && window.__wpRoom._debug && (window.__wpRoom._debug.player() || {}).item,
      null,
      { timeout: 30000 }
    );
    await sleep(3000);
    await joinCall(x);
    await sleep(2000);
  }
  if (await paused(sam)) await sam.page.evaluate(() => window.__wpRoomApp.togglePlay());

  // watching: chat and reactions over the film
  for (const x of all) await openChat(x);
  await sleep(1500);
  const lines = [
    () => say(june, 'the snow at the start 😮'),
    () => say(theo, "Scales is the best dragon, I won't hear otherwise"),
    () => react(june, 'best dragon', '❤️'),
    () => react(sam, 'best dragon', '❤️'),
    () => say(sam, 'that shaman has seen things'),
    () => react(theo, 'seen things', '😂'),
    () => react(june, 'seen things', '😂'),
    () => say(june, 'I would follow that sky anywhere'),
    () => react(theo, 'that sky', '👍'),
    () => say(theo, 'here she goes'),
    () => react(june, 'here she goes', '🔥')
  ];
  for (const line of lines) {
    await line();
    await sleep(1800);
  }
  // the dock hides 3 s after the mouse last moved; then the subtitle line, and the chat panel
  // starting on a whole message
  await moveMouse(sam, [300, 300]);
  await sleep(3600);
  await sam.page.evaluate(() => window.__wpRoomApp.seekRoom(456));
  await until(
    'the subtitle',
    () => sam.page.evaluate(() => document.getElementById('wp-textsubs').textContent.includes('closer')),
    20000
  );
  await sam.page.evaluate(() => {
    const box = document.querySelector('.wp-panel [data-wp="msgs"]');
    box.scrollTop = box.scrollHeight;
    const top = box.getBoundingClientRect().top;
    const cut = [...box.querySelectorAll('.wp-msg')].find(
      m => m.getBoundingClientRect().top < top && m.getBoundingClientRect().bottom > top
    );
    if (!cut) return;
    box.style.paddingBottom =
      parseFloat(getComputedStyle(box).paddingBottom) + cut.getBoundingClientRect().bottom - top + 1 + 'px';
    box.scrollTop = box.scrollHeight;
  });
  await sleep(400);
  await shot(sam, 'watching');

  // downloads: Settings at Shows
  await clickIn(sam, '#wp-showsbtn');
  await sleep(4500);
  await shot(sam, 'downloads');
  await clickIn(sam, '#wp-settings-close');
  await sleep(500);

  // the call: pure call fills the screen; the mouse rests where no tile shows its controls
  await clickIn(sam, '[data-wp="callpure"]');
  await sleep(5000);
  await moveMouse(sam, [60, 400]);
  await sleep(4500);
  await shot(sam, 'call');
  await clickIn(sam, '[data-wp="callpure"]');
  await sleep(2500);

  // home: Sam steps out to the homepage while June and Theo keep watching. A new tab, because a
  // page left in Chrome's back/forward cache keeps its socket and would still count Sam as here.
  const home = await sam.ctx.newPage();
  await sam.page.close();
  sam.page = home;
  await sleep(3000);
  if (await paused(june)) await june.page.evaluate(() => window.__wpRoomApp.togglePlay());
  await go(sam, '/');
  await sleep(6000);
  await moveMouse(sam, [700, 300]);
  await sleep(1500);
  await shot(sam, 'home');

  for (const x of all) await x.ctx.close();
})().catch(e => {
  console.error(e);
  process.exit(1);
});
