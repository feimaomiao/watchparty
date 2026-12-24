// Makes web/dist/, everything the server serves, out of web/:
//   web/src/<name>.ts or .tsx    an entry: bundled with what it imports into one classic script, <name>.js
//   web/src/<folder>/            what entries import; nothing of its own comes out
//   web/<file>                   copied byte for byte: what hasn't moved to web/src/ yet, and vendored files
// `npm run build`, or `npm run watch` to build again at every change (both through tests/toolchain.js,
// which finds Vite from a worktree too). The Dockerfile runs this file itself.
//
// No hashes in the names: a page's address stays, and web_build() (watchparty/assets.py) tells an old tab to
// reload. The code isn't minified: error reports carry stacks, and their function names have to say something.
'use strict';
const fs = require('fs'),
  path = require('path');

// Its time is when the last whole build started, which assets.web_trouble() compares. In it: the names that were
// compiled, not copied, which tests/server/test_manifest.py wants to have no other source.
const STAMP = '.built';
// what the output is made from besides web/ itself, the same list as assets.BUILD_INPUTS
const INPUTS = ['build-web.js', 'tsconfig.json', 'package-lock.json'];
// Vite 8's own default, written down so that a new Vite doesn't move it unnoticed
const BROWSERS = ['chrome111', 'edge111', 'firefox114', 'safari16.4', 'ios16.4'];

const files = dir => fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && !e.name.startsWith('.'));

// One entry -> its files (the script, and a stylesheet if it imports one), as new as the newest thing they
// are made from: the server's ETag is made of that time, so building again must not change it by itself.
async function compile(root, entry, inputsTime) {
  const { build } = require('vite');
  const { name } = path.parse(entry);
  let time = inputsTime;
  const newest = {
    name: 'newest-input',
    buildEnd() {
      for (const id of this.getModuleIds()) {
        const at = fs.statSync(id.split('?')[0], { throwIfNoEntry: false });
        if (at) time = Math.max(time, at.mtimeMs);
      }
    }
  };
  const { output } = await build({
    configFile: false,
    envDir: false, // the .env beside docker-compose.yml is the host's
    publicDir: false,
    root: path.dirname(entry),
    logLevel: 'warn',
    plugins: [newest],
    build: {
      write: false,
      minify: false,
      target: BROWSERS,
      modulePreload: false,
      cssCodeSplit: false, // a stylesheet of its own: with `true`, Vite puts it into the script
      reportCompressedSize: false,
      rolldownOptions: {
        cwd: root, // the output names its source files from here, whatever folder this runs in
        input: { [name]: entry },
        output: {
          format: 'iife',
          strict: true,
          entryFileNames: '[name].js',
          assetFileNames: a => (a.names.some(n => n.endsWith('.css')) ? name + '.css' : '[name][extname]')
        }
      }
    }
  });
  return output.map(o => ({ name: o.fileName, bytes: Buffer.from(o.type === 'chunk' ? o.code : o.source), time }));
}

// File by file, each put in place whole and only when it changed: a server running on dist/ never misses one.
function put(dist, { name, bytes, time }) {
  const to = path.join(dist, name);
  const was = fs.statSync(to, { throwIfNoEntry: false });
  if (!was || !fs.readFileSync(to).equals(bytes)) {
    const part = path.join(dist, '.' + name + '.' + process.pid);
    fs.writeFileSync(part, bytes);
    fs.utimesSync(part, time / 1000, time / 1000);
    fs.renameSync(part, to);
  } else if (Math.abs(was.mtimeMs - time) >= 1) fs.utimesSync(to, time / 1000, time / 1000);
}

async function buildWeb(root = __dirname) {
  const web = path.join(root, 'web'),
    src = path.join(web, 'src'),
    dist = path.join(web, 'dist');
  const started = Date.now();
  const entries = files(src).filter(e => /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts'));
  const inputsTime = Math.max(...INPUTS.map(f => fs.statSync(path.join(root, f)).mtimeMs));
  const compiled = (await Promise.all(entries.map(e => compile(root, path.join(src, e.name), inputsTime)))).flat();
  const out = new Map();
  for (const f of compiled) {
    if (out.has(f.name)) throw new Error('two entries of web/src/ make a ' + f.name);
    out.set(f.name, f);
  }
  for (const { name } of files(web)) {
    // (a host whose files are copied over one by one can still have the .js this .ts replaced)
    if (out.has(name)) continue;
    const from = path.join(web, name);
    out.set(name, { name, bytes: fs.readFileSync(from), time: fs.statSync(from).mtimeMs });
  }
  fs.mkdirSync(dist, { recursive: true });
  for (const f of out.values()) put(dist, f);
  for (const { name } of files(dist)) if (!out.has(name)) fs.rmSync(path.join(dist, name));
  const stamp = path.join(dist, STAMP);
  fs.writeFileSync(stamp, compiled.map(f => f.name + '\n').join(''));
  fs.utimesSync(stamp, started / 1000, started / 1000);
  console.log(`web/dist: ${out.size} files, ${entries.length} compiled, ${Date.now() - started} ms`);
}

function watch(root = __dirname) {
  let timer = null,
    busy = Promise.resolve();
  const again = () => {
    busy = busy.then(() => buildWeb(root)).catch(e => console.error(String((e && e.message) || e)));
  };
  again();
  fs.watch(path.join(root, 'web'), { recursive: true }, (what, name) => {
    if (name && /^dist([\\/]|$)/.test(name)) return;
    clearTimeout(timer);
    timer = setTimeout(again, 50); // an editor saves a file in several steps
  });
}

module.exports = { buildWeb };

if (require.main === module) {
  if (process.argv[2] === '--watch') watch();
  else
    buildWeb().catch(e => {
      console.error(String((e && e.message) || e));
      process.exitCode = 1;
    });
}
