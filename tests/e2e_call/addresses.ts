// Where servers.py listens for this run, on ports nothing else has: another worktree's run has its own.
import toolchain from '../toolchain.ts';

const { freePort } = toolchain;
const app = String(freePort()),
  shells = String(freePort());
Object.assign(process.env, { WP_E2E_PORT: app, WP_E2E_SHELLS_PORT: shells }); // servers.py reads them
/** The watchparty app. */
export const BASE = 'http://127.0.0.1:' + app;
/** What sends a browser on to its stand-in room page (?u=<user>). */
export const SHELLS = 'http://127.0.0.1:' + shells;
