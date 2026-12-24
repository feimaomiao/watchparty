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
const { CHROME } = require('../toolchain');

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
  // a real click (a user gesture, as far as the page and Chrome's autoplay rules can tell)
  async realClick(sel) {
    const r = await this.eval(s => {
      const e = s ? document.querySelector(s) : document.body;
      if (!e) return null;
      const b = e.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }, sel || '');
    if (!r) return false;
    for (const type of ['mousePressed', 'mouseReleased'])
      await this.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
    return true;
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
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const t = new Tab(this, targetId, sessionId);
    await t.send('Runtime.enable');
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
