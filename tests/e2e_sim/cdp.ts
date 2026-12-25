// Plain Chrome (headless) driven over its raw DevTools socket, for the simulations in this folder.
// Not Playwright: it emulates focus on every page, so a background tab still reads "visible" and
// loads media, and its Chrome is started with autoplay allowed. Here a tab opened with
// newTab(url, true) really is hidden (visibilityState, and Chrome loads no <video> in it until it is
// activated), and realAutoplay leaves Chrome's own autoplay rules on.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseJson } from '../../web/src/shared/json.ts';
import { number, shape, text, type Reader, type Shaped } from '../../web/src/shared/shape.ts';
import toolchain from '../toolchain.ts';

const { notFound, pageError } = toolchain;
export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// What Chrome says that something here reads
const any: Reader<unknown> = x => x;
const readFrame = shape(
  {},
  { id: number, result: any, error: shape({ message: text }, {}), method: text, sessionId: text, params: any }
);
type Frame = Shaped<typeof readFrame>;
const readThrown = shape({ text: text }, { url: text, exception: shape({}, { description: text }) });
const readEvaluated = shape({}, { result: shape({}, { value: any }), exceptionDetails: readThrown });
const readException = shape({ exceptionDetails: readThrown }, {});
const readLogged = shape({ entry: shape({ source: text, text: text }, { url: text }) }, {});
const readTarget = shape({ targetId: text }, {});
const readInfo = shape({ targetInfo: shape({ targetId: text, url: text }, {}) }, { sessionId: text });
function must<T>(read: Reader<T>, x: unknown): T {
  const got = read(x);
  if (got === undefined) throw new Error('Chrome said something else: ' + JSON.stringify(x));
  return got;
}

const readPoint = shape({ x: number, y: number }, {});
const readWhy = shape({ why: text }, {});
// Where a person would click on an element, or why they couldn't. Runs in the page.
const place = (e: Element | null | undefined): Shaped<typeof readPoint> | Shaped<typeof readWhy> => {
  if (!e) return { why: 'is not on the page' };
  e.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  const b = e.getBoundingClientRect(),
    at = { x: b.left + b.width / 2, y: b.top + b.height / 2 },
    hit = document.elementFromPoint(at.x, at.y);
  if (!b.width || !b.height) return { why: 'is hidden' };
  if ('disabled' in e && e.disabled) return { why: 'is disabled' };
  const over = hit?.cloneNode();
  if (!e.contains(hit))
    return { why: 'is under ' + (over instanceof Element ? over.outerHTML : 'nothing: off the screen') };
  return at;
};

// every tab a script or a page opens, and every worker of one, is listened to by itself
const EVERY: [string, object] = [
  'Target.setAutoAttach',
  { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }
];

export class Tab {
  br: Browser;
  targetId: string;
  sessionId: string;
  constructor(br: Browser, targetId: string, sessionId: string) {
    this.br = br;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }
  send(method: string, params?: object): Promise<unknown> {
    return this.br.send(method, params, this.sessionId);
  }
  /** What an expression is, or a function returns, in the page: as JSON, both ways. */
  async run(expression: string): Promise<unknown> {
    const said = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const { result, exceptionDetails: thrown } = must(readEvaluated, said);
    if (thrown) throw new Error('eval: ' + (thrown.exception?.description || thrown.text));
    return result?.value;
  }
  // (what comes back is what fn says it returns: nothing looks, as with Playwright's evaluate())
  eval<A extends unknown[], R>(fn: (...args: A) => R, ...args: A): Promise<Awaited<R>>;
  eval(fn: (...args: unknown[]) => unknown, ...args: unknown[]): Promise<unknown> {
    return this.run('(' + String(fn) + ')(' + args.map(a => JSON.stringify(a)).join(',') + ')');
  }
  activate(): Promise<unknown> {
    return this.br.send('Target.activateTarget', { targetId: this.targetId });
  }
  close(): Promise<unknown> {
    return this.br.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
  }
  goto(url: string): Promise<unknown> {
    return this.send('Page.navigate', { url });
  }
  reload(): Promise<unknown> {
    return this.send('Page.reload', {});
  }
  // A click as a person makes it, on what a selector or a function finds in the page (with `arg`): waited for,
  // and an error when it can't be clicked, because it is hidden, say, or something lies over it
  async click(target: string): Promise<void>;
  async click<A>(target: (arg: A) => Element | null | undefined, arg: A): Promise<void>;
  async click(target: () => Element | null | undefined): Promise<void>;
  async click(target: string | ((arg: unknown) => unknown), arg?: unknown): Promise<void> {
    const byName = (s: string) => document.querySelector(s);
    const [find, what] = typeof target === 'string' ? [byName, target] : [target, arg],
      look = '(' + String(place) + ')((' + String(find) + ')(' + JSON.stringify(what) + '))',
      end = Date.now() + 10000;
    for (;;) {
      const at = await this.run(look),
        why = readWhy(at)?.why;
      if (why === undefined) return this.mouse(must(readPoint, at));
      if (Date.now() > end) throw new Error('no click: ' + String(target) + ' ' + why);
      await sleep(100);
    }
  }
  // Only a sign of life for Chrome's autoplay rules: in the middle of `sel`, on whatever is there
  async touch(sel: string): Promise<void> {
    const at = await this.eval(s => {
      const b = document.querySelector(s)?.getBoundingClientRect();
      return b && { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }, sel);
    if (!at) throw new Error('no touch: ' + sel + ' is not on the page');
    await this.mouse(at);
  }
  async press(key: string): Promise<void> {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
  }
  async mouse({ x, y }: { x: number; y: number }): Promise<void> {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased'])
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
}

export interface LaunchOptions {
  headless?: boolean;
  realAutoplay?: boolean;
  size?: string; // '1000,720'
  pos?: string;
  args?: string[];
}
interface Pending {
  res: (result: unknown) => void;
  rej: (e: Error) => void;
  method: string;
}
export class Browser {
  proc: ChildProcess;
  dir: string;
  port: number;
  ws: WebSocket;
  id = 0;
  pending = new Map<number, Pending>();
  handlers: ((m: Frame) => void)[] = [];
  sessions = new Map<string, string>(); // each tab's, by its targetId
  constructor(proc: ChildProcess, dir: string, port: number, ws: WebSocket) {
    this.proc = proc;
    this.dir = dir;
    this.port = port;
    this.ws = ws;
  }
  static async launch(opts: LaunchOptions = {}): Promise<Browser> {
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
    const proc = spawn(toolchain.CHROME, args, { stdio: 'ignore' });
    process.on('exit', () => proc.kill());
    // up when it has written its port there: the first start on a CI runner takes over 10 s
    const f = path.join(dir, 'DevToolsActivePort'),
      asked = Date.now();
    while (!fs.existsSync(f) || !fs.readFileSync(f, 'utf8').includes('\n')) {
      if (proc.exitCode !== null || proc.signalCode) throw new Error('Chrome ended before it was up');
      if (Date.now() - asked > 120000) throw new Error('Chrome is not up after 2 minutes');
      await sleep(100);
    }
    const [port = '', wsPath = ''] = fs.readFileSync(f, 'utf8').trim().split('\n');
    const ws = new WebSocket('ws://127.0.0.1:' + port + wsPath);
    const br = new Browser(proc, dir, +port, ws);
    br.on(m => {
      if (m.method === 'Runtime.exceptionThrown') {
        const { exceptionDetails: d } = must(readException, m.params);
        pageError(d.url || '?', d.exception?.description || d.text);
      }
      const entry = m.method === 'Log.entryAdded' && must(readLogged, m.params).entry;
      if (entry && entry.source === 'network' && entry.url && / 404 /.test(entry.text)) {
        const { url } = entry;
        br.send('Target.getTargetInfo', {}, m.sessionId).then(
          t => notFound(must(readInfo, t).targetInfo.url, url),
          () => {}
        );
      }
      if (m.method !== 'Target.attachedToTarget') return;
      const { targetInfo, sessionId = '' } = must(readInfo, m.params);
      if (/^chrome/.test(targetInfo.url)) return; // (its own extensions)
      br.sessions.set(targetInfo.targetId, sessionId);
      // (a tab a page opened stands still until the last one, whatever waitForDebuggerOnStart says)
      const first: [string, object?][] = [
        ['Runtime.enable'],
        ['Log.enable'],
        EVERY,
        ['Runtime.runIfWaitingForDebugger']
      ];
      for (const [method, params] of first) br.send(method, params, sessionId).catch(() => {}); // (a worker has less of them)
    });
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error('no socket to Chrome'));
    });
    ws.onmessage = ev => {
      const m = must(readFrame, parseJson(ev.data));
      const p = m.id && br.pending.get(m.id);
      if (m.id && p) {
        br.pending.delete(m.id);
        if (m.error) p.rej(new Error(p.method + ': ' + m.error.message));
        else p.res(m.result);
      } else if (m.method) br.handlers.forEach(h => h(m));
    };
    await br.send(...EVERY);
    return br;
  }
  send(method: string, params?: object, sessionId?: string): Promise<unknown> {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej, method });
      this.ws.send(JSON.stringify({ id, method, params: params || {}, sessionId }));
    });
  }
  on(h: (m: Frame) => void): void {
    this.handlers.push(h);
  }
  // background: the tab opens behind the current one and has never been in front
  async newTab(url?: string, background?: boolean): Promise<Tab> {
    const made = await this.send('Target.createTarget', {
      url: url || 'about:blank',
      background: !!background
    });
    const { targetId } = must(readTarget, made);
    let session: string | undefined;
    while ((session = this.sessions.get(targetId)) === undefined) await sleep(10);
    const t = new Tab(this, targetId, session);
    await t.send('Page.enable');
    return t;
  }
  async close(): Promise<void> {
    try {
      await this.send('Browser.close');
    } catch {}
    await sleep(300);
    try {
      this.proc.kill();
    } catch {}
    try {
      fs.rmSync(this.dir, { recursive: true, force: true });
    } catch {}
  }
}
