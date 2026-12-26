import fs from 'node:fs';
import path from 'node:path';
import toolchain from '../toolchain.ts';

export const MAIN = path.join(import.meta.dirname, '..', '..');
export const ROOT = process.env.WP_SIM_ROOT || MAIN;
if (toolchain.buildScript(ROOT) && !fs.existsSync(path.join(ROOT, 'node_modules'))) {
  console.error('no packages to build the pages with: run npm ci in ' + ROOT);
  process.exit(1);
}
