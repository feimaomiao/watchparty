// From loopback, not file://, so that localStorage and the origin of a page are ordinary ones.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Browser } from 'playwright';
import toolchain, { Missing } from '../toolchain.ts';

const TYPES = new Map([
  ['.html', 'text/html'],
  ['.js', 'text/javascript'],
  ['.css', 'text/css'],
  ['.woff2', 'font/woff2']
]);
type Answer = [type: string, body: string | Buffer];

function answer(name: string, folders: readonly string[]): Answer | null {
  const size = /^(\d+)x(\d+)\.svg$/.exec(name);
  if (size)
    return ['image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg" width="${size[1]}" height="${size[2]}"></svg>`];
  const file = folders.map(dir => path.join(dir, name)).find(f => fs.existsSync(f));
  return file ? [TYPES.get(path.extname(file)) || 'application/octet-stream', fs.readFileSync(file)] : null;
}
// On a Mac Firefox wants a folder in the Library of whoever runs it, whatever its profile is, and ends where it can't have
// it: it gets a home of its own. macOS lets nobody delete the folders it makes in a home, until that rule is taken off.
function home(): { CFFIXED_USER_HOME?: string } {
  if (process.platform !== 'darwin') return {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-firefox-'));
  process.on('exit', () => {
    try {
      execFileSync('chmod', ['-RN', dir]);
      fs.rmSync(dir, { recursive: true, maxRetries: 5 });
    } catch (e) {
      console.log(`left behind: ${dir} (${e instanceof Error ? e.message : String(e)})`);
    }
  });
  return { CFFIXED_USER_HOME: dir };
}
function playwrightOrSkip(script: string) {
  try {
    return toolchain.playwright;
  } catch (e) {
    if (!(e instanceof Missing)) throw e;
    console.log(`SKIP ${script}: playwright not installed (npm install)`);
    process.exit(2);
  }
}
export function browserNamed(asked = 'chrome', script: string) {
  const playwright = playwrightOrSkip(script);
  const BROWSER = asked === 'moz-firefox' ? 'firefox' : asked;
  const TAB = BROWSER === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'; // (Safari's own: Tab goes to fields alone)
  const firefox = () => ({
    firefoxUserPrefs: toolchain.FIREFOX,
    channel: asked === 'firefox' ? undefined : asked,
    env: { ...process.env, ...home() }
  });
  const launch = (args: string[] = []): Promise<Browser> => {
    if (!['chrome', 'webkit', 'firefox'].includes(BROWSER))
      throw new Error(`no browser "${BROWSER}" here: webkit, firefox, moz-firefox, or none for Chrome`);
    if ((asked === 'webkit' || asked === 'firefox') && !fs.existsSync(playwright[asked].executablePath())) {
      console.log(`SKIP ${path.basename(process.argv[1] ?? '')} in ${asked}: npx playwright install ${asked}`);
      process.exit(2);
    }
    return BROWSER === 'chrome'
      ? playwright.chromium.launch({ executablePath: toolchain.CHROME, args })
      : BROWSER === 'firefox'
        ? playwright.firefox.launch(firefox())
        : playwright.webkit.launch();
  };
  return { BROWSER, TAB, launch };
}

export interface Server {
  url: string;
  close(): void;
}
interface Extra {
  first?: string;
  pages?: Readonly<Record<string, string>>;
}
export const serve = (slow: (path: string) => number = () => 0, { first = '', pages }: Extra = {}): Promise<Server> =>
  new Promise(done => {
    const folders = [import.meta.dirname, path.join(import.meta.dirname, '..', 'fixtures'), toolchain.WEB_DIST];
    const srv = http.createServer((q, r) => {
      const { pathname } = new URL(q.url ?? '/', 'http://x'),
        name = path.basename(pathname),
        own = pages?.[name],
        found: Answer | null = own === undefined ? answer(name, folders) : ['text/html', own];
      if (found?.[0] === 'text/html') found[1] = String(found[1]).replace(/^<!doctype html>/i, all => all + first);
      setTimeout(() => {
        if (found) r.writeHead(200, { 'content-type': found[0] });
        else r.writeHead(404);
        r.end(found?.[1]);
      }, slow(pathname));
    });
    srv.listen(0, '127.0.0.1', () => {
      const at = srv.address();
      if (!at || typeof at === 'string') throw new Error('a server with no port');
      done({
        url: 'http://127.0.0.1:' + at.port,
        close() {
          srv.closeAllConnections();
          srv.close();
        }
      });
    });
  });
