// Runs a command on another commit's code, in a throwaway worktree: how a new test is shown to fail
// before its fix. It replaces `git stash`, which takes every agent's unfinished edits off the disk
// (.claude/hooks/git-guard.js refuses that).
//   node tests/on-commit.js HEAD -- python -m pytest -q tests/server/test_call.py
//   node tests/on-commit.js origin/main --with tests/server/test_new.py -- python -m pytest -q tests/server/test_new.py
//   node tests/on-commit.js HEAD~1 --with tests/web/test-room-logic.js -- node tests/web/test-room-logic.js
// --with copies a file from this checkout over the old one; `python` is the .venv's. Exits as the command does.
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const { PY, modules, chrome } = require('./toolchain');

const REPO = path.join(__dirname, '..');
const args = process.argv.slice(2);
const split = args.indexOf('--');
const command = split < 0 ? [] : args.slice(split + 1);
const [commit, ...opts] = split < 0 ? args : args.slice(0, split);
const copies = [];
for (let i = 0; i < opts.length; i += 2) {
  if (opts[i] !== '--with' || !opts[i + 1]) command.length = 0;
  else copies.push(opts[i + 1]);
}
if (!commit || !command.length) {
  console.error('usage: node tests/on-commit.js <commit> [--with <file>]... -- <command> [args]');
  process.exit(2);
}

const git = (...a) => execFileSync('git', ['-C', REPO, ...a], { stdio: ['ignore', 'ignore', 'inherit'] });
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-on-commit-'));
const tree = path.join(top, 'watchparty');
let code = 1;
try {
  git('worktree', 'add', '--detach', tree, commit);
  for (const f of copies) {
    fs.mkdirSync(path.dirname(path.join(tree, f)), { recursive: true });
    fs.copyFileSync(path.join(REPO, f), path.join(tree, f));
  }
  const env = Object.assign({}, process.env, { PY, NODE_PATH: modules() || '' });
  if (chrome()) env.CHROME = chrome();
  // the throwaway Jellyfin is this checkout's (tests/e2e_jellyfin/instance.js), not the worktree's
  if (!env.WP_SPTEST_CHECKOUT)
    env.WP_SPTEST_CHECKOUT = execFileSync('git', ['-C', REPO, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8'
    }).trim();
  const exe = { python: PY, node: process.execPath }[command[0]] || command[0];
  const got = spawnSync(exe, command.slice(1), { cwd: tree, env, stdio: 'inherit' });
  if (got.error) console.error(String(got.error.message));
  code = got.status === null ? 1 : got.status;
} finally {
  git('worktree', 'remove', '--force', tree);
  fs.rmSync(top, { recursive: true, force: true });
}
process.exitCode = code;
