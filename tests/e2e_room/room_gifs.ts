// End-to-end: a room's GIFs and a person's own, against the REAL watchparty server and a REAL Jellyfin sign-in
// (the harness, tests/harness/render-test-gifs.html, stubs the server; tests/server/test_gifs.py trusts the
// name it is given). Two headless Chromes, signed in with Quick Connect as on the real page: wp-alice, who
// makes the room, and wp-bob.
//   1. she adds a GIF from the chat's picker: the file, a name; his page hears of it at once
//   2. one click in his picker posts it: both see it drawn, large, and what he was typing is still there
//   3. from his sticker tray it lands over the picture on both screens
//   4. in Settings, This room, he may remove his own and not hers; the server says the same. An invite-only
//      room takes none from him, nobody signed out adds one, and /emotes.json (no sign-in) names none
//   5. on the homepage's Settings he adds one of his own, by the name of the room's. In the room he posts it
//      and sticks it: she sees both, each message draws its own, and her picker and her profile have no trace
//   6. a restart keeps them all. He removes his: her chat, open all along and then reloaded, shows its name,
//      and the room's of that name is still drawn
//   7. the room's removed is gone from the server, and its message shows its name again
// Not in run-tests.sh: .github/workflows/e2e.yml runs it. It needs the throwaway Jellyfin's two accounts and no media:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh   (WP_SPTEST_URL for one somewhere else)
//   node tests/e2e_room/room_gifs.ts [screenshot-dir]
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { readOwnGif } from '../../web/src/home/api.ts';
import { everyOf, shape } from '../../web/src/shared/shape.ts';
import * as L from './lib.ts';

const SHOTS = process.argv[2]; // a folder: picker.png, chat.png, settings.png… go there
const readProfile = shape({ gifs: everyOf(readOwnGif) }, {});
const wp = (method: string, pathq: string, token: string, body?: string | Buffer<ArrayBuffer>) =>
  fetch(srv.url + pathq, { method, headers: new Headers(token ? [['X-Jellyfin-Token', token]] : []), body });

// An animated GIF, w x h, a bar crossing it. Its pixels are not compressed: 8-bit codes, with a "clear"
// before the code table would grow to need 9.
function gif(w: number, h: number, frames: number, hue: number) {
  const out = [Buffer.from('GIF89a'), Buffer.from([w & 255, w >> 8, h & 255, h >> 8, 0xf6, 0, 0])];
  const colors = Buffer.alloc(128 * 3);
  for (let i = 0; i < 128; i++) colors.set([(i * hue) & 255, i * 2, 255 - i * 2], i * 3);
  out.push(colors, Buffer.from('\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00', 'latin1'));
  for (let f = 0; f < frames; f++) {
    const codes: number[] = [];
    for (let k = 0; k < w * h; k++) {
      if (k % 120 === 0) codes.push(128);
      const x = k % w;
      codes.push(Math.abs(x - (f * w) / frames) < 6 ? 127 : (x >> 2) % 100);
    }
    codes.push(129);
    out.push(Buffer.from([0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0, 7]));
    for (let i = 0; i < codes.length; i += 255) {
      const part = codes.slice(i, i + 255);
      out.push(Buffer.from([part.length, ...part]));
    }
    out.push(Buffer.from([0]));
  }
  return Buffer.concat([...out, Buffer.from([0x3b])]);
}

const srv = await L.serve({ sevenTv: { enabled: false, setIds: ['global'] } });
const browser = await L.launch();
try {
  const [ta, tb] = [await L.login('wp-alice'), await L.login('wp-bob')];
  const newPage = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } }),
      p = await ctx.newPage();
    p.setDefaultTimeout(10000);
    return p;
  };
  const A = await newPage(),
    B = await newPage(),
    pages = [A, B];
  await L.signIn(A, ta, srv.url + '/');
  await L.signIn(B, tb, srv.url + '/');
  const rid = await L.makeRoom(srv, ta, { name: 'gif check' });
  // into the room, with its chat open (it starts closed)
  const enter = async (p: Page) => {
    await p.goto(srv.url + '/room/' + rid);
    await p.waitForSelector('.wp-dock .wp-btn', { timeout: 15000 });
    if (!(await p.evaluate(() => window.__wpHost && document.body.classList.contains('wp-chat-docked'))))
      await p.click('.wp-dock .wp-btn');
    await p.waitForSelector('.wp-panel [data-wp="emotebtn"]', { state: 'visible', timeout: 8000 });
  };
  for (const p of pages) await enter(p);
  // every picture of a GIF that `sel` finds, really loaded: [{file, w, h}]
  const drawn = (p: Page, sel: string) =>
    p.evaluate(
      s =>
        [...document.querySelectorAll<HTMLImageElement>(s)]
          .filter(i => i.naturalWidth > 0)
          .map(i => ({ file: new URL(i.src).pathname.slice(1), w: i.offsetWidth, h: i.offsetHeight })),
      sel
    );
  const shot = L.camera(SHOTS);

  // 1. added from the picker
  const add = async (p: Page, name: string, bytes: Buffer, fileName: string) => {
    await p.bringToFront();
    if (!(await p.isVisible('.wp-panel .wp-gif-add'))) await p.click('.wp-panel [data-wp="emotebtn"]');
    const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.click('.wp-panel .wp-gif-add')]);
    await chooser.setFiles({ name: fileName, mimeType: 'image/gif', buffer: bytes });
    await p.waitForSelector('.wp-panel .wp-gifform-pic img', { timeout: 5000 });
    const guess = await p.inputValue('.wp-panel .wp-gifform-name');
    if (name !== guess) await p.fill('.wp-panel .wp-gifform-name', name);
    await p.press('.wp-panel .wp-gifform-name', 'Enter');
    await L.until(() => p.evaluate(() => !document.querySelector('.wp-panel .wp-gifform')), 8000);
    return guess;
  };
  const hers = gif(240, 180, 8, 3);
  const guess = await add(A, 'xqcVibe', hers, 'vibe coding (1).gif');
  L.ck('1 the name starts from the file’s', guess === 'vibe_coding_1', guess);
  const heard = await L.until(() => B.evaluate(() => /added the GIF xqcVibe/.test(document.body.innerText)), 8000);
  L.ck('1 his page says who added what', !!heard);
  await B.click('.wp-panel [data-wp="emotebtn"]');
  const cell = await L.until(async () => (await drawn(B, '.wp-panel .wp-gif-pick[data-name="xqcVibe"] img'))[0], 8000);
  L.ck('1 it is in his picker', !!cell, cell);
  await shot(B, 'picker.png');

  // 2. one click posts it
  await B.fill('.wp-panel [data-wp="input"]', 'half a thought');
  if (!(await B.isVisible('.wp-panel .wp-gif-pick[data-name="xqcVibe"]')))
    await B.click('.wp-panel [data-wp="emotebtn"]');
  await B.click('.wp-panel .wp-gif-pick[data-name="xqcVibe"]');
  const posted = (p: Page) => L.until(async () => (await drawn(p, '.wp-msg--gif img.wp-gif'))[0], 8000);
  const inChat = [await posted(A), await posted(B)];
  L.ck(
    '2 one click: large in both chats',
    inChat.every(x => x && x.h >= 120 && x.h <= 160),
    inChat
  );
  const hersFile = inChat[0]?.file;
  if (!hersFile) throw new Error('her GIF is not in her chat');
  const same = await fetch(srv.url + '/' + hersFile).then(async r => ({
    type: r.headers.get('content-type'),
    csp: r.headers.get('content-security-policy'),
    whole: Buffer.from(await r.arrayBuffer()).equals(hers)
  }));
  L.ck(
    '2 the file is hers, byte for byte, and served as a picture only',
    same.whole && same.type === 'image/gif',
    same
  );
  const draft = await B.inputValue('.wp-panel [data-wp="input"]');
  L.ck('2 what he was typing is still there', draft === 'half a thought', draft);
  await B.fill('.wp-panel [data-wp="input"]', 'so xqcVibe today');
  await B.press('.wp-panel [data-wp="input"]', 'Enter');
  const small = await L.until(async () => (await drawn(A, '.wp-msg:not(.wp-msg--gif) .wp-text img.wp-gif'))[0], 8000);
  L.ck('2 its name in a sentence: small, on the line', !!small && small.h <= 30, small);
  await shot(A, 'chat.png');

  // 3. as a sticker
  await B.bringToFront();
  await B.click('[data-wp="stickbtn"]');
  await B.waitForSelector('.wp-stktray .wp-gif-pick[data-name="xqcVibe"]', { timeout: 5000 });
  const from = await B.locator('.wp-stktray .wp-gif-pick[data-name="xqcVibe"]').boundingBox();
  if (!from) throw new Error('no GIF in the tray');
  await B.mouse.move(from.x + 20, from.y + 20);
  await B.mouse.down();
  await B.mouse.move(300, 300, { steps: 5 });
  await B.mouse.up();
  const onPicture = (p: Page) => L.until(async () => (await drawn(p, '.wp-stk .wp-stk-img'))[0], 8000);
  const stuck = [await onPicture(A), await onPicture(B)];
  L.ck(
    '3 dragged from the tray: over the picture on both screens',
    stuck.every(x => x && x.file === hersFile),
    stuck
  );
  await shot(A, 'sticker.png');
  await B.keyboard.press('Escape');

  // 4. who may remove, and who may not come near
  await add(B, 'bobs', gif(100, 100, 4, 5), 'b.gif');
  const list = (p: Page) =>
    p.evaluate(() => {
      window.__wpHost.openSettings('room');
      return [...document.querySelectorAll('#wp-roomgifs .wp-gif-row')].map(r => ({
        name: r.querySelector('.wp-set-name')?.firstChild?.textContent,
        by: r.querySelector('small')?.textContent,
        removable: r.querySelector('button')?.hidden === false
      }));
    });
  const two = async (p: Page) => L.until(async () => ((await list(p)).length === 2 ? list(p) : null), 8000);
  const [seenA, seenB] = [await two(A), await two(B)];
  L.ck(
    '4 Settings, This room: he may remove his own',
    JSON.stringify(seenB) ===
      JSON.stringify([
        { name: 'xqcVibe', by: 'added by wp-alice', removable: false },
        { name: 'bobs', by: 'added by you', removable: true }
      ]),
    seenB
  );
  L.ck('4 ...and she, who made the room, both', !!seenA && seenA.every(x => x.removable), seenA);
  await shot(A, 'settings.png');
  const hersId = hersFile.split(/[/.]/)[1] ?? '',
    closed = await L.makeRoom(srv, ta, { name: 'hers alone', access: 'list', allowed: [] }),
    refused = {
      removeHers: (await wp('DELETE', '/rooms/' + rid + '/gifs/' + hersId, tb)).status,
      signedOut: (await wp('POST', '/rooms/' + rid + '/gifs?name=nope', '', hers)).status,
      inviteOnly: (await wp('POST', '/rooms/' + closed + '/gifs?name=nope', tb, hers)).status,
      notAGif: (await wp('POST', '/rooms/' + rid + '/gifs?name=nope', tb, Buffer.from('<svg onload=x>'))).status
    };
  L.ck(
    '4 the server refuses the rest itself',
    refused.removeHers === 403 && refused.signedOut === 401 && refused.inviteOnly === 403 && refused.notAGif === 400,
    refused
  );
  const open = await wp('GET', '/emotes.json?room=' + rid, '').then(r => r.text());
  L.ck(
    '4 /emotes.json, which asks no sign-in, names none (and 7TV is off here)',
    open === '{"rev": 0, "emotes": {}}',
    open.slice(0, 80)
  );

  // 5. his own, from the homepage
  await A.click('#wp-settings-close');
  await B.goto(srv.url + '/');
  await B.click('#wp-navbtn');
  await B.click('#wp-nav-settings');
  const addHis = '#wp-mygifs .wp-set-btn:text("Choose a file")';
  await B.waitForSelector(addHis, { state: 'visible', timeout: 8000 });
  const [chooser] = await Promise.all([B.waitForEvent('filechooser'), B.click(addHis)]);
  const his = gif(120, 150, 8, 7);
  await chooser.setFiles({ name: 'xqcVibe.gif', mimeType: 'image/gif', buffer: his });
  await B.waitForSelector('#wp-mygifs .wp-gifform-pic img', { timeout: 5000 });
  await shot(B, 'home-form.png');
  await B.press('#wp-mygifs .wp-gifform-name', 'Enter');
  const inSettings = await L.until(async () => (await drawn(B, '#wp-mygifs .wp-gif-row img'))[0], 8000);
  const hisFile = inSettings?.file;
  L.ck('5 added on the homepage: in his Settings', !!inSettings && /^profile-gifs\//.test(inSettings.file), inSettings);
  await shot(B, 'home-settings.png');
  await enter(B);
  await B.click('.wp-panel [data-wp="emotebtn"]');
  const cells = (p: Page, sel: string) =>
    p.evaluate(
      s => [...document.querySelectorAll<HTMLImageElement>(s + ' img')].map(i => new URL(i.src).pathname.slice(1)),
      sel
    );
  const two5 = await L.until(async () => {
    const c = await cells(B, '.wp-panel .wp-gif-pick[data-name="xqcVibe"]');
    return c.length === 2 ? c : null;
  }, 8000);
  L.ck("5 his picker has the room's and his, of one name", !!two5 && two5[1] === hisFile, two5);
  await L.until(async () => (await drawn(B, '.wp-panel .wp-gif-pick[data-name="xqcVibe"] img')).length === 2, 8000);
  await shot(B, 'picker-both.png');
  await B.locator('.wp-panel .wp-gif-pick[data-name="xqcVibe"]').nth(1).click();
  const both = (p: Page) =>
    L.until(async () => {
      const files = (await drawn(p, '.wp-msg--gif img.wp-gif')).map(x => x.file);
      return files.length === 2 ? files : null;
    }, 8000);
  const [hersSee, hisSee] = [await both(A), await both(B)];
  L.ck(
    '5 one click posts it: each message draws its own, on both screens',
    [hersSee, hisSee].every(x => x && x[0] === hersFile && x[1] === hisFile),
    [hersSee, hisSee]
  );
  await shot(A, 'chat-both.png');
  for (const p of pages) await L.until(() => p.evaluate(() => !document.querySelector('.wp-stk')), 16000); // (the first one, faded)
  await B.click('[data-wp="stickbtn"]');
  await B.waitForSelector('.wp-stktray .wp-gif-pick', { timeout: 5000 });
  await shot(B, 'tray.png');
  await B.locator('.wp-stktray .wp-gif-pick[data-name="xqcVibe"]').nth(1).press('Enter');
  const stuck5 = [await onPicture(A), await onPicture(B)];
  L.ck(
    '5 stuck: his, over the picture on both screens',
    stuck5.every(x => x && x.file === hisFile),
    stuck5
  );
  await shot(A, 'sticker-his.png');
  await B.keyboard.press('Escape');
  await A.bringToFront();
  if (!(await A.isVisible('.wp-panel .wp-gif-pick'))) await A.click('.wp-panel [data-wp="emotebtn"]');
  const herPicker = await L.until(async () => {
    const c = await cells(A, '.wp-panel .wp-gif-pick');
    return c.length ? c : null;
  }, 5000);
  const ownGifs = async (token: string) => readProfile(await (await wp('GET', '/profile', token)).json())?.gifs;
  const [herOwn, hisOwn] = [await ownGifs(ta), await ownGifs(tb)];
  L.ck(
    '5 her picker has only the room’s, and her profile none',
    !!herPicker && herPicker.every(f => /^gifs\//.test(f)) && herOwn?.length === 0 && hisOwn?.length === 1,
    { herPicker, herOwn, his: hisOwn?.length }
  );
  const notHis = (await wp('DELETE', '/profile/gifs/' + (hisOwn?.[0]?.id ?? '?'), ta)).status;
  L.ck('5 she cannot remove it', notHis === 404, notHis);
  await A.click('.wp-panel [data-wp="emotebtn"]');

  // 6. a restart; then he removes his
  await L.sleep(1200); // (history.json is written a second after the last change; a kill gives no warning)
  await srv.restart();
  await enter(A);
  const back = await L.until(async () => (await drawn(A, '.wp-msg--gif img.wp-gif'))[0], 20000);
  L.ck('6 after a restart the GIF is still in the chat', !!back && back.file === hersFile, back);
  const again = await both(A);
  L.ck('6 ...and his', !!again && again[1] === hisFile, again);
  await L.until(
    () =>
      B.evaluate(() => {
        window.__wpHost.openSettings('you');
        return document.querySelectorAll('#wp-mygifs .wp-gif-row').length === 1;
      }),
    20000
  );
  await shot(B, 'room-settings-you.png');
  await B.click('#wp-mygifs .wp-gif-row button');
  await B.click('#wp-ask [data-wp=askyes]');
  const nameOnly = () =>
    A.evaluate(file => {
      const rows = [...document.querySelectorAll('.wp-msg')].filter(r =>
        /^\s*xqcVibe\s*$/.test(r.querySelector<HTMLElement>('.wp-text')?.innerText ?? '')
      );
      const pics = [...document.querySelectorAll<HTMLImageElement>('.wp-msg--gif img.wp-gif')].map(i =>
        new URL(i.src).pathname.slice(1)
      );
      return rows.length === 1 && pics.length === 1 && pics[0] === file;
    }, hersFile);
  L.ck("6 he removes his: her open chat shows its name, and still the room's", !!(await L.until(nameOnly, 8000)));
  await shot(A, 'chat-removed.png');
  await A.reload();
  L.ck('6 ...and so it does once reloaded', !!(await L.until(nameOnly, 20000)));
  const gone6 = (await fetch(srv.url + '/' + hisFile, { cache: 'no-store' })).status,
    left6 = fs.readdirSync(path.join(srv.dir, 'profile-gifs'));
  L.ck('6 its file is gone', gone6 === 404 && !left6.length, { gone6, left6 });

  // 7. the room's removed
  await L.until(async () => (await two(A)) && true, 10000);
  await A.click('#wp-roomgifs .wp-gif-row:first-child button');
  await A.click('#wp-ask [data-wp=askyes]');
  const words = await L.until(
    () =>
      A.evaluate(
        () =>
          !document.querySelector('.wp-msg img.wp-gif') &&
          /xqcVibe/.test(document.querySelector<HTMLElement>('.wp-msgs')?.textContent ?? '')
      ),
    8000
  );
  L.ck('7 removed: its messages show its name', !!words);
  const left = (await fetch(srv.url + '/' + hersFile, { cache: 'no-store' })).status,
    kept = fs.readdirSync(path.join(srv.dir, 'gifs'));
  L.ck('7 ...and its file is gone, his is not', left === 404 && kept.length === 1, { left, kept: kept.length });
} catch (e) {
  L.crashed(e);
  if (SHOTS)
    for (const [i, c] of browser.contexts().entries())
      await c.pages()[0]?.screenshot({ path: path.join(SHOTS, 'failed-' + 'AB'[i] + '.png') });
} finally {
  await browser.close();
  srv.stop();
}
L.finish('room_gifs', srv);
