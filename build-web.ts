// Makes web/dist/, everything the server serves, out of web/:
//   web/src/<name>.ts or .tsx    an entry: bundled with what it imports into one classic script, <name>.js
//   web/src/<folder>/            what entries import; nothing of its own comes out
//   web/src/ui-base.ts           an entry too: React and what else of npm a page has once (`onePage`), and ui-base.css
//   the packages in all of them  packages-NOTICE.txt, their licenses
//   web/<file>                   copied byte for byte: styles, pages and vendored files
//   web/<page>.html              copied too, but for <script data-inline="<name>.ts"></script>: that is
//                                web/src/inline/<name>.ts, bundled as an entry is, in the page itself (it runs before
//                                the first paint, and nothing has to be loaded for it)
// `npm run build`, or `npm run watch` to build again at every change (both through tests/toolchain.ts,
// which finds Vite from a worktree too). The Dockerfile runs this file itself.
//
// No hashes in the names: a page's address stays, and web_build() (watchparty/assets.py) tells an old tab to
// reload. The code isn't minified, but for ui-base.js, which has none of ours: error reports carry stacks, and their
// function names have to say something.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin } from 'vite';

// Written last, as JSON. `inputs`: what the output is made from, each file's path and SHA-256, which
// assets.web_trouble() compares (not file times: a copy, a checkout or `npm install` sets those as it likes).
// `compiled`: the names that were not copied.
const STAMP = '.built';
// what the output is made from besides web/ itself
const INPUTS = ['build-web.ts', 'tsconfig.json', 'package-lock.json'];
// Vite 8's own default, written down so that a new Vite doesn't move it unnoticed
const BROWSERS = ['chrome111', 'edge111', 'firefox114', 'safari16.4', 'ios16.4'];

// The script with the npm packages a page has once, and where it puts them for the others.
const UI_BASE = 'ui-base',
  UI_BASE_ON = 'window.__wpUiBase';
const NOTICE = 'packages-NOTICE.txt';

const seen = (dir: string) => fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('.'));
const files = (dir: string) => seen(dir).filter(e => e.isFile());
// every file below it, as paths from it
const tree = (dir: string): string[] =>
  seen(dir).flatMap(e => (e.isDirectory() ? tree(path.join(dir, e.name)).map(f => e.name + '/' + f) : e.name));

function hashes(root: string): Map<string, string> {
  const web = tree(path.join(root, 'web')).filter(f => !f.startsWith('dist/'));
  const sha = (f: string) =>
    createHash('sha256')
      .update(fs.readFileSync(path.join(root, f)))
      .digest('hex');
  return new Map([...INPUTS, ...web.map(f => 'web/' + f)].map(f => [f, sha(f)]));
}

// '@base-ui/react/dialog' -> '@base-ui/react'
const packageOf = (id: string) =>
  id
    .split(/[\\/]/)
    .slice(0, id[0] === '@' ? 2 : 1)
    .join('/');

// What ui-base.ts imports under a name, which is what it puts on window.
function inUiBase(root: string): Set<string> {
  const at = path.join(root, 'web/src', UI_BASE + '.ts');
  if (!fs.existsSync(at)) return new Set();
  return new Set(
    [...fs.readFileSync(at, 'utf8').matchAll(/^import \* as \w+ from '([^']+)';$/gm)].flatMap(m => m[1] ?? [])
  );
}

// Every entry but ui-base.ts finds those on window. A second copy of React on a page breaks hooks and contexts, so a
// part of one of these packages that ui-base.ts doesn't have stops the build. So does a file of one that came into the
// script anyway, by a path or as 'React' where a disk takes that for react.
function onePage(shared: ReadonlySet<string>): Plugin {
  const packages = new Set([...shared].map(packageOf));
  return {
    name: 'one-page',
    enforce: 'pre',
    resolveId(id, from, { kind }) {
      if (!packages.has(packageOf(id))) return null;
      if (!shared.has(id)) return this.error(`${id} is not in web/src/${UI_BASE}.ts: add it there`);
      // (left in the script as they are, and a browser has no require() and finds no package by its name)
      if (kind === 'require-call')
        return this.error(`${from} takes ${id} with require(): import that package in web/src/${UI_BASE}.ts`);
      if (kind !== 'import-statement')
        return this.error(`${from} takes ${id} with import(): write import ... from '${id}' at its top`);
      return { id, external: true };
    },
    buildEnd() {
      for (const id of this.getModuleIds()) {
        const [, file] = /.*[\\/]node_modules[\\/](.+)/.exec(id) || [];
        const name = file && packageOf(file).toLowerCase();
        if (!name || !packages.has(name)) continue;
        const info = this.getModuleInfo(id);
        this.error(
          `${[...(info?.importers ?? []), ...(info?.dynamicImporters ?? [])][0]} brings a second copy of ${name} (${id}): import it by its name, '${name}'`
        );
      }
    }
  };
}

function readPackage(folder: string): { name: string; version: string } {
  const said: unknown = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
  if (typeof said === 'object' && said !== null && 'name' in said && 'version' in said) {
    const { name, version } = said;
    if (typeof name === 'string' && typeof version === 'string') return { name, version };
  }
  throw new Error(`${folder} has a package.json with no name or version`);
}

// The license of every package that has code in what is served; `packages` has the folder each one is in.
function notice(packages: Iterable<string>): string {
  const said = [...packages].sort().map(dir => {
    const file = fs.readdirSync(dir).find(f => /^licen[cs]e(\.(md|txt))?$/i.test(f));
    const { name, version } = readPackage(dir);
    if (!file) throw new Error(`${name} is in what is served, and its folder has no license to send along: ${dir}`);
    const text = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim();
    return `${name} ${version}\nhttps://www.npmjs.com/package/${name}\n\n${text}\n`;
  });
  const line = '\n' + '-'.repeat(80) + '\n\n';
  return ['The scripts and stylesheets served here have code of these npm packages in them.\n', ...said].join(line);
}

// One entry -> its files (the script, and a stylesheet if it imports one), as new as the newest of our files they
// are made from. Not a package's, which are as new as the last `npm ci`: package-lock.json stands for them. Nor
// Vite's own modules (\0...), which are no files. A stylesheet is as new as our newest one: Vite puts in what it
// @imports without telling us what that was, and Tailwind makes one out of the class names in the .tsx files.
// `packages` gets the folder of each package whose code is in it, with the entry's name.
interface Made {
  name: string;
  bytes: Buffer;
  time: number;
}
interface Known {
  inputsTime: number;
  stylesTime: number;
  shared: ReadonlySet<string>;
  packages: Map<string, Set<string>>;
}
async function compile(
  root: string,
  entry: string,
  { inputsTime, stylesTime, shared, packages }: Known
): Promise<Made[]> {
  const { build } = await import('vite');
  const { name } = path.parse(entry);
  const web = path.join(root, 'web');
  let time = inputsTime;
  const has = (folder: string) => packages.set(folder, (packages.get(folder) || new Set()).add(path.basename(entry)));
  const newest: Plugin = {
    name: 'newest-input',
    buildEnd() {
      for (const id of this.getModuleIds()) {
        if (/\0/.test(id)) continue;
        const [folder] = /^.*[\\/]node_modules[\\/](@[^\\/]+[\\/])?[^\\/]+/.exec(id) || [];
        if (folder) {
          has(path.normalize(folder));
          continue;
        }
        const at = fs.statSync(id.replace(/\?.*/s, ''), { throwIfNoEntry: false });
        if (at) time = Math.max(time, at.mtimeMs);
      }
    }
  };
  const isBase = name === UI_BASE;
  // (in the stylesheet, and no module says so)
  if (isBase) has(path.dirname(createRequire(path.join(root, 'package.json')).resolve('tailwindcss/package.json')));
  const built = await build({
    configFile: false,
    envDir: false, // the .env beside docker-compose.yml is the host's
    publicDir: false,
    base: './', // a stylesheet finds its url()s beside itself: under a proxy's sub-path, and on a file:// page
    root: path.dirname(entry),
    logLevel: 'warn',
    plugins: [newest, isBase ? (await import('@tailwindcss/vite')).default() : onePage(shared)],
    build: {
      write: false,
      minify: isBase,
      cssMinify: false,
      target: BROWSERS,
      modulePreload: false,
      cssCodeSplit: false, // a stylesheet of its own: with `true`, Vite puts it into the script
      reportCompressedSize: false,
      // a file of web/ is served, however small; anything else goes by Vite's own limit
      assetsInlineLimit: file => (path.dirname(path.resolve(file)) === web ? false : undefined),
      rolldownOptions: {
        checks: { moduleLevelDirective: false }, // (React's 'use client' is for servers)
        cwd: root, // the output names its source files from here, whatever folder this runs in
        input: entry, // (its name goes for [name] below)
        output: {
          format: 'iife',
          strict: true,
          globals: id => `${UI_BASE_ON}[${JSON.stringify(id)}]`,
          entryFileNames: '[name].js',
          assetFileNames: a => (a.names.some(n => n.endsWith('.css')) ? name + '.css' : '[name][extname]')
        }
      }
    }
  });
  if (!('output' in built)) throw new Error('Vite made something else than one script of ' + entry);
  const made: Made[] = [];
  for (const o of built.output) {
    const bytes = Buffer.from(o.type === 'chunk' ? o.code : o.source);
    const sheet = o.fileName.endsWith('.css');
    if (o.type === 'chunk' || sheet) {
      made.push({ name: o.fileName, bytes, time: sheet ? Math.max(time, stylesTime) : time });
      continue;
    }
    // a font or picture that a url() names: the one in web/ is served, for every entry that uses it
    const served = path.join(web, o.fileName);
    if (fs.existsSync(served) && fs.readFileSync(served).equals(bytes)) continue;
    const from = path.relative(root, path.resolve(path.dirname(entry), o.originalFileNames[0] || o.fileName));
    throw new Error(`web/src/${path.basename(entry)} uses ${from}, which isn't served: put a copy of it in web/`);
  }
  return made;
}

// A page of web/, with its inline scripts in their places; as new as the newest of all that.
const INLINE = /<script data-inline="([\w-]+\.ts)"><\/script>/;
async function page(root: string, name: string, all: Known): Promise<Made> {
  const from = path.join(root, 'web', name);
  let time = fs.statSync(from).mtimeMs,
    html = fs.readFileSync(from, 'utf8');
  for (let at; (at = INLINE.exec(html));) {
    const [marker, file = ''] = at;
    const [script, more] = await compile(root, path.join(root, 'web/src/inline', file), all);
    if (!script || more)
      throw new Error(`web/src/inline/${file} makes a ${more?.name}, which ${name} has no place for`);
    const code = script.bytes.toString();
    if (/<\/script|<!--/i.test(code))
      throw new Error(`web/src/inline/${file} has </script or <!-- in it, and would end there in ${name}`);
    html = html.slice(0, at.index) + `<script>\n${code}</script>` + html.slice(at.index + marker.length);
    time = Math.max(time, script.time);
  }
  if (html.includes('data-inline')) throw new Error(`web/${name}: write <script data-inline="<name>.ts"></script>`);
  return { name, bytes: Buffer.from(html), time };
}

// File by file, each put in place whole: a server running on dist/ never misses one. Its ETag is a file's time
// and size, so the same bytes keep the time they have (`differs`), and other bytes always get a newer one, by the
// whole seconds (rounded up) of its Last-Modified.
function differs(dist: string, { name, bytes }: Pick<Made, 'name' | 'bytes'>): boolean {
  const to = path.join(dist, name);
  const was = fs.statSync(to, { throwIfNoEntry: false });
  return !was || !was.isFile() || !fs.readFileSync(to).equals(bytes);
}

function put(dist: string, { name, bytes, time }: Made): void {
  const to = path.join(dist, name);
  const was = fs.statSync(to, { throwIfNoEntry: false });
  if (was && Math.ceil(time / 1000) <= Math.ceil(was.mtimeMs / 1000)) time = Math.max(Date.now(), was.mtimeMs + 1000);
  const part = path.join(dist, '.' + name + '.' + process.pid);
  fs.writeFileSync(part, bytes);
  fs.utimesSync(part, time / 1000, time / 1000);
  fs.renameSync(part, to);
}

export async function buildWeb(root = import.meta.dirname): Promise<void> {
  root = fs.realpathSync.native(root); // as Vite names the files: through a link, the output named folders above it
  const web = path.join(root, 'web'),
    src = path.join(web, 'src'),
    dist = path.join(web, 'dist');
  const started = Date.now();
  process.env.NODE_ENV = 'production'; // whatever the shell says: it is compiled in, and picks React's build
  const inputs = hashes(root); // before anything is read: a file saved from here on makes this build an old one
  const lost = tree(src).find(f => !(f.includes('/') ? /\.(tsx?|css)$/ : /\.tsx?$/).test(f));
  if (lost)
    throw new Error(`web/src/${lost} would be left out: entries are .ts or .tsx, and their folders hold .css too`);
  const entries = files(src).filter(e => !e.name.endsWith('.d.ts'));
  const inputsTime = Math.max(...INPUTS.map(f => fs.statSync(path.join(root, f)).mtimeMs));
  const sheets = [...inputs.keys()].filter(f => /\.(css|tsx)$/.test(f));
  const stylesTime = Math.max(0, ...sheets.map(f => fs.statSync(path.join(root, f)).mtimeMs));
  const packages: Known['packages'] = new Map();
  const all = { inputsTime, stylesTime, shared: inUiBase(root), packages };
  const compiled = (await Promise.all(entries.map(e => compile(root, path.join(src, e.name), all)))).flat();
  const pages = files(web).filter(e => e.name.endsWith('.html'));
  const written = await Promise.all(pages.map(e => page(root, e.name, all)));
  // (onePage() knows those that ui-base.ts names; this is one that came in with them, or that two others have)
  for (const [folder, by] of packages) {
    if (by.size === 1) continue;
    const other = [...by].find(e => e !== UI_BASE + '.ts');
    const { name } = readPackage(folder);
    throw new Error(`${other} brings a second copy of ${name} (${folder}): import it in web/src/${UI_BASE}.ts`);
  }
  if (packages.size) compiled.push({ name: NOTICE, bytes: Buffer.from(notice(packages.keys())), time: inputsTime });
  const out = new Map<string, Made>();
  for (const f of compiled) {
    if (out.has(f.name)) throw new Error('two entries of web/src/ make a ' + f.name);
    out.set(f.name, f);
  }
  for (const f of written) out.set(f.name, f);
  for (const { name } of files(web)) {
    // (a host whose files are copied over one by one can still have the .js this .ts replaced)
    if (out.has(name)) continue;
    const from = path.join(web, name);
    out.set(name, { name, bytes: fs.readFileSync(from), time: fs.statSync(from).mtimeMs });
  }
  fs.mkdirSync(dist, { recursive: true });
  const stamp = (from: Map<string, string>) => {
    // eslint-disable-next-line wp/no-plain-map -- JSON has no Map, and nobody chooses these keys: they are files of ours
    const inputs = Object.fromEntries(from);
    const bytes = Buffer.from(JSON.stringify({ inputs, compiled: compiled.map(f => f.name) }, null, 1) + '\n');
    const f = { name: STAMP, bytes, time: started };
    if (differs(dist, f)) put(dist, f);
  };
  const changed = [...out.values()].filter(f => differs(dist, f));
  const gone = files(dist).filter(e => !out.has(e.name));
  // made from nothing we have, until it is whole (and with none before, it isn't built until then)
  if (changed.length + gone.length && fs.existsSync(path.join(dist, STAMP))) stamp(new Map());
  for (const f of changed) put(dist, f);
  for (const { name } of gone) fs.rmSync(path.join(dist, name));
  stamp(inputs);
  console.log(`web/dist: ${out.size} files, ${entries.length} compiled, ${Date.now() - started} ms`);
}

function watch(root = import.meta.dirname): void {
  let timer: NodeJS.Timeout | undefined,
    busy = Promise.resolve();
  const again = () => {
    busy = busy.then(() => buildWeb(root)).catch((e: unknown) => console.error(said(e)));
  };
  again();
  fs.watch(path.join(root, 'web'), { recursive: true }, (_, name) => {
    if (name && /^dist([\\/]|$)/.test(name)) return;
    clearTimeout(timer);
    timer = setTimeout(again, 50); // an editor saves a file in several steps
  });
}

const said = (e: unknown) => String((e instanceof Error && e.message) || e);
if (import.meta.main) {
  if (process.argv[2] === '--watch') watch();
  else
    buildWeb().catch((e: unknown) => {
      console.error(said(e));
      process.exitCode = 1;
    });
}
