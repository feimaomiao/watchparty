/* A Jellyfin stream across restarts of its encode, with the real hls.js in Chrome (2026-12-15: two
 * "back 10 s" in a row froze the room in a hole and left one viewer's picture ~8 s late).
 * Not part of run-tests.sh: needs ffmpeg and Playwright's Chrome.
 *
 *   node tests/e2e_hls/stream_restart.ts          the fix: every check must pass (exit 1 if not)
 *   node tests/e2e_hls/stream_restart.ts --old    hls.js on its own, plain seeks: shows the trouble
 *
 * The server stands in for Jellyfin: one encode at a time, started with its flags (-ss <piece>
 * -noaccurate_seek -copyts) on a request for a piece before the encode or over 8 ahead of it; pieces
 * of a load's earlier encodes stay on disk and are served, and each load has a folder of its own (its
 * PlaySessionId). The film has its frame number drawn in stripes, so
 * the page reads what moment the picture really shows. The room's part (room.js trueTimeLoader,
 * farSeek, atHole) is the served file itself, its page not started (tests/harness/room-page.js); room/sync/player.ts's few
 * lines round it are played by go(). */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import toolchain from '../toolchain.ts';

declare global {
  interface Window {
    /** What PAGE, below, has for the script. */
    __film: {
      v: HTMLVideoElement;
      logs: string[];
      loads: () => number;
      load: (t: number) => void;
      go: (t: number) => void;
      ranges: () => string;
      late: () => number;
      atHole: () => boolean;
      cut: (from: number, to: number) => void;
    };
  }
}
const { CHROME, WEB_DIST, playwright } = toolchain;

const OLD = process.argv.includes('--old');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-hls-'));
const PIECE = 3.003;
const LEN = 420;
// keyframes as that episode had them round the jumps (2702.7 s taken off), then a 10 s gap, then every 8 s
const KEYS = [171.25, 181.68, 189.06, 197.99, 202.2, 204.32, 205.95, 207.16, 209.54, 211.96, 219.88, 228.31, 238.73];
for (let t = 8; t < 170; t += 8) KEYS.push(t);
for (let t = 250; t < LEN; t += 8) KEYS.push(t);
KEYS.sort((a, b) => a - b);

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let bad = 0;
function check(name: string, ok: boolean, got?: string) {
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
interface Encode {
  from: number;
  done: boolean;
  t: number; // s
  p: ChildProcess;
}
let enc: Encode | null = null;
let ses = '';
process.on('exit', () => {
  enc?.p.kill('SIGKILL');
  fs.rmSync(TMP, { recursive: true, force: true });
});
const starts: string[] = [];
const piece = (n: number) => path.join(TMP, ses, 'p' + n + '.mp4');
async function session(name: string) {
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
    for (let n = newest(); mine(n); n++) fs.rmSync(piece(n), { force: true }); // what it had not got to
  }
}
async function encodeFrom(n: number) {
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
  const me: Encode = { from: n, done: false, t: Date.now() / 1000, p: spawn('ffmpeg', a, { stdio: 'inherit' }) };
  enc = me;
  me.p.once('exit', () => (me.done = true));
}
function mine(n: number): boolean {
  const written = fs.statSync(piece(n), { throwIfNoEntry: false });
  return !!enc && !!written && written.mtimeMs / 1000 >= enc.t;
}
// this film encodes in no time: its pieces count as written 5 a second, as that episode's were
function newest(): number {
  if (!enc) return -1;
  const upTo = enc.from + Math.floor((Date.now() / 1000 - enc.t - 0.2) * 5);
  let n = enc.from;
  while (n < upTo && mine(n + 1)) n++;
  return n;
}
function here(n: number): boolean {
  const is = (k: number) => fs.existsSync(piece(k)) && (!mine(k) || k <= newest());
  return is(n) && (is(n + 1) || (!!enc?.done && !fs.existsSync(piece(n + 1))));
}
let lock = Promise.resolve();
async function getPiece(name: string, n: number): Promise<Buffer | null> {
  const turn = lock.then(async () => {
    await session(name);
    if (here(n)) return;
    if (!enc || n < enc.from || n - newest() > 8) await encodeFrom(n);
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
window.__film = { v: v, logs: logs, load: load, go: go, ranges: ranges, late: late,
  loads: function () { return loads; },
  atHole: function () { return R.atHole(v.buffered, v.currentTime); },
  cut: function (from, to) { h.stopLoad(); h.trigger(Hls.Events.BUFFER_FLUSHING, { startOffset: from, endOffset: to, type: null }); } };
</script>`;

makeFilm();
let list =
  '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:3\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="init.mp4"\n';
for (let i = 0; i * PIECE < LEN - PIECE; i++) list += `#EXTINF:${PIECE.toFixed(6)}, nodesc\n${i}.mp4\n`;
list += '#EXT-X-ENDLIST\n';
async function answer(q: http.IncomingMessage, r: http.ServerResponse) {
  const [u = ''] = (q.url ?? '').split('?');
  const send = (b: Buffer | string | null, t = '') => {
    if (!b) r.writeHead(404);
    else r.writeHead(200, { 'content-type': t, 'cache-control': 'no-store' });
    r.end(b || '');
  };
  if (u === '/') return send(PAGE, 'text/html');
  if (u === '/hls.js') return send(fs.readFileSync(WEB_DIST + '/hls.min.js'), 'text/javascript');
  if (u === '/ui-base.js' || u === '/room.js') return send(fs.readFileSync(WEB_DIST + u), 'text/javascript');
  if (u === '/room-page.js')
    return send(fs.readFileSync(path.join(import.meta.dirname, '../harness/room-page.js')), 'text/javascript');
  const m = /^\/(s\d+)\/(m\.m3u8|init\.mp4|(\d+)\.mp4)$/.exec(u);
  if (!m) return send(null);
  const [, load = '', file, n] = m;
  if (file === 'm.m3u8') return send(list, 'application/vnd.apple.mpegurl');
  if (file === 'init.mp4') {
    // Jellyfin's init is piece -1: asked for first, it starts an encode at 0
    const init = path.join(TMP, load, 'init.mp4');
    if (!fs.existsSync(init)) void getPiece(load, 0);
    for (let i = 0; i < 400 && !(fs.existsSync(init) && fs.statSync(init).size); i++) await sleep(25);
    return send(fs.existsSync(init) ? fs.readFileSync(init) : null, 'video/mp4');
  }
  const b = await getPiece(load, Number(n));
  await sleep(200); // a remote viewer's link
  send(b, 'video/mp4');
}
const srv = http.createServer((q, r) => void answer(q, r));
await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
const address = srv.address();
if (!address || typeof address === 'string') throw new Error('a server with no port');
const browser = await playwright.chromium.launch({
  executablePath: CHROME,
  args: ['--autoplay-policy=no-user-gesture-required']
});
const page = await browser.newPage();
await page.goto('http://127.0.0.1:' + address.port + '/');

const ready = async (what: string) => {
  for (let i = 0; i < 12000 / 50; i++) {
    if (await page.evaluate(() => window.__film.v.readyState >= 3 && !window.__film.v.seeking)) return true;
    await sleep(50);
  }
  check(
    what + ': gets ready',
    false,
    await page.evaluate(() => window.__film.v.currentTime.toFixed(2) + ' in ' + window.__film.ranges())
  );
  return false;
};
// ready at t, then plays s seconds on: never late, no hole ahead, and it moves
const plays = async (what: string, t: number, s: number) => {
  if (!(await ready(what))) return;
  const at = await page.evaluate(() => window.__film.v.currentTime);
  check(what + ': starts where the room is', Math.abs(at - t) < 0.5, at.toFixed(2));
  await page.evaluate(() => window.__film.v.play());
  let worst = 0;
  for (let i = 0; i < s * 4; i++) {
    await sleep(250);
    const l = await page.evaluate(() => window.__film.late());
    if (Math.abs(l) > Math.abs(worst)) worst = l;
  }
  const e = await page.evaluate(() => {
    const { v, ranges } = window.__film;
    let n = 0; // (one behind is a piece it never needed)
    for (let i = 0; i < v.buffered.length; i++) n += v.buffered.start(i) > v.currentTime ? 1 : 0;
    return { t: v.currentTime, r: ranges(), n };
  });
  check(what + ': the picture is on time', Math.abs(worst) < 0.25, worst.toFixed(2) + ' s late');
  check(what + ': no hole ahead', e.n === 0, e.r);
  check(what + ': plays on', e.t > t + s - 2, e.t.toFixed(2));
};

// the incident: joined mid-movie, back 10 s, and back 10 s again before the first had settled
await page.evaluate(() => window.__film.load(206.6));
await plays('joined at 206.6', 206.6, 2);
await page.evaluate(() => window.__film.go(198.2));
await plays('back 10 s', 198.2, 2);
await page.evaluate(() => window.__film.go(190.3));
await plays('back again', 190.3, 50); // past where the first encode's pieces ended
// a place 10 s after its keyframe: the first piece doesn't reach it
await page.evaluate(() => window.__film.go(248.6));
await plays('a long way from a keyframe', 248.6, 3);
await page.evaluate(() => window.__film.go(0));
await plays('back to 0:00', 0, 3);
// ahead, back to a little before where that jump began, on past where its pieces ended, and ahead again
const buffered = () => page.evaluate(() => window.__film.v.buffered.end(window.__film.v.buffered.length - 1));
const end = await buffered();
await page.evaluate(t => window.__film.go(t), end + 40);
await plays('ahead', end + 40, 3);
await page.evaluate(t => window.__film.go(t), end - 6);
await plays('back to before that jump', end - 6, 15);
await page.evaluate(() => window.__film.go(330));
await plays('far ahead', 330, 3);
// a hole all the same (here cut on purpose), and the room paused in it
if (!OLD) {
  const now = () => page.evaluate(() => window.__film.v.currentTime);
  for (let i = 0; i < 200 && (await buffered()) - (await now()) < 12; i++) await sleep(50);
  await page.evaluate(async () => {
    const { v, cut } = window.__film;
    v.pause();
    const b = v.currentTime;
    cut(b + 3, b + 6);
    await new Promise(r => setTimeout(r, 500));
    v.currentTime = b + 3.5;
  });
  await sleep(400);
  const t = await now();
  check(
    'paused in a hole',
    await page.evaluate(() => window.__film.atHole()),
    await page.evaluate(() => window.__film.ranges())
  );
  const n = await page.evaluate(() => window.__film.loads());
  await sleep(2600);
  await plays('out of the hole', t, 2);
  check('out of the hole: one fresh load', (await page.evaluate(() => window.__film.loads())) === n + 1);
}
console.log('encodes started at pieces: ' + starts.join(', '));
console.log('hls.js: ' + (await page.evaluate(() => window.__film.logs.join('; '))));
await browser.close();
srv.close();
console.log(bad ? bad + ' FAILED' : 'all ok');
process.exit(bad ? 1 : 0);
