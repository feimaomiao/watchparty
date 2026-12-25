// Claude Code runs this before every shell command (.claude/settings.json, PreToolUse). Several agents
// work in one checkout at once, and worktrees share one stash, so a git command that takes "everything"
// takes the others' unfinished work too. It refuses those and names what to use instead (exit 2: the
// reason goes back to the agent). Other repositories are left alone, and so is a folder it can't work
// out (a shell variable in `cd`). It imports nothing of ours: where it doesn't start, settings.json refuses every
// git command. tests/server/test_git_guard.py.
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

// Every simple command of a shell line, as words. Quotes are kept together, here-documents dropped.
function commands(line: string): string[][] {
  const text = line.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g, ' ');
  const out: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  const end = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endAll = () => {
    end();
    if (words.length) out.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === "'" || c === '"') {
      const from = i + 1;
      for (i++; i < text.length && text[i] !== c; i++) if (c === '"' && text[i] === '\\') i++;
      word = (word || '') + text.slice(from, i);
    } else if (/[;&|()\n{}`]/.test(c)) {
      endAll();
    } else if (/\s/.test(c)) end();
    else word = (word || '') + c;
  }
  endAll();
  return out;
}

// Git Bash's /c/x as Windows has it; null when the shell would still have to work it out
function folder(from: string | null, to: string): string | null {
  if (from === null || /[$*?%]/.test(to)) return null;
  if (to === '~' || to.startsWith('~/')) to = os.homedir() + to.slice(1);
  if (process.platform === 'win32') to = to.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:/');
  return path.resolve(from, to);
}

function gitDirs(dir: string): { own: string; common: string } | null {
  const ask = (what: string) =>
    execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', what], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  try {
    return { own: ask('--absolute-git-dir'), common: ask('--git-common-dir') };
  } catch {
    return null;
  }
}

const has = (args: string[], long: string, short?: string) =>
  args.some(a => a === long || (!!short && /^-[a-zA-Z]+$/.test(a) && a.slice(1).includes(short)));

// What is wrong with `git <sub> <args>`: {always} in any checkout, {shared} only in the main one.
type Wrong = { always: string } | { shared: string };
function wrong(sub: string, args: string[]): Wrong | null {
  const upto = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  if (sub === 'stash' && !/^(list|show|pop|apply|branch)$/.test(args[0] || 'push'))
    return {
      always:
        '`git stash` takes every agent’s unfinished edits off the disk, and all worktrees share one stash. ' +
        'To see how a test does on older code: node tests/on-commit.ts <commit> [--with <new test>] -- <command>'
    };
  if (
    /^(commit|merge|push|rebase|am|cherry-pick)$/.test(sub) &&
    (has(upto, '--no-verify') || (sub === 'commit' && has(upto, '', 'n')))
  )
    return { always: 'The commit hooks are not optional (AGENTS.md): fix what they report.' };
  const own = ' Work in a worktree of your own (git worktree add), or name your files one by one.';
  if (
    sub === 'add' &&
    (has(upto, '--all', 'A') || has(upto, '--update', 'u') || args.some(a => a === '.' || a === ':/'))
  )
    return { shared: 'This stages other agents’ files along with yours.' + own };
  if (sub === 'commit' && has(upto, '--all', 'a')) return { shared: 'This commits other agents’ edits.' + own };
  const drops =
    (sub === 'checkout' && (args.includes('--') || args.includes('.') || has(upto, '--force', 'f'))) ||
    (sub === 'restore' && !(has(upto, '--staged', 'S') && !has(upto, '--worktree', 'W'))) ||
    (sub === 'reset' && args.includes('--hard')) ||
    (sub === 'clean' && has(upto, '--force', 'f'));
  if (drops)
    return { shared: 'This throws away edits that may be another agent’s. Undo your own by editing them back.' + own };
  return null;
}

// A branch that shares only the first commit with main was not made from it, and would publish its whole
// history beside main's. Returns the first one that `git push <args>` would send.
function unrelated(dir: string, args: string[]): string | null {
  const ask = (...a: string[]) =>
    execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (args.includes('--delete') || args.includes('-d')) return null;
  const names = args.filter(a => !a.startsWith('-')).slice(1);
  try {
    const all = args.includes('--all') || args.includes('--mirror');
    const refs = all
      ? ask('for-each-ref', '--format=%(refname)', 'refs/heads').split('\n')
      : names.map(n => n.replace(/^\+/, '').replace(/:.*/, '')).filter(Boolean);
    const main = 'refs/remotes/origin/main';
    const first = ask('rev-list', '--max-parents=0', main);
    if (first === ask('rev-parse', main)) return null;
    return (refs.length || names.length ? refs : ['HEAD']).find(r => ask('merge-base', r, main) === first) || null;
  } catch {
    return null;
  }
}

function check(line: string, cwd: string, project: string): string | null {
  const home = gitDirs(project);
  if (!home) return null;
  let dir: string | null = cwd;
  for (const words of commands(line)) {
    let name = words.shift() ?? '';
    while (/^(\w+=.*|then|do|else|time|command|!)$/.test(name)) name = words.shift() ?? '';
    if (name === 'cd' || name === 'Set-Location' || name === 'pushd') {
      dir = folder(dir, words[0] || '~');
      continue;
    }
    if (!/^git(\.exe)?$/.test(name)) continue;
    let at = dir;
    let unhooked = false;
    let sub = words.shift() ?? '';
    for (; sub.startsWith('-'); sub = words.shift() ?? '') {
      if (sub === '-C') at = folder(at, words.shift() ?? '');
      else if (sub === '-c') unhooked = /^core\.hookspath=/i.test(words.shift() ?? '') || unhooked;
    }
    const bad = unhooked ? wrong('commit', ['--no-verify']) : wrong(sub, words);
    if ((!bad && sub !== 'push') || at === null) continue;
    const here = gitDirs(at);
    if (!here || here.common !== home.common) continue; // another repository
    if (bad && 'always' in bad) return bad.always;
    if (bad && here.own === here.common) return bad.shared;
    const old = sub === 'push' && unrelated(at, words);
    if (old)
      return (
        `${old} shares only its first commit with origin/main: a push publishes all of its history too. ` +
        'Start a branch from origin/main and cherry-pick what is still needed.'
      );
  }
  return null;
}

// What Claude Code says of the command: https://code.claude.com/docs/en/hooks
function call(input: string): { command: string; cwd: string } | null {
  let said: unknown;
  try {
    said = JSON.parse(input);
  } catch {
    return null;
  }
  const part = (x: unknown, key: string): unknown =>
    typeof x === 'object' && x !== null ? Reflect.get(x, key) : undefined;
  const command = part(part(said, 'tool_input'), 'command');
  const cwd = part(said, 'cwd');
  return typeof command === 'string' ? { command, cwd: typeof cwd === 'string' && cwd ? cwd : process.cwd() } : null;
}

let input = '';
process.stdin.on('data', d => (input += String(d)));
process.stdin.on('end', () => {
  const asked = call(input);
  const said = asked && check(asked.command, asked.cwd, path.join(import.meta.dirname, '..', '..'));
  if (said) {
    process.stderr.write(said + '\n');
    process.exitCode = 2;
  }
});
