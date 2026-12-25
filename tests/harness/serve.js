// The pages of this folder and web/dist/ on a server of their own, for the scripts here with a real mouse and keyboard:
// from loopback, not file://, so that localStorage and the page's origin are ordinary ones.
// launch(args): the browser the script was asked for, `webkit`, `firefox` or none for Chrome, which gets the args.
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
exports.BROWSER = ['webkit', 'firefox'].includes(process.argv[2]) ? process.argv[2] : 'chrome';
// Chrome's fake camera and microphone are arguments, Firefox's are settings
const FIREFOX = {
  'media.navigator.streams.fake': true,
  'media.navigator.permission.disabled': true,
  'media.autoplay.default': 0,
  'media.volume_scale': '0.0'
};
exports.launch = (args = []) =>
  exports.BROWSER === 'chrome'
    ? playwright.chromium.launch({ executablePath: toolchain.CHROME, args })
    : playwright[exports.BROWSER].launch(exports.BROWSER === 'firefox' ? { firefoxUserPrefs: FIREFOX } : {});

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
