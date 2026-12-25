// Whose server and web files run: this checkout's, or WP_SIM_ROOT's (lib.ts). lib.ts imports it before what looks for
// Chrome, a Jellyfin or a build, so that missing packages are the first thing said, in one line.
import fs from 'node:fs';
import path from 'node:path';
import toolchain from '../toolchain.ts';

export const MAIN = path.join(import.meta.dirname, '..', '..');
export const ROOT = process.env.WP_SIM_ROOT || MAIN;
// (a commit from before there was a build needs no packages)
if (toolchain.buildScript(ROOT) && !fs.existsSync(path.join(ROOT, 'node_modules'))) {
  console.error('no packages to build the pages with: run npm ci in ' + ROOT);
  process.exit(1);
}
