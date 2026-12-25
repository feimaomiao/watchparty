// This checkout's own throwaway Jellyfin (throwaway_jellyfin.sh gives each one its own, up to two at once),
// so checkouts can test side by side:
//   import { JF, NAME } from '../e2e_jellyfin/instance.ts';
//   JF           its address; WP_SPTEST_URL wins (one on another host)
//   NAME         its container, for docker exec
//   node tests/e2e_jellyfin/instance.ts      prints the address (admin_login.py)
// With none up it stops the script, and never answers with another checkout's. One script at a time on each:
// two would sign each other out (one device id has one token) and share what is watched, so a second one stops.
import { execFileSync } from 'node:child_process';
import net from 'node:net';

const ask = (cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

// as throwaway_jellyfin.sh writes it on the container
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

// Held by listening on a port until the script ends, however it ends: nothing to clean up after a killed one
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
