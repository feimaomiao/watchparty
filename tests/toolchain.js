// The one place that knows where this checkout's Python, Google Chrome and npm packages are, on macOS, Linux
// and Windows. Every script that starts one asks here; tests/server/test_toolchain.py fails on a copy.
//   const { PY, CHROME, playwright, WEB_DIST, portsFree } = require('../toolchain');
//   await portsFree(8797);      before a script starts a server there
// All of these but PY build web/dist/ first (once), so that nothing is checked on pages built earlier.
//   node tests/toolchain.js build [--watch]      makes web/dist/ (build-web.js; `npm run build`)
//   node tests/toolchain.js tsc|eslint [...]     runs that package's command
//   node tests/toolchain.js python|chrome|modules      prints the path (run-tests.sh uses it)
//   node tests/toolchain.js run <script.js|.py> [...]   runs a script kept anywhere, a scratch folder
//       included, with web/dist/ built, Playwright, the .venv's Python and PY / CHROME in place
// An error nobody caught, on any page of a browser started with `playwright` or tests/e2e_sim/cdp.js, fails the
// script, whatever it checked, and so does a script, stylesheet or font its server doesn't have: a script has nothing
// to do for it.
// PY and CHROME in the environment win.
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs'),
  path = require('path');

const REPO = path.join(__dirname, '..');

// a worktree has no .venv of its own: the main checkout's
function mainCheckout() {
  try {
    const dir = execFileSync('git', ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return path.dirname(dir);
  } catch (e) {
    return REPO;
  }
}

function pythonIn(root, platform) {
  return platform === 'win32' ? path.join(root, '.venv', 'Scripts', 'python.exe') : path.join(root, '.venv/bin/python');
}

function python(env = process.env, platform = process.platform) {
  if (env.PY) return env.PY;
  return [REPO, mainCheckout()].map(root => pythonIn(root, platform)).find(p => fs.existsSync(p)) || null;
}

// Each worktree's own: Vite and tsc find a package that the sources import only beside them.
function modules() {
  const dir = path.join(REPO, 'node_modules');
  return fs.existsSync(dir) ? dir : null;
}

// A package's own folder: one from before it was added has the others and not it
function pkg(name) {
  const dir = path.join(modules() || '', name);
  return need(name, modules() && fs.existsSync(dir) && dir, 'run npm ci in ' + REPO + ' (each worktree has its own)');
}

// Runs a Node script, wherever it is kept, that finds this checkout's packages; its exit code
function node(script, args, options) {
  const env = Object.assign({}, process.env, { NODE_PATH: modules() || '' });
  const got = spawnSync(process.execPath, [script].concat(args), Object.assign({ env, stdio: 'inherit' }, options));
  return got.status === null ? 1 : got.status;
}

// web/dist/ of this checkout, or of another one with a script that serves it (a commit from before there was
// a build serves web/ itself). Says nothing unless it fails.
function buildWeb(root = REPO, args = [], stdio = ['ignore', 'ignore', 'inherit']) {
  const script = path.join(root, 'build-web.js');
  if (!fs.existsSync(script)) return;
  pkg('vite');
  if (node(script, args, { cwd: root, stdio })) throw new Error('web/dist was not built (' + script + ')');
}

// This checkout's, once for each script, however many of the things below it takes. A script that can't have
// it ends here: thrown, it would read as a missing package, which run-realtime.js only skips.
let built = false;
function builtWeb() {
  if (built) return;
  try {
    buildWeb();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  built = true;
}

// An uncaught error on a page: printed the first time, and the script then ends with 1, however it ends
const pageErrors = new Map();
function pageError(url, text) {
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
function notFound(page, url) {
  const { origin, pathname } = new URL(url);
  if (/\.(js|css|woff2?|wasm)$/.test(pathname) && ['null', origin].includes(URL.parse(page)?.origin ?? 'null'))
    pageError(page, 'not found: ' + url);
}

// Playwright, with that listener in every context of every browser it starts (popups and workers are in one too)
let watching = false;
function watched(playwright) {
  if (watching) return playwright;
  watching = true;
  const listen = browser => {
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await newContext(options);
      context.on('weberror', e => {
        const err = e.error();
        pageError(e.page() ? e.page().url() : '(a page that is gone)', String((err && err.stack) || err));
      });
      context.on('response', r => {
        if (r.status() === 404 && !r.request().isNavigationRequest()) notFound(r.frame().page().url(), r.url());
      });
      return context;
    };
    return browser;
  };
  for (const type of [playwright.chromium, playwright.webkit, playwright.firefox].filter(Boolean))
    for (const how of ['launch', 'connect']) {
      const start = type[how].bind(type);
      type[how] = async (...args) => listen(await start(...args));
    }
  return playwright;
}

const COMMANDS = { tsc: ['typescript', 'bin/tsc'], eslint: ['eslint', 'bin/eslint.js'] };

function chromePlaces(env, platform) {
  if (platform === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  if (platform === 'win32')
    return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
      .filter(Boolean)
      .map(d => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'];
}

function chrome(env = process.env, platform = process.platform) {
  if (env.CHROME) return env.CHROME;
  return chromePlaces(env, platform).find(p => fs.existsSync(p)) || null;
}

function need(what, found, fix) {
  if (found) return found;
  throw new Error('no ' + what + ': ' + fix);
}

module.exports = {
  python,
  chrome,
  modules,
  portsFree,
  buildWeb,
  notFound,
  pageError,
  get PY() {
    return need('.venv', python(), 'run uv sync');
  },
  get playwright() {
    const dir = pkg('playwright');
    builtWeb();
    return watched(require(dir));
  },
  get WEB_DIST() {
    builtWeb();
    return path.join(REPO, 'web', 'dist');
  },
  get CHROME() {
    builtWeb();
    return need('Google Chrome', chrome(), 'install it, or set CHROME to its path');
  }
};

const listening = port =>
  new Promise(res => {
    const c = require('net').connect(port, '127.0.0.1');
    c.on('connect', () => {
      c.destroy();
      res(true);
    });
    c.on('error', () => res(false));
  });

// A server left over from an earlier run answers in place of ours, which can't bind and exits without a
// word: the checks then pass or fail on old code. Refuses to start (one just killed gets 3 s to go). An old
// web/dist/ is old code as well, so it is built first.
async function portsFree(...ports) {
  builtWeb();
  for (const port of ports) {
    const end = Date.now() + 3000;
    while (await listening(port)) {
      if (Date.now() > end) {
        console.error(`port ${port} is in use: a server left over from another run? Stop it first`);
        process.exit(2);
      }
      await new Promise(r => setTimeout(r, 200));
    }
  }
}

function run(script, args) {
  builtWeb();
  const env = Object.assign({}, process.env, { PY: module.exports.PY, NODE_PATH: modules() || '' });
  if (chrome()) env.CHROME = chrome();
  const py = /\.py$/.test(script);
  if (py) env.PYTHONPATH = [REPO, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
  const got = spawnSync(py ? env.PY : process.execPath, [script].concat(args), { env, stdio: 'inherit' });
  return got.status === null ? 1 : got.status;
}

function command(name, args) {
  if (name === 'build') buildWeb(REPO, args, 'inherit');
  else process.exitCode = node(path.join(pkg(COMMANDS[name][0]), COMMANDS[name][1]), args);
}

if (require.main === module && process.argv[2] === 'run' && process.argv[3]) {
  process.exitCode = run(process.argv[3], process.argv.slice(4));
} else if (require.main === module && ['build', 'tsc', 'eslint'].includes(process.argv[2])) {
  try {
    command(process.argv[2], process.argv.slice(3));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
} else if (require.main === module) {
  const found = { python, chrome, modules }[process.argv[2]];
  if (!found) {
    console.error(
      'usage: node tests/toolchain.js python|chrome|modules, build [--watch], tsc|eslint [args], or run <script> [args]'
    );
    process.exit(2);
  }
  const p = found();
  if (!p) process.exit(1);
  console.log(p);
}
