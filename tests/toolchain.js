// The one place that knows where this checkout's Python and Google Chrome are, on macOS, Linux and
// Windows. Every script that starts either asks here; tests/server/test_toolchain.py fails on a copy.
//   const { PY, CHROME, playwright, portsFree } = require('../toolchain');
//   await portsFree(8797);      before a script starts a server there
//   node tests/toolchain.js python|chrome|modules      prints the path (run-tests.sh uses it)
//   node tests/toolchain.js run <script.js|.py> [...]   runs a script kept anywhere, a scratch folder
//       included, with Playwright, the .venv's Python and PY / CHROME in place
// PY and CHROME in the environment win.
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs'),
  os = require('os'),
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

// `npm install` too is only in the main checkout
function modules() {
  return [REPO, mainCheckout()].map(root => path.join(root, 'node_modules')).find(p => fs.existsSync(p)) || null;
}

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
  sweep,
  get PY() {
    return need('.venv', python(), 'run uv sync');
  },
  get playwright() {
    return require(path.join(need('node_modules', modules(), 'run npm install'), 'playwright'));
  },
  get CHROME() {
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

// What earlier runs of the end-to-end scripts left in the temp folder, films and Chrome profiles: 9 GB in a day
// once. A run is over within the hour, and its folders are there to look at for three. Only the names those scripts
// give theirs: the server has some of its own there.
const LEFT =
  /^wp-(change|dl9?|e2e|early|gifsearch|hls|homeprofile|pieces|probe|room|roomcolors|roomgifs|sim|sim-chrome|switch|tones|vg|weak)-[^-]+$/;
function sweep(dir = os.tmpdir(), now = Date.now()) {
  for (const name of fs.readdirSync(dir)) {
    if (!LEFT.test(name)) continue;
    const at = path.join(dir, name);
    try {
      if (now - fs.statSync(at).mtimeMs > 3 * 3600e3) fs.rmSync(at, { recursive: true, force: true });
    } catch (e) {} // another run's sweep was first, or the file is in use (Windows)
  }
}

// A server left over from an earlier run answers in place of ours, which can't bind and exits without a
// word: the checks then pass or fail on old code. Refuses to start (one just killed gets 3 s to go).
async function portsFree(...ports) {
  sweep();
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
  const env = Object.assign({}, process.env, { PY: module.exports.PY, NODE_PATH: modules() || '' });
  if (chrome()) env.CHROME = chrome();
  const py = /\.py$/.test(script);
  if (py) env.PYTHONPATH = [REPO, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
  const got = spawnSync(py ? env.PY : process.execPath, [script].concat(args), { env, stdio: 'inherit' });
  return got.status === null ? 1 : got.status;
}

if (require.main === module && process.argv[2] === 'run' && process.argv[3]) {
  process.exitCode = run(process.argv[3], process.argv.slice(4));
} else if (require.main === module) {
  const found = { python, chrome, modules }[process.argv[2]];
  if (!found) {
    console.error('usage: node tests/toolchain.js python|chrome|modules, or run <script> [args]');
    process.exit(2);
  }
  const p = found();
  if (!p) process.exit(1);
  console.log(p);
}
