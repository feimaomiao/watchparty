// End-to-end: a subtitle picked in the party room is seen, whatever kind it is (production 2026-12-25: a streamed
// episode's SRT tracks showed nothing and said nothing. Jellyfin 12 names no file for them while its "Allow subtitle
// extraction on the fly" is off, and draws the account's last one into the picture instead).
// REAL watchparty (watchparty_server.py), the REAL throwaway Jellyfin (throwaway_jellyfin.sh) with that setting off,
// one headless Chrome. The fixture is an episode Jellyfin has to convert (AC3), its picture one flat color, with three
// tracks: SRT, ASS and PGS. Cue n is there from 10n+1 to 10n+8 s: a line of text, or a bar whose place says which n.
// What is on the picture is read from screenshots. Checks, for each kind:
//   - the right cue is drawn while it plays, after a seek, and put on while paused; Off takes it away
// and:
//   - a text subtitle left on isn't in the picture itself after a reload: Off is a clean picture, and it is only copied
//   - a file that is a while in coming says so, one that doesn't come says that, and the next pick takes it away
// Not in run-tests.sh: .github/workflows/e2e.yml runs it (~2 min). By hand, with Docker:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh
//   node tests/e2e_room/subtitles.ts
// It adds "WP Lines" (Season 01) to the throwaway's /tv, and takes it out again when done. HEADED=1 shows the
// browser, SHOTS=<dir> keeps a screenshot of each check.
const { chromium } = require('../toolchain.ts').playwright;
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { PY, CHROME, freePort } = require('../toolchain.ts');
const { JF, NAME } = require('../e2e_jellyfin/instance.ts');
const PORT = freePort(),
  WP = 'http://127.0.0.1:' + PORT;
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test';
const AUTH = 'MediaBrowser Client="wp-e2e", Device="approver", DeviceId="wp-e2e-approver", Version="1.0"';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's', ...a);
const fails = [];
const ck = (n, c, info) => {
  log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails.push(n);
};
async function until(fn, ms, step) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try {
      v = await fn();
    } catch (e) {
      v = null;
    }
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step || 250);
  }
}
async function jf(pathq, token, opt) {
  const r = await fetch(
    JF + pathq,
    Object.assign(
      {
        headers: { Authorization: AUTH + (token ? ', Token="' + token + '"' : ''), 'Content-Type': 'application/json' }
      },
      opt || {}
    )
  );
  if (!r.ok) throw new Error(pathq + ' ' + r.status);
  return r.status === 204 ? null : r.json();
}
const login = u =>
  jf('/Users/AuthenticateByName', null, { method: 'POST', body: JSON.stringify({ Username: u, Pw: PW }) }).then(
    r => r.AccessToken
  );
async function signIn(page, token, url) {
  await page.goto(url);
  // downloads alongside a stream are on by default (2026-11-14): off unless a step turns them on
  await page.evaluate(() => {
    localStorage.setItem('wp_room_sets_at', '9e15');
    /* (a room's settings seed from these) */ if (localStorage.getItem('wp_lc_stream_share') === null)
      localStorage.setItem('wp_lc_stream_share', 'off');
  });
  const code = await until(
    () =>
      page.evaluate(() => {
        const c = document.getElementById('wp-code').textContent;
        return /^\d{6}$/.test(c) ? c : null;
      }),
    20000
  );
  if (!code) throw new Error('no Quick Connect code');
  await jf('/QuickConnect/Authorize?code=' + code, token, { method: 'POST' });
  await page.waitForFunction(() => document.getElementById('wp-signin').hidden, null, { timeout: 15000 });
}

// the episode, made for the run and taken out after it (unfixture: the folder)
const SHOW = '/tv/WP Lines';
const inJellyfin = (...cmd) => execFileSync('docker', ['exec', NAME, ...cmd]);
const unfixture = () => inJellyfin('rm', '-rf', SHOW);
const CUES = 30,
  LENGTH = CUES * 10; // s
const cueAt = t => (t % 10 >= 1 && t % 10 < 8 ? Math.floor(t / 10) : null);
const cues = Array.from({ length: CUES }, (_, n) => ({ n, on: 10 * n + 1, off: 10 * n + 8 }));
const clock = s => new Date(s * 1000).toISOString().slice(11, 19);
// a cue's bar, in the 1920x1080 that both picture kinds are made for: its left edge says which
const BAR = { w: 300, h: 80, y: 720 },
  barX = n => 640 + 15 * n;
const srt = () => cues.map(c => `${c.n + 1}\n${clock(c.on)},000 --> ${clock(c.off)},000\nline ${c.n}\n`).join('\n');
const ass = () =>
  [
    '[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BorderStyle, Outline, Alignment, MarginV',
    'Style: Main,Arial,60,&H00FFFF00,&H00000000,1,0,7,0\n\n[Events]\nFormat: Layer, Start, End, Style, Text',
    ...cues.map(
      c =>
        `Dialogue: 0,${clock(c.on).slice(1)}.00,${clock(c.off).slice(1)}.00,Main,` +
        `{\\pos(${barX(c.n)},${BAR.y})\\p1}m 0 0 l ${BAR.w} 0 ${BAR.w} ${BAR.h} 0 ${BAR.h}`
    )
  ].join('\n') + '\n';
// (PGS, a Blu-ray's pictures: ffmpeg makes none, it only copies them)
function pgs() {
  const u16 = n => [n >> 8, n & 255],
    parts = [];
  const seg = (t, type, data) => {
    const h = Buffer.alloc(13);
    h.write('PG');
    h.writeUInt32BE(t * 90000, 2);
    h[10] = type;
    h.writeUInt16BE(data.length, 11);
    parts.push(h, Buffer.from(data));
  };
  const frame = [...u16(1920), ...u16(1080), 0x10];
  const line = [0, 0xc0 | (BAR.w >> 8), BAR.w & 255, 1, 0, 0]; // BAR.w of color 1, and the line's end
  const image = [...u16(BAR.w), ...u16(BAR.h), ...Array.from({ length: BAR.h }, () => line).flat()];
  const none = (t, count) => {
    seg(t, 0x16, [...frame, ...u16(count), 0, 0, 0, 0]);
    seg(t, 0x80, []);
  };
  none(0, 0); // (ffmpeg takes a file's first moment for its 0: without this every cue comes a second early)
  for (const { n, on, off } of cues) {
    const at = [...u16(barX(n)), ...u16(BAR.y)];
    seg(on, 0x16, [...frame, ...u16(2 * n + 1), 0x80, 0, 0, 1, 0, 0, 0, 0, ...at]);
    seg(on, 0x17, [1, 0, ...at, ...u16(BAR.w), ...u16(BAR.h)]);
    seg(on, 0x14, [0, 0, 1, 210, 146, 16, 255]); // color 1: yellow
    seg(on, 0x15, [0, 0, 0, 0xc0, 0, ...u16(image.length), ...image]);
    seg(on, 0x80, []);
    none(off, 2 * n + 2);
  }
  return Buffer.concat(parts);
}
function fixture() {
  for (const [name, input] of Object.entries({ 'l.srt': srt(), 'l.ass': ass(), 'l.sup': pgs() }))
    execFileSync('docker', ['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/' + name], { input });
  // (there whole or not at all, as audio_tracks.ts's)
  inJellyfin(
    'bash',
    '-euc',
    `mkdir -p "$1"
    f="$1/WP Lines - S01E01 - Lines.mkv"
    /usr/lib/jellyfin-ffmpeg/ffmpeg -nostdin -v error -y -f lavfi -i color=c=0x203060:size=640x360:rate=24 \\
      -f lavfi -i sine=f=440:sample_rate=48000 -i /tmp/l.srt -i /tmp/l.ass -i /tmp/l.sup -t ${LENGTH} \\
      -map 0:v -map 1:a -map 2 -map 3 -map 4 -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 48 \\
      -c:a ac3 -ac 6 -c:s:0 srt -c:s:1 ass -c:s:2 copy -disposition:s 0 -metadata:s:s language=eng \\
      -f matroska "$f.part"
    mv "$f.part" "$f"`,
    'fixture',
    SHOW + '/Season 01'
  );
}

const video = (p, what) => p.evaluate(k => document.querySelector('#wp-video video')?.[k], what);
let shots = 0;
/** What lies on the picture: {t, line: the text shown, ass, pgs: the cue whose bar is there, ink: anything at all}. */
async function look(p, name) {
  const t = await video(p, 'currentTime');
  const png = await p.screenshot(
    process.env.SHOTS && name ? { path: path.join(process.env.SHOTS, `${++shots}-${name}.png`) } : {}
  );
  const seen = await p.evaluate(
    async ([b64, w0, y0, h0]) => {
      const im = new Image();
      im.src = 'data:image/png;base64,' + b64;
      await im.decode();
      const box = document.getElementById('wp-video').getBoundingClientRect(),
        k = Math.min(box.width / 1920, box.height / 1080), // screen pixels to one of the film's 1920x1080
        left = box.x + (box.width - 1920 * k) / 2,
        top = box.y + (box.height - 1080 * k) / 2;
      const c = document.createElement('canvas');
      c.width = im.width;
      c.height = im.height;
      const g = c.getContext('2d');
      g.drawImage(im, 0, 0);
      const like = (d, i, [r, gr, b]) => Math.abs(d[i] - r) + Math.abs(d[i + 1] - gr) + Math.abs(d[i + 2] - b) < 60;
      const row = g.getImageData(0, Math.round(top + (y0 + h0 / 2) * k), im.width, 1).data;
      const bar = color => {
        const on = [];
        for (let x = 0; x < im.width; x++) if (like(row, 4 * x, color)) on.push(x);
        return on.length > w0 * k * 0.9 ? Math.round(((on[0] - left) / k - 640) / 15) : null;
      };
      // where bars and lines go, clear of the pop-ups and the status line
      const part = g.getImageData(left + 600 * k, top + 660 * k, 800 * k, 400 * k).data;
      let ink = 0;
      for (let i = 0; i < part.length; i += 4) if (!like(part, i, [32, 48, 96])) ink++;
      const line = document.getElementById('wp-textsubs');
      return {
        line: line.getClientRects().length ? line.textContent : '',
        ass: bar([0, 255, 255]),
        pgs: bar([236, 236, 16]),
        ink
      };
    },
    [png.toString('base64'), BAR.w, BAR.y, BAR.h]
  );
  return { t: +t.toFixed(2), ...seen };
}
const shows = (kind, s) => {
  const n = cueAt(s.t);
  return s.ink > 100 && (kind === 'text' ? s.line === 'line ' + n : s[kind] === n);
};
/** The film well inside a cue: a screenshot takes a moment. */
async function inCue(p) {
  const well = async () => {
    const t = (await video(p, 'currentTime')) % 10;
    return t > 1.5 && t < 6;
  };
  await until(well, 15000, 100);
  // (what the room says of a pause lies over the picture for a moment)
  await until(() => p.evaluate(() => !document.querySelector('.wp-notice')), 10000, 100);
  await until(well, 15000, 100);
}
const paused = (p, want, ms) =>
  until(async () => (await video(p, 'paused')) === want && (await video(p, 'readyState')) >= 3, ms || 15000, 100);
async function drawn(p, kind, name) {
  let s = null;
  const ok = await until(
    async () => {
      await inCue(p);
      s = await look(p);
      return shows(kind, s);
    },
    12000,
    300
  );
  if (process.env.SHOTS) await look(p, name.replace(/\W+/g, '-'));
  ck(name, !!ok, s);
}
async function pick(p, index) {
  await p.click('#wp-avbtn');
  await p.selectOption('#wp-sub', String(index));
  await p.click('#wp-avbtn'); // (its panel would lie over the picture)
}
const clean = async (p, name) => {
  const s = await until(async () => {
    await inCue(p);
    const x = await look(p);
    return x.ink === 0 ? x : null;
  }, 5000);
  ck(name, !!s, s || (await look(p, 'not-clean')));
};
const seekTo = (p, s) => p.evaluate(t => window.__wpRoomApp.seekRoom(t), s);
const said = p => p.evaluate(() => document.getElementById('wp-msg').textContent);

(async () => {
  fixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-lines-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ jellyfinPublicUrl: JF, jellyfinServerUrl: JF, ffmpeg: '', emotePollMin: 1440 })
  );
  const srv = spawn(
    PY,
    [path.join(ROOT, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', String(PORT)],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const srvLog = [];
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: !process.env.HEADED,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-features=HardwareMediaKeyHandling']
  });
  let ta, encoding;
  const saveEncoding = body => jf('/System/Configuration/encoding', ta, { method: 'POST', body: JSON.stringify(body) });
  try {
    await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000);
    ta = await login('wp-alice');
    encoding = await jf('/System/Configuration/encoding', ta);
    await saveEncoding({ ...encoding, EnableSubtitleExtraction: false });
    await jf('/Library/Refresh', ta, { method: 'POST' });
    const item = () =>
      jf('/Items?Recursive=true&IncludeItemTypes=Episode&Fields=MediaStreams&searchTerm=Lines', ta).then(
        r => r.Items[0]
      );
    const tracks = e => (e?.MediaStreams || []).filter(s => s.Type === 'Subtitle');
    const ep = await until(async () => (await item().then(tracks)).length === 3 && item(), 90000, 1000);
    if (!ep) throw new Error('no fixture');
    const [TEXT, ASS, PGS] = tracks(ep).map(s => s.Index);

    const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const A = await ctx.newPage();
    const streams = [];
    let offer = []; // the last one: the room asks again when Jellyfin first offers a file this browser can't play as it is
    A.on('response', async r => {
      if (/\/PlaybackInfo/.test(r.url())) offer = tracks((await r.json()).MediaSources[0]);
    });
    A.on('request', r => /\/master\.m3u8/.test(r.url()) && streams.push(r.url()));
    const seekable = () => until(async () => (await video(A, 'readyState')) >= 3, 30000);
    await signIn(A, ta, WP + '/room?item=' + ep.Id);
    await seekable();
    ck(
      'fixture: streamed, and Jellyfin names a file for the PGS track alone',
      streams.length > 0 && offer.map(s => !!s.DeliveryUrl).join() === 'false,false,true',
      offer.map(s => [s.Codec, s.DeliveryMethod])
    );
    await A.click('#wp-pp');
    await seekTo(A, 20); // (not where the account was in it)
    await pick(A, -1); // (Jellyfin's default for the account may be any of them)
    await clean(A, 'Off from the start: a clean picture');

    let at = 40;
    for (const [kind, index] of [
      ['text', TEXT],
      ['ass', ASS],
      ['pgs', PGS]
    ]) {
      await pick(A, index);
      await drawn(A, kind, kind + ': drawn while it plays');
      await seekTo(A, (at += 62));
      await until(async () => (await video(A, 'currentTime')) >= at && !(await video(A, 'seeking')), 15000);
      await drawn(A, kind, kind + ': drawn after a seek');
      await inCue(A);
      await A.click('#wp-pp');
      await paused(A, true);
      await drawn(A, kind, kind + ': stays while paused');
      await pick(A, -1);
      await clean(A, kind + ': Off takes it away');
      await pick(A, index);
      await drawn(A, kind, kind + ': put on while paused');
      await A.click('#wp-pp');
      await paused(A, false);
    }

    // a text subtitle left on: Jellyfin hears of it with the next Progress, and it is the account's from then on
    await seekTo(A, 20); // (clear of the end)
    await pick(A, TEXT);
    const kept = await until(
      async () => (await jf('/Items/' + ep.Id, ta)).MediaSources[0].DefaultSubtitleStreamIndex === TEXT,
      30000,
      1000
    );
    ck('reload: Jellyfin has the text subtitle for the account', !!kept);
    streams.length = 0;
    await A.reload();
    if (!(await paused(A, false, 8000))) await A.click('#wp-pp'); // (the room may have stopped with its only viewer away)
    await paused(A, false);
    await drawn(A, 'text', 'reload: the text subtitle is on again');
    await pick(A, -1);
    await clean(A, "reload: Off is a clean picture: it isn't in the video");
    ck(
      'reload: Jellyfin was asked for no subtitle in the picture',
      streams.length > 0 && !streams.some(u => /SubtitleStreamIndex=/i.test(u)),
      streams.map(u => /Subtitle\w+=[^&]*/gi.exec(u)?.[0] ?? 'none')
    );

    // a file that is slow, and one that fails
    const file = new RegExp(`/Subtitles/${PGS}/`);
    let letGo;
    await ctx.route(file, async r => {
      await new Promise(go => (letGo = go));
      await r.continue();
    });
    await pick(A, PGS);
    const late = await until(
      () =>
        A.evaluate(() => [...document.querySelectorAll('.wp-notice')].some(n => /subtitles ready/.test(n.textContent))),
      6000
    );
    ck('slow: the page says the subtitles are on their way', !!late);
    letGo?.();
    await drawn(A, 'pgs', 'slow: drawn once they are here');
    await ctx.unroute(file);
    await pick(A, -1);
    await ctx.route(file, r => r.fulfill({ status: 500, body: '' }));
    await pick(A, PGS);
    ck(
      'failed: the page says so',
      !!(await until(async () => /failed to load/.test(await said(A)), 5000)),
      await said(A)
    );
    await pick(A, TEXT);
    ck('failed: the next pick takes that away', !(await said(A)), await said(A));
    await drawn(A, 'text', 'failed: and is drawn');
  } catch (e) {
    ck('no exception', false, String((e && e.stack) || e).slice(0, 600));
  } finally {
    await browser.close();
    srv.kill();
    unfixture();
    if (encoding) await saveEncoding(encoding).catch(e => ck("Jellyfin's setting is back", false, String(e)));
    if (ta) await jf('/Library/Refresh', ta, { method: 'POST' }).catch(() => {});
    if (fails.length) log('server log tail:\n' + srvLog.join('').slice(-1500));
    log(fails.length ? 'FAILED: ' + fails.join('; ') : 'PASSED');
    process.exit(fails.length ? 1 : 0);
  }
})();
