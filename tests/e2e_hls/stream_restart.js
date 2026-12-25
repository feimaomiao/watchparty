/* A Jellyfin stream across restarts of its encode, with the real hls.js in Chrome (2026-12-15: two
 * "back 10 s" in a row froze the room in a hole and left one viewer's picture ~8 s late).
 * Not part of run-tests.sh: needs ffmpeg and Playwright's Chrome.
 *
 *   node tests/e2e_hls/stream_restart.js          the fix: every check must pass (exit 1 if not)
 *   node tests/e2e_hls/stream_restart.js --old    hls.js on its own, plain seeks: shows the trouble
 *
 * The server stands in for Jellyfin: one encode at a time, started with its flags (-ss <piece>
 * -noaccurate_seek -copyts) on a request for a piece before the encode or over 8 ahead of it; pieces
 * of a load's earlier encodes stay on disk and are served, and each load has a folder of its own (its
 * PlaySessionId). The film has its frame number drawn in stripes, so
 * the page reads what moment the picture really shows. The room's part (room.js trueTimeLoader,
 * farSeek, atHole) is the served file itself, its page not started (tests/harness/room-page.js); room/sync/player.ts's few
 * lines round it are played by go(). */
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { chromium } = require('../toolchain.ts').playwright;
const { CHROME, WEB_DIST } = require('../toolchain.ts');

const OLD = process.argv.includes('--old');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-hls-'));
const PIECE = 3.003;
const LEN = 420;
// keyframes as that episode had them round the jumps (2702.7 s taken off), then a 10 s gap, then every 8 s
const KEYS = [171.25, 181.68, 189.06, 197.99, 202.2, 204.32, 205.95, 207.16, 209.54, 211.96, 219.88, 228.31, 238.73];
for (let t = 8; t < 170; t += 8) KEYS.push(t);
for (let t = 250; t < LEN; t += 8) KEYS.push(t);
KEYS.sort((a, b) => a - b);

const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0;
function check(name, ok, got) {
  if (!ok) bad++;
  console.log((ok ? 'ok    ' : 'FAIL  ') + name + (got === undefined ? '' : '  [' + got + ']'));
}

function makeFilm() {
  // drawn at a pixel a stripe, then enlarged: the same film, without working out every pixel of it (20 s in CI)
  const stripes = "geq=lum='if(mod(floor(N/pow(2,X)),2),235,16)':cb=128:cr=128,scale=560:64:flags=neighbor";
  // prettier-ignore
  execFileSync('ffmpeg', ['-v', 'error', '-y',
    '-f', 'lavfi', '-i', `color=s=14x2:r=24000/1001:d=${LEN},${stripes}`,
    '-f', 'lavfi', '-i', `sine=f=440:r=48000:d=${LEN}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '100000', '-keyint_min', '1', '-sc_threshold', '0', '-bf', '0',
    '-force_key_frames', KEYS.join(','), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', TMP + '/film.mp4']);
}

// -- Jellyfin's part --
let enc = null;
let ses = '';
const starts = [];
const piece = n => path.join(TMP, ses, 'p' + n + '.mp4');
async function session(name) {
  if (name === ses) return;
  await stopEncode();
  enc = null;
  ses = name;
  fs.mkdirSync(path.join(TMP, ses), { recursive: true });
}
async function stopEncode() {
  if (enc) {
    const old = enc;
    const gone = old.done || new Promise(r => old.p.once('exit', r));
    old.p.kill('SIGKILL');
    await gone;
    for (let n = newest(old.from); mine(n); n++) fs.rmSync(piece(n), { force: true }); // what it had not got to
  }
}
async function encodeFrom(n) {
  await stopEncode();
  const dir = path.join(TMP, ses);
  starts.push(ses + ':' + n);
  // prettier-ignore
  const a = ['-v', 'error', '-y', ...(n ? ['-ss', (n * PIECE).toFixed(3), '-noaccurate_seek'] : []),
    '-i', TMP + '/film.mp4', '-map', '0:0', '-map', '0:1', '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0',
    '-force_key_frames:0', 'expr:gte(t,n_forced*3)', '-g:v:0', '72', '-keyint_min:v:0', '72', '-c:a', 'copy',
    '-copyts', '-avoid_negative_ts', 'disabled', '-max_muxing_queue_size', '2048', '-f', 'hls', '-max_delay', '5000000',
    '-hls_time', '3', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-start_number', String(n),
    '-hls_segment_filename', dir + '/p%d.mp4', '-hls_playlist_type', 'vod', '-hls_list_size', '0',
    '-hls_segment_options', 'movflags=+frag_discont', dir + '/out.m3u8'];
  const me = (enc = { from: n, done: false, t: Date.now() / 1000, p: spawn('ffmpeg', a, { stdio: 'inherit' }) });
  me.p.once('exit', () => (me.done = true));
}
function mine(n) {
  try {
    return fs.statSync(piece(n)).mtimeMs / 1000 >= enc.t;
  } catch (e) {
    return false;
  }
}
// this film encodes in no time: its pieces count as written 5 a second, as that episode's were
function newest(from) {
  const upTo = from + Math.floor((Date.now() / 1000 - enc.t - 0.2) * 5);
  let n = from;
  while (n < upTo && mine(n + 1)) n++;
  return n;
}
function here(n) {
  const is = k => fs.existsSync(piece(k)) && (!mine(k) || k <= newest(enc.from));
  return is(n) && (is(n + 1) || (enc.done && !fs.existsSync(piece(n + 1))));
}
let lock = Promise.resolve();
async function getPiece(name, n) {
  const turn = lock.then(async () => {
    await session(name);
    if (here(n)) return;
    const at = enc ? newest(enc.from) : -1;
    if (!enc || n < enc.from || n - at > 8) await encodeFrom(n);
  });
  lock = turn.catch(() => {});
  await turn;
  for (let i = 0; i < 400 && name === ses; i++) {
    if (here(n)) return fs.readFileSync(piece(n));
    await sleep(25);
  }
  return null;
}
const PAGE = `<!doctype html><meta charset=utf-8><video id=v muted></video><canvas id=c width=560 height=64></canvas>
<script src=/hls.js></script><script src=/ui-base.js></script><script src=/room-page.js></script><script src=/room.js></script>
<script>
var R = window.__wpRoomApp, OLD = ${OLD}, v = document.getElementById('v'), h = null, timed = false, loads = 0, holeSince = 0;
var logs = [];
function load(t) {
  if (h) h.destroy();
  timed = false; loads++; holeSince = 0;
  var c = { startPosition: t, maxBufferLength: 60, maxMaxBufferLength: 60, backBufferLength: 90 };
  if (!OLD) c.fLoader = R.trueTimeLoader(Hls.DefaultConfig.loader);
  h = new Hls(c);
  h.on(Hls.Events.INIT_PTS_FOUND, function (_, d) { timed = true; logs.push('timed ' + (-d.initPTS / d.timescale).toFixed(3)); });
  h.on(Hls.Events.ERROR, function (_, d) { logs.push('error ' + d.details); });
  h.loadSource('/s' + loads + '/m.m3u8'); h.attachMedia(v);
}
function go(t) { // the room says: to t
  v.pause();
  if (!OLD && R.farSeek(v.buffered, v.currentTime, t, timed, true)) load(t); else v.currentTime = t;
}
setInterval(function () { // room/sync/ holeCheck
  if (OLD || !h || !v.paused || !R.atHole(v.buffered, v.currentTime)) { holeSince = 0; return; }
  if (!holeSince) holeSince = Date.now();
  else if (Date.now() - holeSince >= R.HOLE_STUCK_MS) load(v.currentTime);
}, 250);
function ranges() { return [].map.call(Array(v.buffered.length).fill(0), function (_, i) {
  return v.buffered.start(i).toFixed(2) + '..' + v.buffered.end(i).toFixed(2); }).join(' | '); }
function late() { // how far behind its own clock the picture is, s
  var x = document.getElementById('c').getContext('2d'), n = 0;
  x.drawImage(v, 0, 0, 560, 64);
  var d = x.getImageData(0, 32, 560, 1).data;
  for (var b = 0; b < 14; b++) if (d[(b * 40 + 20) * 4] > 128) n += 1 << b;
  return v.currentTime - n * 1001 / 24000;
}
</script>`;

(async () => {
  makeFilm();
  let list =
    '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:3\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="init.mp4"\n';
  for (let i = 0; i * PIECE < LEN - PIECE; i++) list += `#EXTINF:${PIECE.toFixed(6)}, nodesc\n${i}.mp4\n`;
  list += '#EXT-X-ENDLIST\n';
  const srv = http.createServer(async (q, r) => {
    const u = q.url.split('?')[0];
    const send = (b, t) => {
      if (!b) r.writeHead(404);
      else r.writeHead(200, { 'content-type': t, 'cache-control': 'no-store' });
      r.end(b || '');
    };
    if (u === '/') return send(PAGE, 'text/html');
    if (u === '/hls.js') return send(fs.readFileSync(WEB_DIST + '/hls.min.js'), 'text/javascript');
    if (u === '/ui-base.js' || u === '/room.js') return send(fs.readFileSync(WEB_DIST + u), 'text/javascript');
    if (u === '/room-page.js')
      return send(fs.readFileSync(path.join(__dirname, '../harness/room-page.js')), 'text/javascript');
    const m = /^\/(s\d+)\/(m\.m3u8|init\.mp4|(\d+)\.mp4)$/.exec(u);
    if (!m) return send(null);
    if (m[2] === 'm.m3u8') return send(list, 'application/vnd.apple.mpegurl');
    if (m[2] === 'init.mp4') {
      // Jellyfin's init is piece -1: asked for first, it starts an encode at 0
      const init = path.join(TMP, m[1], 'init.mp4');
      if (!fs.existsSync(init)) getPiece(m[1], 0);
      for (let i = 0; i < 400 && !(fs.existsSync(init) && fs.statSync(init).size); i++) await sleep(25);
      return send(fs.existsSync(init) ? fs.readFileSync(init) : null, 'video/mp4');
    }
    const b = await getPiece(m[1], +m[3]);
    await sleep(200); // a remote viewer's link
    send(b, 'video/mp4');
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ['--autoplay-policy=no-user-gesture-required']
  });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + srv.address().port + '/');

  const ready = async (what, ms) => {
    for (let i = 0; i < (ms || 12000) / 50; i++) {
      if (await page.evaluate(() => v.readyState >= 3 && !v.seeking)) return true;
      await sleep(50);
    }
    check(what + ': gets ready', false, await page.evaluate(() => v.currentTime.toFixed(2) + ' in ' + ranges()));
    return false;
  };
  // ready at t, then plays s seconds on: never late, no hole ahead, and it moves
  const plays = async (what, t, s) => {
    if (!(await ready(what))) return;
    const at = await page.evaluate(() => v.currentTime);
    check(what + ': starts where the room is', Math.abs(at - t) < 0.5, at.toFixed(2));
    await page.evaluate(() => v.play());
    let worst = 0;
    for (let i = 0; i < s * 4; i++) {
      await sleep(250);
      const l = await page.evaluate(() => late());
      if (Math.abs(l) > Math.abs(worst)) worst = l;
    }
    const e = await page.evaluate(() => {
      let n = 0; // (one behind is a piece it never needed)
      for (let i = 0; i < v.buffered.length; i++) n += v.buffered.start(i) > v.currentTime ? 1 : 0;
      return { t: v.currentTime, r: ranges(), n };
    });
    check(what + ': the picture is on time', Math.abs(worst) < 0.25, worst.toFixed(2) + ' s late');
    check(what + ': no hole ahead', e.n === 0, e.r);
    check(what + ': plays on', e.t > t + s - 2, e.t.toFixed(2));
  };

  // the incident: joined mid-movie, back 10 s, and back 10 s again before the first had settled
  await page.evaluate(() => load(206.6));
  await plays('joined at 206.6', 206.6, 2);
  await page.evaluate(() => go(198.2));
  await plays('back 10 s', 198.2, 2);
  await page.evaluate(() => go(190.3));
  await plays('back again', 190.3, 50); // past where the first encode's pieces ended
  // a place 10 s after its keyframe: the first piece doesn't reach it
  await page.evaluate(() => go(248.6));
  await plays('a long way from a keyframe', 248.6, 3);
  await page.evaluate(() => go(0));
  await plays('back to 0:00', 0, 3);
  // ahead, back to a little before where that jump began, on past where its pieces ended, and ahead again
  const end = await page.evaluate(() => v.buffered.end(v.buffered.length - 1));
  await page.evaluate(t => go(t), end + 40);
  await plays('ahead', end + 40, 3);
  await page.evaluate(t => go(t), end - 6);
  await plays('back to before that jump', end - 6, 15);
  await page.evaluate(() => go(330));
  await plays('far ahead', 330, 3);
  // a hole all the same (here cut on purpose), and the room paused in it
  if (!OLD) {
    for (
      let i = 0;
      i < 200 && (await page.evaluate(() => v.buffered.end(v.buffered.length - 1) - v.currentTime)) < 12;
      i++
    )
      await sleep(50);
    await page.evaluate(async () => {
      v.pause();
      const b = v.currentTime;
      h.stopLoad();
      h.trigger(Hls.Events.BUFFER_FLUSHING, { startOffset: b + 3, endOffset: b + 6, type: null });
      await new Promise(r => setTimeout(r, 500));
      v.currentTime = b + 3.5;
    });
    await sleep(400);
    const t = await page.evaluate(() => v.currentTime);
    check(
      'paused in a hole',
      await page.evaluate(() => R.atHole(v.buffered, v.currentTime)),
      await page.evaluate(() => ranges())
    );
    const n = await page.evaluate(() => loads);
    await sleep(2600);
    await plays('out of the hole', t, 2);
    check('out of the hole: one fresh load', (await page.evaluate(() => loads)) === n + 1);
  }
  console.log('encodes started at pieces: ' + starts.join(', '));
  console.log('hls.js: ' + (await page.evaluate(() => logs.join('; '))));
  await browser.close();
  srv.close();
  enc.p.kill('SIGKILL');
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(bad ? bad + ' FAILED' : 'all ok');
  process.exit(bad ? 1 : 0);
})().catch(e => {
  console.error(e);
  if (enc) enc.p.kill('SIGKILL');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(1);
});
