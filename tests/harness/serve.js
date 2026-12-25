// The pages of this folder and web/dist/ on a server of their own, for the scripts here with a real mouse and keyboard:
// from loopback, not file://, so that localStorage and the page's origin are ordinary ones.
// launch(args): the browser the script was asked for: `webkit`, `firefox` (Playwright's), `moz-firefox` (the one that is
// installed), or none for Chrome, which gets the args.
// serve() -> {url, close()}. slow(path): how many ms an answer waits, a picture's for one. /<w>x<h>.svg: a picture.
'use strict';
const fs = require('fs'),
  http = require('http'),
  path = require('path');
const toolchain = require('../toolchain');
const { WEB_DIST, playwright } = toolchain;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };

function answer(name) {
  const size = /^(\d+)x(\d+)\.svg$/.exec(name);
  if (size)
    return ['image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg" width="${size[1]}" height="${size[2]}"></svg>`];
  const file = [__dirname, WEB_DIST].map(dir => path.join(dir, name)).find(f => fs.existsSync(f));
  return file ? [TYPES[path.extname(file)] || 'application/octet-stream', fs.readFileSync(file)] : null;
}
const [, , first = 'chrome'] = process.argv;
const asked = first.endsWith('.html') ? 'chrome' : first; // (run-realtime.js takes files too)
exports.BROWSER = asked === 'moz-firefox' ? 'firefox' : asked;
/** The key that goes from button to button. */
exports.TAB = exports.BROWSER === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'; // (Safari's own: Tab goes to fields alone)
// Chrome's fake camera and microphone are arguments, Firefox's are settings
const FIREFOX = {
  'media.navigator.streams.fake': true,
  'media.navigator.permission.disabled': true,
  'media.autoplay.default': 0,
  'media.volume_scale': '0.0'
};
exports.launch = (args = []) => {
  const { BROWSER } = exports;
  if (!['chrome', 'webkit', 'firefox'].includes(BROWSER))
    throw new Error(`no browser "${BROWSER}" here: webkit, firefox, moz-firefox, or none for Chrome`);
  return BROWSER === 'chrome'
    ? playwright.chromium.launch({ executablePath: toolchain.CHROME, args })
    : BROWSER === 'firefox'
      ? playwright.firefox.launch({ firefoxUserPrefs: FIREFOX, channel: asked === 'firefox' ? undefined : asked })
      : playwright.webkit.launch();
};

exports.serve = (slow = () => 0) =>
  new Promise(done => {
    const srv = http.createServer((q, r) => {
      const { pathname } = new URL(q.url, 'http://x'),
        found = answer(path.basename(pathname));
      setTimeout(() => {
        r.writeHead(found ? 200 : 404, found ? { 'content-type': found[0] } : {});
        r.end(found ? found[1] : undefined);
      }, slow(pathname));
    });
    srv.listen(0, '127.0.0.1', () =>
      done({
        url: 'http://127.0.0.1:' + srv.address().port,
        close() {
          srv.closeAllConnections();
          srv.close();
        }
      })
    );
  });
