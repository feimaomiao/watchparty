import { execFileSync } from 'node:child_process';
import net from 'node:net';

const ask = (cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

const checkout = () =>
  process.env.WP_SPTEST_CHECKOUT || ask('git', '-C', import.meta.dirname, 'rev-parse', '--show-toplevel');

function find(): { JF: string; NAME: string } {
  const url = process.env.WP_SPTEST_URL;
  if (url) return { JF: url.replace(/\/$/, ''), NAME: 'wp-sptest' };
  const mine = 'label=wp-sptest.checkout=' + checkout();
  const NAME = ask('docker', 'ps', '--filter', mine, '--format', '{{.Names}}').split('\n')[0];
  if (!NAME) {
    console.error('this checkout has no throwaway Jellyfin up: bash tests/e2e_jellyfin/throwaway_jellyfin.sh');
    process.exit(2);
  }
  return { JF: 'http://127.0.0.1:' + (18096 + 100 * Number(/-(\d+)$/.exec(NAME)?.[1] ?? 0)), NAME };
}

export function onlyOne(port: number): void {
  const held = net.createServer();
  held.on('error', () => {
    console.error('another script is testing on this Jellyfin: wait for it, or test in a worktree of your own');
    process.exit(2);
  });
  held.listen(port, '127.0.0.1').unref();
}

export const { JF, NAME } = find();
if (import.meta.main) console.log(JF);
else if (!process.env.WP_SPTEST_URL) onlyOne(+new URL(JF).port + 10);
