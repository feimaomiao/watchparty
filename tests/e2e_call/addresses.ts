import toolchain from '../toolchain.ts';

const { freePort } = toolchain;
const app = String(freePort()),
  shells = String(freePort());
Object.assign(process.env, { WP_E2E_PORT: app, WP_E2E_SHELLS_PORT: shells });
export const BASE = 'http://127.0.0.1:' + app;
export const SHELLS = 'http://127.0.0.1:' + shells;
