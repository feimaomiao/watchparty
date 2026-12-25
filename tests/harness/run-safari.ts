// The render-test-*.html pages in the Mac's own Safari, through its safaridriver: in real time, in a window on the
// screen that is Safari's for automation and has none of the viewer's own tabs, sign-ins or history in it.
// Usage: node tests/harness/run-safari.ts [files...]   (default: every render-test-*.html but those of NOT_HERE)
// Exit 0 = all *_OK, 1 = a failure, 2 = it couldn't run, and says what to do about it.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { everyOf, number, orNull, shape, text } from '../../web/src/shared/shape.ts';
import type { Reader } from '../../web/src/shared/shape.ts';

const DRIVER = '/usr/bin/safaridriver',
  PAGE_MS = 90000,
  BUSY_MS = 180000, // (another worktree's run: one session is all the machine has)
  AUTOMATION = "Safari's Settings > Developer > Allow remote automation";
const NOT_HERE = new Map([
  ['render-test-call-pace.html', '25 minutes of a call, which only Chrome’s virtual time makes short'],
  ['render-test-callwho.html', '4 minutes of a call, which only Chrome’s virtual time makes short'],
  ['render-test-room-home.html', '3 minutes of a homepage, which only Chrome’s virtual time makes short']
]);
function skip(why: string): never {
  console.log('SKIP Safari: ' + why);
  process.exit(2);
}
if (process.platform !== 'darwin' || !fs.existsSync(DRIVER)) skip('only on a Mac');
// (only now: these look for the packages, and build the pages)
const { default: toolchain } = await import('../toolchain.ts'),
  { serve } = await import('./serve.ts');
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

// Before anything else on each page: what nobody caught, there or in a frame or window it opens, is kept in the page
// that WebDriver looks at, but for an error that a page expects and has seen to. (Safari has no log to read it from.)
const HEAR = `<script>(function () {
  var top = window;
  try { while (top.opener || top.parent !== top) top = top.opener || top.parent; } catch (e) {}
  var all = (top.__uncaught = top.__uncaught || []);
  function hear(e, what) { setTimeout(function () { if (!e.defaultPrevented) all.push(what); }, 0); }
  // (Safari makes these anew once nothing holds them, without what a page has put in place of a method of theirs)
  window.__kept = [navigator.storage, navigator.mediaDevices];
  addEventListener('error', function (e) { if (e.message) hear(e, e.message + ' (' + e.filename + ':' + e.lineno + ')'); });
  addEventListener('unhandledrejection', function (e) { hear(e, 'rejected: ' + ((e.reason && e.reason.stack) || e.reason)); });
})();</script>`;
const HEARD = '<!doctype html><title>HEARD_OK</title><script>Promise.reject(1); throw 2</script>';

class DriverError extends Error {}
const readAnswer = shape({}, { value: (x): unknown => x }),
  readError = shape({}, { message: text, error: text }),
  readMade = shape({ sessionId: text, capabilities: shape({ browserVersion: text }, {}) }, {});
let driver: ChildProcess | null = null,
  session = '',
  base = '';
async function ask(method: string, at: string, body?: object): Promise<unknown> {
  const res = await fetch(base + at, { method, body: body && JSON.stringify(body) }),
    value = readAnswer(await res.json())?.value;
  if (res.ok) return value;
  const why = readError(value);
  throw new DriverError(why?.message || why?.error);
}
/** What `script` returns on the page, which has to be a T. */
async function look<T>(read: Reader<T>, script: string): Promise<T> {
  const got = read(await ask('POST', session + '/execute/sync', { script, args: [] }));
  if (got === undefined) throw new Error('the page says something else: ' + script);
  return got;
}
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function start(): Promise<string> {
  const port = toolchain.freePort();
  base = 'http://127.0.0.1:' + port;
  driver = spawn(DRIVER, ['-p', String(port)], { stdio: 'ignore' });
  for (let i = 0; ; i++) {
    try {
      await ask('GET', '/status');
      break;
    } catch (e) {
      if (i > 50) {
        await stop();
        skip('safaridriver doesn’t answer: ' + said(e));
      }
      await sleep(200);
    }
  }
  for (const since = Date.now(); ; await sleep(5000)) {
    try {
      const made = readMade(
        await ask('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })
      );
      if (!made) throw new Error('safaridriver began a session, and doesn’t say which');
      session = '/session/' + made.sessionId;
      return made.capabilities.browserVersion;
    } catch (e) {
      if (/remote automation/i.test(said(e))) {
        await stop();
        skip('turn on ' + AUTOMATION);
      }
      if (!/already paired|another|maximum/i.test(said(e))) throw e;
      if (Date.now() - since > BUSY_MS) {
        await stop();
        skip('busy: another run has its one session, try again later');
      }
    }
  }
}
async function stop() {
  if (session) await ask('DELETE', session).catch(() => {});
  session = '';
  driver?.kill();
  driver = null;
}

/** The page's title once it is done, and what nobody caught on it. */
async function run(url: string): Promise<{ title: string; uncaught: string[] }> {
  await ask('POST', session + '/url', { url });
  for (const since = Date.now(); ; await sleep(100)) {
    const title = await look(text, 'return document.title');
    if (/_(OK$|FAIL)/.test(title) || Date.now() - since > PAGE_MS) {
      await sleep(100); // (a rejection is told of a moment later)
      const uncaught = await look(orNull(everyOf(text)), 'return window.__uncaught');
      return { title, uncaught: uncaught ?? ['(this page isn’t listened to)'] };
    }
  }
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void stop().then(() => process.exit(1)));

const srv = await serve(undefined, { first: HEAR, pages: { 'heard.html': HEARD } });
let failed = 0;
try {
  const version = await start();
  // as large inside as the window of headless Chrome, which the pages are written for
  await ask('POST', session + '/window/rect', { width: 800, height: 600 });
  const { w, h } = await look(shape({ w: number, h: number }, {}), 'return { w: innerWidth, h: innerHeight }');
  await ask('POST', session + '/window/rect', { width: 800 + 756 - w, height: 600 + 469 - h });
  const heard = await run(srv.url + '/heard.html');
  if (heard.uncaught.length !== 2)
    throw new Error('what nobody caught on a page isn’t heard: ' + heard.uncaught.join());
  const files = process.argv.slice(2).map(f => path.basename(f));
  if (!files.length)
    files.push(
      ...fs.readdirSync(import.meta.dirname).filter(f => /^render-test-.*\.html$/.test(f) && !NOT_HERE.has(f))
    );
  for (const f of files) {
    const { title, uncaught } = await run(srv.url + '/' + f),
      ok = /_OK$/.test(title) && !uncaught.length;
    if (ok) continue;
    failed++;
    console.log(`FAIL ${f} in Safari ${version}: ${title || '(no title)'}`);
    for (const what of new Set(uncaught)) console.log('  nobody caught: ' + what);
  }
  console.log(`${failed ? 'FAIL' : 'ok  '} Safari ${version}: ${files.length - failed} of ${files.length} pages`);
  if (!process.argv[2]) for (const [f, why] of NOT_HERE) console.log(`     without ${f}: ${why}`);
} catch (e) {
  failed++;
  console.log('FAIL Safari: ' + (e instanceof DriverError ? e.message : e instanceof Error ? e.stack : String(e)));
}
await stop();
srv.close();
process.exit(failed ? 1 : 0);
