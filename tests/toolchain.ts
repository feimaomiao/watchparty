// The one place that knows where this checkout's Python, Google Chrome and npm packages are, on macOS, Linux
// and Windows. Every script that starts one asks here; tests/server/test_toolchain.py fails on a copy.
//   import toolchain from '../toolchain.ts';
//   const { PY, CHROME, playwright, WEB_DIST, freePort } = toolchain;
//   const PORT = freePort();     for a server the script starts
// All of these but PY build web/dist/ first (once, as it is taken from there), so that nothing is checked on pages
// built earlier.
//   node tests/toolchain.ts build [--watch]      makes web/dist/ (build-web.ts; `npm run build`)
//   node tests/toolchain.ts tsc|eslint [...]     runs that package's command
//   node tests/toolchain.ts python|chrome|modules      prints the path (run-tests.sh uses it)
//   node tests/toolchain.ts run <script.ts|.js|.py> [...]   runs a script kept anywhere, a scratch folder
//       included, with web/dist/ built, Playwright (by require('playwright'), which import doesn't find there), the
//       .venv's Python and PY / CHROME in place
// An error nobody caught, on any page of a browser started with `playwright` or tests/e2e_sim/cdp.ts, fails the
// script, whatever it checked, and so does a script, stylesheet or font its server doesn't have: a script has nothing
// to do for it.
// PY and CHROME in the environment win.
import { execFileSync, spawnSync, type SpawnSyncOptions, type StdioOptions } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type * as Playwright from 'playwright';

const REPO = path.join(import.meta.dirname, '..');
// Node's word that package.json has no "type". It can't say "module" while there are .js files here that require()
const QUIET = '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON';

// a worktree has no .venv of its own: the main checkout's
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

// A package's own folder: one from before it was added has the others and not it
function pkg(name: string): string {
  const dir = path.join(modules() || '', name);
  return need(name, modules() && fs.existsSync(dir) && dir, 'run npm ci in ' + REPO + ' (each worktree has its own)');
}

// Runs a Node script, wherever it is kept, that finds this checkout's packages; its exit code
function node(script: string, args: string[], options: SpawnSyncOptions = {}): number {
  const env = { ...process.env, NODE_PATH: modules() || '' };
  const got = spawnSync(process.execPath, [QUIET, script, ...args], { env, stdio: 'inherit', ...options });
  return got.status === null ? 1 : got.status;
}

// (an older commit's is a .js)
function buildScript(root: string): string | undefined {
  return ['build-web.ts', 'build-web.js'].map(f => path.join(root, f)).find(f => fs.existsSync(f));
}

// web/dist/ of this checkout, or of another one with a script that serves it (a commit from before there was
// a build serves web/ itself). Says nothing unless it fails.
function buildWeb(root = REPO, args: string[] = [], stdio: StdioOptions = ['ignore', 'ignore', 'inherit']): void {
  const script = buildScript(root);
  if (!script) return;
  pkg('vite');
  if (node(script, args, { cwd: root, stdio })) throw new Error('web/dist was not built (' + script + ')');
}

// This checkout's, once for each script, however many of the things below it takes. A script that can't have
// it ends here: thrown, it would read as a missing package, which run-realtime.ts only skips.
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

// An uncaught error on a page: printed the first time, and the script then ends with 1, however it ends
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

// A script, stylesheet or font of the page's own server that isn't there (404): the page goes on without it, and no
// error is thrown. (A window opened with '' is about:blank, and what it asks for is its opener's.)
function notFound(page: string, url: string): void {
  const { origin, pathname } = new URL(url);
  if (/\.(js|css|woff2?|wasm)$/.test(pathname) && ['null', origin].includes(URL.parse(page)?.origin ?? 'null'))
    pageError(page, 'not found: ' + url);
}

function isPlaywright(x: unknown): x is typeof Playwright {
  return typeof x === 'object' && x !== null && 'chromium' in x;
}

// Playwright, with that listener in every context of every browser it starts (popups and workers are in one too)
let watching = false;
function watched(playwright: typeof Playwright): typeof Playwright {
  if (watching) return playwright;
  watching = true;
  const listen = (browser: Playwright.Browser) => {
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await newContext(options);
      context.on('weberror', e => {
        const err: unknown = e.error(); // (a page can throw anything)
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

// Firefox's fake camera and microphone, sound without a click, and nothing out of the speakers: settings there, not
// arguments as Chrome's are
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

/** What this checkout or machine doesn't have. */
export class Missing extends Error {
  missing = true;
}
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
    const found: unknown = createRequire(import.meta.url)(dir); // (not imported at the top: this file has to load without)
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
export { toolchain as 'module.exports' }; // what require() gets: a script that is a .js still, or a scratch one

// What earlier runs of the end-to-end scripts left in the temp folder, films and Chrome profiles: 9 GB in a day
// once. A run is over within the hour, and its folders are there to look at for three. Only the names those scripts
// give theirs: the server has some of its own there.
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

// A port nothing listens on, from the system. A number written in a script meets the same script in another
// worktree, or a server an earlier run left behind, which then answers in place of the script's own. An old
// web/dist/ is old code as well, so it is built first.
function freePort(): number {
  builtWeb();
  sweep();
  const js =
    "const s = require('net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); })";
  return +execFileSync(process.execPath, ['-e', js], { encoding: 'utf8' });
}

function run(script: string, args: string[]): number {
  builtWeb();
  const env: NodeJS.ProcessEnv = { ...process.env, PY: toolchain.PY, NODE_PATH: modules() || '' };
  env.CHROME = chrome() ?? undefined;
  const py = /\.py$/.test(script);
  if (py) env.PYTHONPATH = [REPO, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
  const [exe, ...first] = py ? [toolchain.PY] : [process.execPath, QUIET];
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
