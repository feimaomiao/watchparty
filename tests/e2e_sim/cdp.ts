// Plain Chrome (headless) driven over its raw DevTools socket, for the simulations in this folder.
// Not Playwright: it emulates focus on every page, so a background tab still reads "visible" and
// loads media, and its Chrome is started with autoplay allowed. Here a tab opened with
// newTab(url, true) really is hidden (visibilityState, and Chrome loads no <video> in it until it is
// activated), and realAutoplay leaves Chrome's own autoplay rules on.
const { spawn } = require('child_process');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { CHROME, notFound, pageError } = require('../toolchain.ts');

// Where a person would click on an element, or why they couldn't. Runs in the page.
const place = e => {
  if (!e) return { why: 'is not on the page' };
  e.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  const b = e.getBoundingClientRect(),
    at = { x: b.left + b.width / 2, y: b.top + b.height / 2 },
    hit = document.elementFromPoint(at.x, at.y);
  if (!b.width || !b.height) return { why: 'is hidden' };
  if (e.disabled) return { why: 'is disabled' };
  if (!e.contains(hit)) return { why: 'is under ' + (hit ? hit.cloneNode().outerHTML : 'nothing: off the screen') };
  return at;
};

// every tab a script or a page opens, and every worker of one, is listened to by itself
const EVERY = ['Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }];

class Tab {
  constructor(br, targetId, sessionId) {
    this.br = br;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }
  send(method, params) {
    return this.br.send(method, params, this.sessionId);
  }
  async eval(fn, ...args) {
    const expression = typeof fn === 'string' ? fn : '(' + fn + ')(' + args.map(a => JSON.stringify(a)).join(',') + ')';
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails)
      throw new Error(
        'eval: ' +
          ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text)
      );
    return r.result.value;
  }
  activate() {
    return this.br.send('Target.activateTarget', { targetId: this.targetId });
  }
  close() {
    return this.br.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
  }
  goto(url) {
    return this.send('Page.navigate', { url });
  }
  reload() {
    return this.send('Page.reload', {});
  }
  // A click as a person makes it, on what a selector or a function finds in the page (with `arg`): waited for,
  // and an error when it can't be clicked, because it is hidden, say, or something lies over it
  async click(target, arg) {
    const find = typeof target === 'string' ? s => document.querySelector(s) : target,
      look = '(' + place + ')((' + find + ')(' + JSON.stringify(find === target ? arg : target) + '))',
      end = Date.now() + 10000;
    for (;;) {
      const at = await this.eval(look);
      if (!at.why) return this.mouse(at);
      if (Date.now() > end) throw new Error('no click: ' + target + ' ' + at.why);
      await sleep(100);
    }
  }
  // Only a sign of life for Chrome's autoplay rules: in the middle of `sel`, on whatever is there
  async touch(sel) {
    const at = await this.eval(s => {
      const b = document.querySelector(s).getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }, sel);
    await this.mouse(at);
  }
  async press(key) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
  }
  async mouse({ x, y }) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased'])
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
}

class Browser {
  static async launch(opts) {
    opts = opts || {};
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-sim-chrome-'));
    // realAutoplay: Chrome's own autoplay rules (a page nobody clicked in may not start sound), as viewers have them
    const args = [
      '--user-data-dir=' + dir,
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      opts.realAutoplay
        ? '--disable-features=PreloadMediaEngagementData,MediaEngagementBypassAutoplayPolicies'
        : '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--disable-backgrounding-occluded-windows',
      '--window-size=' + (opts.size || '1000,720'),
      '--window-position=' + (opts.pos || '40,40'),
      '--disable-search-engine-choice-screen',
      '--password-store=basic',
      '--use-mock-keychain'
    ].concat(opts.headless ? ['--headless=new'] : [], opts.args || [], ['about:blank']);
    const proc = spawn(CHROME, args, { stdio: 'ignore' });
    process.on('exit', () => proc.kill());
    // up when it has written its port there: the first start on a CI runner takes over 10 s
    const f = path.join(dir, 'DevToolsActivePort'),
      asked = Date.now();
    while (!fs.existsSync(f) || !fs.readFileSync(f, 'utf8').includes('\n')) {
      if (proc.exitCode !== null || proc.signalCode) throw new Error('Chrome ended before it was up');
      if (Date.now() - asked > 120000) throw new Error('Chrome is not up after 2 minutes');
      await sleep(100);
    }
    const [port, wsPath] = fs.readFileSync(f, 'utf8').trim().split('\n');
    const br = new Browser();
    br.proc = proc;
    br.dir = dir;
    br.port = +port;
    br.id = 0;
    br.pending = new Map();
    br.handlers = [];
    br.sessions = new Map(); // each tab's, by its targetId
    br.on(m => {
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        pageError(d.url || '?', (d.exception && d.exception.description) || d.text);
      }
      const entry = m.method === 'Log.entryAdded' && m.params.entry;
      if (entry && entry.source === 'network' && / 404 /.test(entry.text))
        br.send('Target.getTargetInfo', {}, m.sessionId).then(
          t => notFound(t.targetInfo.url, entry.url),
          () => {}
        );
      if (m.method !== 'Target.attachedToTarget' || /^chrome/.test(m.params.targetInfo.url)) return; // (its own extensions)
      br.sessions.set(m.params.targetInfo.targetId, m.params.sessionId);
      // (a tab a page opened stands still until the last one, whatever waitForDebuggerOnStart says)
      for (const [method, params] of [['Runtime.enable'], ['Log.enable'], EVERY, ['Runtime.runIfWaitingForDebugger']])
        br.send(method, params, m.params.sessionId).catch(() => {}); // (a worker has less of them)
    });
    br.ws = new WebSocket('ws://127.0.0.1:' + port + wsPath);
    await new Promise((res, rej) => {
      br.ws.onopen = res;
      br.ws.onerror = rej;
    });
    br.ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && br.pending.has(m.id)) {
        const p = br.pending.get(m.id);
        br.pending.delete(m.id);
        m.error ? p.rej(new Error(p.method + ': ' + m.error.message)) : p.res(m.result);
      } else if (m.method) br.handlers.forEach(h => h(m));
    };
    await br.send(...EVERY);
    return br;
  }
  send(method, params, sessionId) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej, method });
      this.ws.send(JSON.stringify(Object.assign({ id, method, params: params || {} }, sessionId ? { sessionId } : {})));
    });
  }
  on(h) {
    this.handlers.push(h);
  }
  // background: the tab opens behind the current one and has never been in front
  async newTab(url, background) {
    const { targetId } = await this.send('Target.createTarget', {
      url: url || 'about:blank',
      background: !!background
    });
    while (!this.sessions.has(targetId)) await sleep(10);
    const t = new Tab(this, targetId, this.sessions.get(targetId));
    await t.send('Page.enable');
    return t;
  }
  async close() {
    try {
      await this.send('Browser.close');
    } catch (e) {}
    await sleep(300);
    try {
      this.proc.kill();
    } catch (e) {}
    try {
      fs.rmSync(this.dir, { recursive: true, force: true });
    } catch (e) {}
  }
}
module.exports = { Browser, sleep };
