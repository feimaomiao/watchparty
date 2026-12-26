import { execFileSync, spawnSync, type SpawnSyncOptions, type StdioOptions } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type * as Playwright from 'playwright';

const REPO = path.join(import.meta.dirname, '..');

function mainCheckout(): string {
  try {
    const dir = execFileSync('git', ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return path.dirname(dir);
  } catch {
    return REPO;
  }
}

function pythonIn(root: string, platform: string): string {
  return platform === 'win32' ? path.join(root, '.venv', 'Scripts', 'python.exe') : path.join(root, '.venv/bin/python');
}

function python(env = process.env, platform: string = process.platform): string | null {
  if (env.PY) return env.PY;
  return [REPO, mainCheckout()].map(root => pythonIn(root, platform)).find(p => fs.existsSync(p)) || null;
}

// Each worktree's own: Vite and tsc find a package that the sources import only beside them.
function modules(): string | null {
  const dir = path.join(REPO, 'node_modules');
  return fs.existsSync(dir) ? dir : null;
}

function pkg(name: string): string {
  const dir = path.join(modules() || '', name);
  return need(name, modules() && fs.existsSync(dir) && dir, 'run npm ci in ' + REPO + ' (each worktree has its own)');
}

function node(script: string, args: string[], options: SpawnSyncOptions = {}): number {
  const env = { ...process.env, NODE_PATH: modules() || '' };
  const got = spawnSync(process.execPath, [script, ...args], { env, stdio: 'inherit', ...options });
  return got.status === null ? 1 : got.status;
}

function buildScript(root: string): string | undefined {
  return ['build-web.ts', 'build-web.js'].map(f => path.join(root, f)).find(f => fs.existsSync(f));
}

function buildWeb(root = REPO, args: string[] = [], stdio: StdioOptions = ['ignore', 'ignore', 'inherit']): void {
  const script = buildScript(root);
  if (!script) return;
  pkg('vite');
  if (node(script, args, { cwd: root, stdio })) throw new Error('web/dist was not built (' + script + ')');
}

let built = false;
function builtWeb(): void {
  if (built) return;
  try {
    buildWeb();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
  built = true;
}

const pageErrors = new Map<string, number>();
function pageError(url: string, text: string): void {
  if (!pageErrors.size)
    process.on('exit', () => {
      const all = [...pageErrors].map(([what, times]) => '  ' + times + ' x ' + what.split('\n')[0]);
      console.log('FAILED: errors nobody caught on the pages:\n' + all.join('\n'));
      process.exitCode = process.exitCode || 1;
    });
  if (!pageErrors.has(text)) console.log('PAGE ERROR at ' + url + ': ' + text);
  pageErrors.set(text, (pageErrors.get(text) || 0) + 1);
}

// (A window opened with '' is about:blank, and what it asks for is its opener's.)
function notFound(page: string, url: string): void {
  const { origin, pathname } = new URL(url);
  if (/\.(js|css|woff2?|wasm)$/.test(pathname) && ['null', origin].includes(URL.parse(page)?.origin ?? 'null'))
    pageError(page, 'not found: ' + url);
}

function isPlaywright(x: unknown): x is typeof Playwright {
  return typeof x === 'object' && x !== null && 'chromium' in x;
}

let watching = false;
function watched(playwright: typeof Playwright): typeof Playwright {
  if (watching) return playwright;
  watching = true;
  const listen = (browser: Playwright.Browser) => {
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await newContext(options);
      context.on('weberror', e => {
        const err: unknown = e.error();
        // (Firefox's own word on a socket that doesn't open, which Playwright hands on as an error: nothing threw)
        if (/^Firefox can.t establish a connection to the server at ws/.test(err instanceof Error ? err.message : ''))
          return;
        pageError(e.page()?.url() ?? '(a page that is gone)', String((err instanceof Error && err.stack) || err));
      });
      context.on('response', r => {
        if (r.status() === 404 && !r.request().isNavigationRequest()) notFound(r.frame().page().url(), r.url());
      });
      return context;
    };
    return browser;
  };
  for (const type of [playwright.chromium, playwright.webkit, playwright.firefox].filter(Boolean)) {
    const launch = type.launch.bind(type),
      connect = type.connect.bind(type);
    Object.assign(type, {
      launch: async (...args: Parameters<typeof launch>) => listen(await launch(...args)),
      connect: async (...args: Parameters<typeof connect>) => listen(await connect(...args))
    });
  }
  return playwright;
}

const FIREFOX = {
  'media.navigator.streams.fake': true,
  'media.navigator.permission.disabled': true,
  'media.autoplay.default': 0,
  'media.volume_scale': '0.0'
};

const COMMANDS = { tsc: ['typescript', 'bin/tsc'], eslint: ['eslint', 'bin/eslint.js'] } as const;

function chromePlaces(env: NodeJS.ProcessEnv, platform: string): string[] {
  if (platform === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  if (platform === 'win32')
    return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].flatMap(d =>
      d ? [path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []
    );
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'];
}

function chrome(env = process.env, platform: string = process.platform): string | null {
  if (env.CHROME) return env.CHROME;
  return chromePlaces(env, platform).find(p => fs.existsSync(p)) || null;
}

export class Missing extends Error {}
function need(what: string, found: string | false | null, fix: string): string {
  if (found) return found;
  throw new Missing('no ' + what + ': ' + fix);
}

const toolchain = {
  FIREFOX,
  python,
  chrome,
  modules,
  freePort,
  sweep,
  buildScript,
  buildWeb,
  notFound,
  pageError,
  get PY(): string {
    return need('.venv', python(), 'run uv sync');
  },
  get playwright(): typeof Playwright {
    const dir = pkg('playwright');
    builtWeb();
    const found: unknown = createRequire(import.meta.url)(dir);
    if (!isPlaywright(found)) throw new Error('no Playwright in ' + dir);
    return watched(found);
  },
  get WEB_DIST(): string {
    builtWeb();
    return path.join(REPO, 'web', 'dist');
  },
  get CHROME(): string {
    builtWeb();
    return need('Google Chrome', chrome(), 'install it, or set CHROME to its path');
  }
};
export default toolchain;

const LEFT =
  /^wp-(change|dl9?|e2e|early|gifsearch|hls|homeprofile|lines|pieces|probe|room|roomcolors|roomgifs|sim|sim-chrome|switch|tones|vg|weak)-[^-]+$/;
function sweep(dir = os.tmpdir(), now = Date.now()): void {
  for (const name of fs.readdirSync(dir)) {
    if (!LEFT.test(name)) continue;
    const at = path.join(dir, name);
    try {
      if (now - fs.statSync(at).mtimeMs > 3 * 3600e3) fs.rmSync(at, { recursive: true, force: true });
    } catch {} // another run's sweep was first, or the file is in use (Windows)
  }
}

function freePort(): number {
  builtWeb();
  sweep();
  const js =
    "const s = require('net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); })";
  return +execFileSync(process.execPath, ['-e', js], { encoding: 'utf8' });
}

function run(script: string, args: string[]): number {
  const writesWhatTheBuildReads = path.basename(script) === 'gen_protocol.py';
  if (!writesWhatTheBuildReads) builtWeb();
  const env: NodeJS.ProcessEnv = { ...process.env, PY: toolchain.PY, NODE_PATH: modules() || '' };
  env.CHROME = chrome() ?? undefined;
  const py = /\.py$/.test(script);
  if (py) env.PYTHONPATH = [REPO, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
  const [exe, ...first] = py ? [toolchain.PY] : [process.execPath];
  const got = spawnSync(exe, [...first, script, ...args], { env, stdio: 'inherit' });
  return got.status === null ? 1 : got.status;
}

function command(name: 'build' | keyof typeof COMMANDS, args: string[]): void {
  if (name === 'build') buildWeb(REPO, args, 'inherit');
  else process.exitCode = node(path.join(pkg(COMMANDS[name][0]), COMMANDS[name][1]), args);
}

if (import.meta.main) {
  const [, , asked, ...args] = process.argv;
  const [script, ...rest] = args;
  if (asked === 'run' && script) {
    process.exitCode = run(script, rest);
  } else if (asked === 'build' || asked === 'tsc' || asked === 'eslint') {
    try {
      command(asked, args);
    } catch (e) {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 1;
    }
  } else {
    const found = new Map(Object.entries({ python, chrome, modules })).get(asked ?? '');
    if (!found) {
      console.error(
        'usage: node tests/toolchain.ts python|chrome|modules, build [--watch], tsc|eslint [args], or run <script> [args]'
      );
      process.exit(2);
    }
    const p = found();
    if (!p) process.exit(1);
    console.log(p);
  }
}
