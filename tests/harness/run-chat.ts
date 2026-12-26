// The chat with a real mouse and keyboard, pictures that take their time and a window that changes, which the
// render-*.html harnesses can't have in virtual time:
//   1. whoever is at the end of the list stays there: pictures and an emote map that come after the history (every
//      line with an emote grew as it loaded, and the list stood 100 px and more short of its end from then on), a box
//      that grows, a reply, reactions, another window,
//   2. whoever scrolled up is left there, and told of what is new,
//   3. what is in use stays: an open reaction picker, the focus and a selection, through messages, reactions and a new
//      map; the call's cameras are never drawn again, nor when the chat breaks,
//   4. all of it by keyboard, no key of which reaches the room's player,
//   5. a reaction by mouse: its message stays under the pointer, and the focus is in the box after it, but not
//      in a floating chat, which wouldn't fade then,
//   6. a sticker dragged out of the tray, and one whose GIF is taken away meanwhile.
// Usage: node tests/harness/run-chat.ts [webkit|firefox]   Exit 0 = ok, 1 = failure, 2 = playwright missing.
import type { Page } from 'playwright';
import { parseJson } from '../../web/src/shared/json.ts';
import type { Gif } from '../../web/src/shared/protocol.gen.ts';
import { everyOf, number, shape, text } from '../../web/src/shared/shape.ts';
import { Missing } from '../toolchain.ts';

declare global {
  // what pw-chat.html and room-host-stub.js put on the page, and what is added to it here
  interface Window {
    __wpSocket: { sent: string[] };
    frame(m: object): void;
    join(n: number): void;
    live(text: string, more?: object): void;
    mapIn(): void;
    row(id: string): HTMLElement;
    outside: string[];
    readsAt(): number;
    camera: HTMLVideoElement;
    kept: Element | null;
    gifs(gifs: Gif[], op: 'add' | 'remove'): void;
    CAT: Gif;
    DOG: Gif;
  }
}
const harness = await import('./serve.ts').catch((e: unknown) => {
  if (!(e instanceof Missing)) throw e;
  console.log('SKIP chat: playwright not installed (npm install)');
  process.exit(2);
});
const { serve, launch, BROWSER, TAB } = harness;
const readSent = everyOf(shape({ type: text }, { id: text, emoji: text, text, replyTo: text, x: number, y: number }));

let hold = 0; // ms, for a picture
const srv = await serve(path => (/\.svg$/.test(path) ? hold : 0)),
  browser = await launch(),
  fails: string[] = [];
let at = '';
const ok = (what: string, good: boolean, got?: unknown) => {
  if (!good) fails.push(at + what + (got === undefined ? '' : ' ' + JSON.stringify(got)));
};
const wp = (name: string) => `.wp-panel [data-wp="${name}"]`;
async function open(query = '') {
  const p = await browser.newPage({ viewport: { width: 1300, height: 800 } });
  p.setDefaultTimeout(10000);
  await p.goto(srv.url + '/pw-chat.html?' + query);
  await p.waitForFunction(() => window.__wpSocket?.sent.length);
  await p.evaluate(() => window.__wpOverlay.chat());
  await p.waitForFunction(
    () => (document.querySelector('.wp-panel')?.getBoundingClientRect().right ?? Infinity) <= innerWidth
  );
  return p;
}
// As the next frame shows it: a new ResizeObserver is called in there, after the list's own. (Between two frames a
// picture can have come that nobody has seen yet.)
const gap = (p: Page) =>
  p.$eval(
    '[data-wp="msgs"]',
    box =>
      new Promise<number>(done => {
        new ResizeObserver((_, me) => {
          me.disconnect();
          done(Math.round(box.scrollHeight - box.scrollTop - box.clientHeight));
        }).observe(box);
      })
  );
// two frames: the sizes that changed are seen in the first
const drawn = (p: Page) =>
  p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const inView = (p: Page) =>
  p.waitForFunction(() =>
    [...document.querySelectorAll<HTMLImageElement>('.wp-panel img.wp-emote')].every(i => i.complete && i.naturalWidth)
  );
const focus = (p: Page) =>
  p.evaluate(() => {
    const e = document.activeElement;
    if (!e) return 'nowhere';
    const row = e.closest('.wp-msg')?.getAttribute('data-wp-id');
    return (row ? row + ' ' : '') + (e.getAttribute('data-wp') || e.className || e.textContent || e.tagName);
  });
const sent = async (p: Page, type: string) => {
  const all = readSent((await p.evaluate(() => window.__wpSocket.sent)).map(parseJson));
  if (!all) throw new Error('the page sent something else');
  return all.filter(m => m.type === type);
};

try {
  // ---- 1. the end stays in sight ----
  for (const mode of ['float', 'sidebar']) {
    at = mode + ': ';
    hold = 300;
    const p = await open('mode=' + mode);
    const end = async (what: string) => {
      const px = await gap(p);
      ok('at the end: ' + what, px <= 1, px);
    };
    await p.evaluate(() => window.join(60));
    await end('the history');
    await inView(p);
    await end('its pictures have come');
    hold = 0;
    await p.evaluate(() => window.live('Em1 Em2 Em3 and then some words Em5'));
    await end('a message');
    await p.click(wp('input'));
    await p.keyboard.type('a line');
    for (let i = 0; i < 6; i++) await p.keyboard.press('Shift+Enter');
    await end('a taller box');
    await p.keyboard.type('x'); // (measured at each key, for which it is a small one)
    await end('a key in it');
    await p.evaluate(() => window.live('while a long one is typed'));
    await end('and a message then');
    await p.fill(wp('input'), '');
    await end('a small one again');
    await p.hover('.wp-msg:last-child');
    await p.click('.wp-msg:last-child .wp-reply-add');
    await end('a reply');
    await p.keyboard.press('Escape');
    await p.evaluate(() => {
      for (let i = 50; i < 60; i++) window.frame({ type: 'react', id: 'h' + i, emoji: '👍', users: ['Bob'] });
    });
    await end('reactions');
    for (const height of [560, 900]) {
      await p.setViewportSize({ width: 1300, height });
      await end('a window ' + height + ' px high');
    }
    await p.$eval('.wp-panel', (panel: HTMLElement) => {
      panel.style.height = '400px';
      window.live('a message before the new size was drawn');
    });
    await end('two at once');
    await p.evaluate(() => window.join(60)); // (a reconnect)
    await end('joined again');
    await p.close();
  }
  at = 'a map after the history: ';
  let p = await open('late-map');
  await p.evaluate(() => window.join(60));
  hold = 200;
  await p.evaluate(() => window.mapIn());
  await p.waitForSelector('.wp-panel img.wp-emote');
  await inView(p);
  ok('at the end', (await gap(p)) <= 1, await gap(p));
  await p.close();

  // ---- 2. scrolled up ----
  at = 'scrolled up: ';
  hold = 400;
  p = await open();
  await p.evaluate(() => window.join(60));
  await p.hover(wp('msgs'));
  await p.mouse.wheel(0, -300);
  await p.waitForFunction(() => {
    const box = document.querySelector('[data-wp="msgs"]');
    return !!box && box.scrollHeight - box.scrollTop - box.clientHeight > 250;
  });
  const top = () => p.$eval('[data-wp="msgs"]', box => box.scrollTop);
  await inView(p);
  await drawn(p);
  ok('left there as pictures come', (await gap(p)) > 200, await gap(p));
  const was = await top();
  await p.evaluate(() => {
    window.live('one');
    window.live('two');
  });
  await drawn(p);
  ok('left there', Math.abs((await top()) - was) <= 1, [was, await top()]);
  ok('and told', (await p.innerText(wp('newbar'))).startsWith('2 new messages'), await p.innerText(wp('newbar')));
  await p.fill(wp('input'), '1\n2\n3\n4\n5\n6');
  ok('left there by a taller box', Math.abs((await top()) - was) <= 1, [was, await top()]);
  await p.click(wp('newbar'));
  ok('the bar goes to the end', (await gap(p)) <= 1 && !(await p.isVisible(wp('newbar'))));
  await p.evaluate(() => window.live('three'));
  ok('which is followed again', (await gap(p)) <= 1 && !(await p.isVisible(wp('newbar'))));
  await p.hover(wp('msgs'));
  await p.mouse.wheel(0, -60);
  await p.waitForFunction(() => {
    const box = document.querySelector('[data-wp="msgs"]');
    return !!box && box.scrollHeight - box.scrollTop - box.clientHeight > 50;
  });
  const near = await top();
  await p.focus(wp('input'));
  await p.keyboard.type('x');
  await drawn(p);
  ok('left there by a key in the taller box', (await top()) === near, [near, await top()]);
  await p.fill(wp('input'), '');
  // a quote jumps up to its message, and nothing takes the viewer back
  await p.evaluate(() =>
    window.live('re', { replyTo: { id: 'h20', user: 'u2', nick: 'Dan', color: '', text: 'line 20' } })
  );
  await p.$eval('.wp-quote', (quote: HTMLElement) => {
    quote.click();
    window.live('four'); // (before its scroll event)
  });
  await drawn(p);
  ok('a jump to a quoted message holds', (await gap(p)) > 200 && (await p.isVisible(wp('newbar'))), await gap(p));
  ok('which is lit', (await p.getAttribute('.wp-flash', 'data-wp-id')) === 'h20');
  await p.waitForFunction(() => !document.querySelector('.wp-flash'));
  // a full list: each new row takes the oldest away, above the reader
  await p.evaluate(() => {
    for (let i = 0; i < 450; i++) window.live('row ' + i, { id: 'r' + i });
  });
  await p.click(wp('newbar'));
  await p.hover(wp('msgs'));
  await p.mouse.wheel(0, -600); // (Firefox goes no further than the list is high)
  await p.waitForFunction(() => {
    const box = document.querySelector('[data-wp="msgs"]');
    return !!box && box.scrollHeight - box.scrollTop - box.clientHeight > 500;
  });
  await drawn(p);
  const read = await p.evaluate(() => {
    const top = document.querySelector('[data-wp="msgs"]')?.getBoundingClientRect().top ?? NaN,
      rows = [...document.querySelectorAll('.wp-msg')],
      at = (e: Element) => e.getBoundingClientRect().top - top,
      reads = rows.find(e => at(e) >= 0);
    if (!reads) throw new Error('no message is read');
    window.readsAt = () => at(reads);
    return { rows: rows.length, at: window.readsAt() };
  });
  for (let i = 0; i < 6; i++) {
    await p.evaluate(n => window.live('six ' + n), i);
    await drawn(p);
  }
  const later = await p.evaluate(() => window.readsAt());
  ok('what is read stays as the oldest rows go', Math.abs(later - read.at) <= 1, [read, later]);
  await p.close();

  // ---- 3. and 4. what is in use, by keyboard ----
  at = 'by keyboard: ';
  hold = 0;
  p = await open('late-map');
  await p.$eval('[data-wp="callgrid"]', cameras => {
    window.join(30);
    window.camera = document.createElement('video');
    cameras.append(window.camera);
  });
  await p.focus(wp('input'));
  await p.keyboard.press('Shift+' + TAB); // back to the last message's Reply
  ok('Reply', (await focus(p)) === 'h29 wp-reply-add', await focus(p));
  await p.keyboard.press('Shift+' + TAB);
  ok('React', (await focus(p)) === 'h29 wp-react-add', await focus(p));
  await p.keyboard.press('Enter');
  ok('its first emoji has the focus', (await focus(p)) === 'h29 👍', await focus(p));
  // all that can come meanwhile
  await p.evaluate(() => {
    window.kept = document.activeElement;
    const words = window.row('h28').querySelector('.wp-text');
    if (!words) throw new Error('a message without words');
    getSelection()?.selectAllChildren(words);
    window.live('one');
    window.live('two', { user: 'u2', nick: 'Dan' });
    window.frame({ type: 'react', id: 'h29', emoji: '😂', users: ['Bob'] });
    window.frame({ type: 'present', users: ['Alice', 'u2'], who: [{ user: 'u2', name: 'Dan', pic: 'a'.repeat(32) }] });
    window.mapIn();
  });
  await p.waitForSelector('.wp-panel img.wp-emote');
  const kept = await p.evaluate(() => ({
    focus: document.activeElement === window.kept,
    picker: !!window.row('h29').querySelector('[data-wp="picker"]'),
    words: String(getSelection()),
    camera: window.camera.isConnected
  }));
  ok('all is kept', JSON.stringify(kept) === '{"focus":true,"picker":true,"words":"line 28","camera":true}', kept);
  await p.keyboard.press('Escape');
  ok('Escape shuts it', (await focus(p)) === 'h29 wp-react-add' && !(await p.$(wp('picker'))), await focus(p));
  await p.keyboard.press('Enter');
  await p.keyboard.press(TAB);
  await p.keyboard.press(' ');
  ok(
    'picked',
    (await sent(p, 'react')).map(m => `${m.id ?? ''}${m.emoji ?? ''}`).join() === 'h29❤️',
    await sent(p, 'react')
  );
  ok('and back', (await focus(p)) === 'h29 wp-react-add' && !(await p.$(wp('picker'))), await focus(p));
  await p.evaluate(() => window.frame({ type: 'react', id: 'h29', emoji: '😂', users: ['Alice'] }));
  await p.keyboard.press('Shift+' + TAB);
  ok('the reaction', (await focus(p)) === 'h29 wp-chip wp-chip--mine', await focus(p));
  await p.keyboard.press('Enter');
  await p.evaluate(() => window.frame({ type: 'react', id: 'h29', emoji: '😂', users: [] }));
  ok('taken back, the focus stays at the message', (await focus(p)) === 'h29 wp-react-add', await focus(p));
  await p.keyboard.press(TAB);
  await p.keyboard.press('Enter');
  ok(
    'Reply goes to the box',
    (await focus(p)) === 'input' && (await p.innerText(wp('replychip'))).startsWith('Replying to Dan')
  );
  await p.keyboard.type('Em1');
  const list = () =>
    p.$eval('[data-wp="input"]', box => {
      const on = document.getElementById(box.getAttribute('aria-activedescendant') ?? '');
      return [!!document.querySelector('.wp-ac-item'), on?.textContent, on?.getAttribute('aria-selected')].join();
    });
  ok('suggestions', /^true,Em1\d?,true$/.test(await list()), await list());
  const first = await list();
  for (let i = 0; i < 7; i++) await p.keyboard.press('ArrowDown');
  const lowest = await p.evaluate(() => {
    const [on, box] = ['.wp-ac-item--active', '.wp-ac'].map(s => document.querySelector(s)?.getBoundingClientRect());
    return !!on && !!box && [on.top >= box.top, on.bottom <= box.bottom].join();
  });
  ok('the marked one is in sight', lowest === 'true,true' && (await list()) !== first, [lowest, await list()]);
  await p.keyboard.press('Escape');
  ok('Escape shuts the list alone', (await list()) === 'false,,' && (await p.isVisible(wp('replychip'))), await list());
  await p.keyboard.type('0');
  await p.keyboard.press('Tab');
  ok(
    'Tab takes it',
    (await p.inputValue(wp('input'))) === 'Em10 ' && (await focus(p)) === 'input',
    await p.inputValue(wp('input'))
  );
  await p.keyboard.press('Enter');
  const [m] = await sent(p, 'msg');
  ok('sent as a reply', m?.text === 'Em10' && m.replyTo === 'h29' && !(await p.isVisible(wp('replychip'))), m);
  await p.keyboard.press(TAB);
  ok('the emotes', (await focus(p)) === 'emotebtn', await focus(p));
  await p.keyboard.press('Enter');
  ok(
    'open, in their search',
    (await focus(p)) === 'emotesearch' && (await p.getAttribute(wp('emotebtn'), 'aria-expanded')) === 'true'
  );
  await p.keyboard.press('Escape');
  ok('and shut', (await focus(p)) === 'input' && !(await p.isVisible(wp('emotepicker'))), await focus(p));
  await p.$eval('[data-wp="msgs"]', box => void (box.scrollTop = 0));
  await drawn(p);
  await p.evaluate(() => window.live('news'));
  await p.keyboard.press('Shift+' + TAB);
  ok('the bar', (await focus(p)) === 'newbar', await focus(p));
  await p.keyboard.press('Enter');
  ok('to the end, and the box', (await gap(p)) <= 1 && (await focus(p)) === 'input', [await gap(p), await focus(p)]);
  ok(
    'no key reached the player',
    (await p.evaluate(() => window.outside.join())) === '',
    await p.evaluate(() => window.outside)
  );

  // its X goes with it: the focus is on what opens it again
  await p.focus(wp('close'));
  await p.keyboard.press('Enter');
  ok('the chat is closed', !(await p.evaluate(() => window.__wpOverlay.view().chat)));
  ok('and the focus at its button', await p.evaluate(() => !!document.activeElement?.matches('.wp-dock .wp-btn')));
  await p.keyboard.press('Enter');
  ok('which opens it', await p.evaluate(() => window.__wpOverlay.view().chat));
  await p.evaluate(() => (window.outside.length = 0));

  // two suggestions of one name, and then others
  await p.fill(wp('input'), '>:');
  const options = () => p.$$eval('.wp-ac-item', all => all.map(e => e.id + e.textContent));
  const both = await options();
  await p.fill(wp('input'), ':');
  const others = await options();
  ok('an emote and an emoticon of one name', both.filter(o => o.includes('>:(')).length === 2, both);
  ok('and neither stays', others.length === 8 && !others.some(o => o.includes('>:(')), others);
  await p.fill(wp('input'), '');

  // ---- 5. a reaction by mouse ----
  at = 'by mouse: ';
  const one = 'h20',
    react = `[data-wp-id="${one}"]`,
    pickers = `${react} [data-wp="picker"]`,
    from = (id: string) => p.$eval(`[data-wp-id="${id}"]`, e => e.getBoundingClientRect().top);
  const boxOf = async (what: string) => {
    const box = await p.locator(what).boundingBox();
    if (!box) throw new Error('out of sight: ' + what);
    return box;
  };
  // (Playwright's own click scrolls to what it finds something over, for a frame: a mouse doesn't)
  const press = async (what: string) => {
    const { x, y, width, height } = await boxOf(what);
    await p.mouse.move(x + width / 2, y + height / 2);
    await p.mouse.down();
    await p.mouse.up();
  };
  const rest = await from(one);
  await press(react + ' .wp-react-add');
  await drawn(p);
  ok('its message stays where it was', Math.abs((await from(one)) - rest) <= 1, [rest, await from(one)]);
  await press(pickers + ' button >> nth=0');
  ok('picked', (await sent(p, 'react')).at(-1)?.id === one && !(await p.$(pickers)), await sent(p, 'react'));
  ok('and the focus is in the box', (await focus(p)) === 'input', await focus(p));
  await p.keyboard.press('Space');
  ok('Space is typed', (await p.inputValue(wp('input'))) === ' ' && !(await p.evaluate(() => window.outside.length)));
  await p.fill(wp('input'), '');
  ok('at the end again', (await gap(p)) <= 1, await gap(p));
  await press('.wp-msg:last-child .wp-react-add');
  await drawn(p);
  const under = await p.evaluate(() => {
    const [box, picker] = ['[data-wp="msgs"]', '.wp-msg:last-child [data-wp="picker"]'].map(s =>
      document.querySelector(s)?.getBoundingClientRect()
    );
    return box && picker ? box.bottom - picker.bottom : NaN;
  });
  ok("the last message's are in sight", under >= 0, under);
  await p.evaluate(() => window.live('one more'));
  ok('and the end is still followed', (await gap(p)) <= 1, await gap(p));
  await p.click('.wp-msg:has([data-wp="picker"]) .wp-react-add'); // (shut)

  at = 'by mouse, floating: ';
  const over = await open('mode=float');
  await over.evaluate(() => window.join(5));
  await over.hover('.wp-msg:last-child');
  await over.click('.wp-msg:last-child .wp-react-add');
  await over.click('.wp-msg:last-child [data-wp="picker"] button >> nth=0');
  ok('picked', (await sent(over, 'react')).length === 1 && !(await over.$('.wp-panel [data-wp="picker"]')));
  ok('the chat has no focus, or it never fades', await over.evaluate(() => document.activeElement === document.body));
  await over.keyboard.press('Space');
  ok("Space is the player's", (await over.evaluate(() => window.outside.length)) === 1);
  await over.close();

  // ---- 6. a sticker by mouse ----
  at = 'a sticker: ';
  await p.route('**/*.gif', r =>
    r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'
    })
  );
  await p.evaluate(() => {
    const stage = document.getElementById('wp-stage');
    if (!stage) throw new Error('no stage');
    stage.style.cssText = 'position:fixed;left:0;top:0;width:600px;height:400px';
    window.__wpHost.picture = () => stage;
    const gif = (name: string, id: string): Gif => ({
      name,
      id: id.repeat(32),
      ext: 'gif',
      w: 99,
      h: 99,
      size: 9,
      by: 'Bob'
    });
    window.gifs = (gifs, op) => window.frame({ type: 'gifs', gifs, op, name: 'dog', user: 'Bob', nick: 'Bob' });
    window.CAT = gif('cat', '1');
    window.DOG = gif('dog', '2');
    window.gifs([window.CAT, window.DOG], 'add');
    window.__wpOverlay.stickers();
  });
  const lift = async (name: string) => {
    const { x, y } = await boxOf(`.wp-stktray [data-name="${name}"]`);
    await p.mouse.move(x + 20, y + 20);
    await p.mouse.down();
    await p.mouse.move(300, 210);
    await p.mouse.move(300, 200);
    ok(name + ' follows the mouse', (await p.locator('.wp-stk-ghost img').count()) === 1);
  };
  await lift('dog');
  await p.mouse.up();
  const [stuck, ...more] = await sent(p, 'sticker');
  ok('stuck where it was let go', !more.length && stuck?.x === 0.5 && stuck.y === 0.5, [stuck, more]);
  ok('and no longer under it', !(await p.$('.wp-stk-ghost')));
  await lift('dog');
  await p.evaluate(() => window.gifs([window.CAT], 'remove'));
  if (BROWSER === 'firefox') await p.mouse.move(305, 200); // (which says that a capture is lost as the mouse moves)
  await p.waitForFunction(() => !document.querySelector('.wp-stk-ghost')).catch(() => ok('gone with its GIF', false));
  await p.mouse.move(310, 200);
  await p.mouse.up();
  ok('and not stuck', (await sent(p, 'sticker')).length === 1, await sent(p, 'sticker'));
  await lift('cat');
  await p.mouse.up();
  ok('the next one is', (await sent(p, 'sticker')).length === 2, await sent(p, 'sticker'));
  await p.evaluate(() => window.__wpOverlay.stickers());

  // ---- 3. again: the chat breaks as it is drawn, and "Try again" makes it anew ----
  at = 'broken: ';
  await p.evaluate(() => {
    window.addEventListener('error', e => e.preventDefault(), { once: true }); // (ours)
    Object.assign(window.__WATCHPARTY_TEST__.state, { reactionSet: [{}] }); // what can't be drawn
  });
  await p.locator('.wp-react-add').last().focus();
  await p.keyboard.press('Enter');
  await p.waitForSelector('.wp-panel [data-slot="broken"]');
  await p.evaluate(() => void (window.__WATCHPARTY_TEST__.state.reactionSet = ['👍']));
  await p.click('.wp-panel [data-slot="broken"] button');
  await p.waitForSelector(wp('msgs'));
  const place = await p.evaluate(() => {
    const cameras = document.querySelector('.wp-panel [data-wp="call"]');
    return [cameras?.contains(window.camera), cameras?.nextElementSibling?.getAttribute('data-wp')];
  });
  ok('the cameras are over the messages again, never made anew', place.join() === 'true,msgs', place);
  await p.close();
} catch (e) {
  fails.push(at + 'RUNNER_ERROR: ' + (e instanceof Error ? e.message : String(e)));
}
await browser.close();
srv.close();
console.log(fails.length ? 'FAIL chat: ' + fails.join('; ') : 'ok   chat');
process.exit(fails.length ? 1 : 0);
