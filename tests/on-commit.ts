import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import toolchain from './toolchain.ts';

const { PY, modules, chrome, buildWeb } = toolchain;
const REPO = path.join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const split = args.indexOf('--');
const [command, ...rest] = split < 0 ? [] : args.slice(split + 1);
const [commit, ...opts] = split < 0 ? args : args.slice(0, split);
const copies: string[] = [];
let wrong = false;
for (let i = 0; i < opts.length; i += 2) {
  const file = opts[i + 1];
  if (opts[i] !== '--with' || !file) wrong = true;
  else copies.push(file);
}
if (wrong || !commit || !command) {
  console.error('usage: node tests/on-commit.ts <commit> [--with <file>]... -- <command> [args]');
  process.exit(2);
}

const known = spawnSync('git', ['-C', REPO, 'rev-parse', '--verify', '--quiet', commit + '^{commit}']);
if (known.status) {
  console.error('no such commit: ' + commit);
  process.exit(2);
}
const git = (...a: string[]) => execFileSync('git', ['-C', REPO, ...a], { stdio: ['ignore', 'ignore', 'inherit'] });
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-on-commit-'));
const tree = path.join(top, 'watchparty');
const links: string[] = [];
let code = 1;
try {
  git('worktree', 'add', '--detach', tree, commit);
  for (const f of copies) {
    fs.mkdirSync(path.dirname(path.join(tree, f)), { recursive: true });
    fs.copyFileSync(path.join(REPO, f), path.join(tree, f));
  }
  // One link for each package: through one link for all of node_modules/, or for a @scope, npm removed this
  // checkout's packages.
  const packages = modules() ?? '';
  const seen = packages ? fs.readdirSync(packages).filter(n => !n.startsWith('.')) : [];
  const inScope = (n: string) => fs.readdirSync(path.join(packages, n)).map(p => path.join(n, p));
  for (const name of seen.flatMap(n => (n.startsWith('@') ? inScope(n) : n))) {
    const link = path.join(tree, 'node_modules', name);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.join(packages, name), link, 'junction'); // (what Windows lets anyone make)
    links.push(link);
  }
  buildWeb(tree);
  const env: NodeJS.ProcessEnv = { ...process.env, PY, NODE_PATH: packages };
  env.CHROME = chrome() ?? undefined;
  if (!env.WP_SPTEST_CHECKOUT)
    env.WP_SPTEST_CHECKOUT = execFileSync('git', ['-C', REPO, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8'
    }).trim();
  const exe = command === 'python' ? PY : command === 'node' ? process.execPath : command;
  const got = spawnSync(exe, rest, { cwd: tree, env, stdio: 'inherit' });
  if (got.error) console.error(got.error.message);
  code = got.status === null ? 1 : got.status;
} finally {
  for (const link of links) if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);
  git('worktree', 'remove', '--force', tree);
  fs.rmSync(top, { recursive: true, force: true });
}
process.exitCode = code;
