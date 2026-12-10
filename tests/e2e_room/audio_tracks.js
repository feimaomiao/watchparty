// End-to-end: the sound picked in the party room is the sound heard (production 2026-11-10, room
// "Show A / Show B": Show A S2's dual-audio MKVs, Japanese first and English flagged default, played Japanese under
// "English - Default", and every pick played the track picked before it).
// REAL watchparty (watchparty_server.py on :8799) serving web/room.html, the REAL throwaway Jellyfin
// 10.11 (throwaway_jellyfin.sh) on :18096, one headless Chrome. The fixture is an episode with two
// sound tracks that are pure tones: track 1 Japanese 440 Hz (not default), track 2 English 1760 Hz
// (flagged default), like the dual-audio files. Each load's <video> goes through an AnalyserNode, so the
// tone that comes out says which track plays. Checks, for no pick and then picks 1, 2, 1:
//   - the tone heard is the track the menu shows, and a pick's tone is the pick's
// Manual, not in run-tests.sh (needs the throwaway server; ~1 min). Run on the laptop's docker:
//   WP_SPTEST_PLATFORM=linux/arm64 bash tests/e2e_syncplay/throwaway_jellyfin.sh
//   node tests/e2e_room/audio_tracks.js
// It adds "WP Tones" (Season 01) to the throwaway's /tv (WP_SPTEST_DIR, default ~/wp-sptest) with
// the laptop's ffmpeg, and takes it out again when done: the other e2e tests count the throwaway's
// episodes (localcopy.js wants exactly WP Show's five). HEADED=1 shows the browser.
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const JF = 'http://127.0.0.1:18096',
  WP = 'http://127.0.0.1:8799';
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test';
const AUTH = 'MediaBrowser Client="wp-e2e", Device="approver", DeviceId="wp-e2e-approver", Version="1.0"';
const TV = path.join(process.env.WP_SPTEST_DIR || path.join(os.homedir(), 'wp-sptest'), 'tv');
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
// the two-tone episode, made for the run and taken out after it (unfixture: the folder and a library scan)
const SHOW = path.join(TV, 'WP Tones');
function unfixture() {
  fs.rmSync(SHOW, { recursive: true, force: true });
}
function fixture() {
  const dir = path.join(SHOW, 'Season 01'),
    f = path.join(dir, 'WP Tones - S01E01 - Tones.mkv');
  if (fs.existsSync(f)) return;
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=640x360:rate=24',
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:sample_rate=48000',
    '-f',
    'lavfi',
    '-i',
    'sine=f=1760:sample_rate=48000',
    '-t',
    '120',
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-map',
    '2:a',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '48',
    '-c:a',
    'libopus',
    '-b:a',
    '64k',
    '-metadata:s:a:0',
    'language=jpn',
    '-metadata:s:a:1',
    'language=eng',
    '-disposition:a:0',
    '0',
    '-disposition:a:1',
    'default',
    f
  ]);
}

// the room's current <video>, through an analyser: which tone is louder (440 = track 1, 1760 = track 2)
const tone = p =>
  p.evaluate(async () => {
    const v = document.querySelector('#wp-video video');
    if (!v || v.paused || v.readyState < 3) return null;
    const T = (window.__tones = window.__tones || { ctx: new AudioContext(), seen: new WeakMap() });
    await T.ctx.resume();
    let an = T.seen.get(v);
    if (!an) {
      an = T.ctx.createAnalyser();
      an.fftSize = 8192;
      const src = T.ctx.createMediaElementSource(v);
      src.connect(an);
      an.connect(T.ctx.destination);
      T.seen.set(v, an);
      await new Promise(r => setTimeout(r, 1500));
    }
    const d = new Float32Array(an.frequencyBinCount);
    an.getFloatFrequencyData(d);
    const at = f => d[Math.round(f / (T.ctx.sampleRate / an.fftSize))];
    const lo = at(440),
      hi = at(1760);
    return lo > hi + 20 ? 1 : hi > lo + 20 ? 2 : 'unclear ' + lo.toFixed(0) + '/' + hi.toFixed(0);
  });
const shown = p =>
  p.evaluate(() => {
    const s = document.getElementById('wp-audio');
    return s && s.selectedOptions[0] ? +s.value : null;
  });
const how = p =>
  p.evaluate(() => {
    const v = document.querySelector('#wp-video video');
    return v ? (v.currentSrc || '').slice(0, 5) : '';
  });

(async () => {
  fixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-tones-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ jellyfinPublicUrl: JF }));
  const srv = spawn(PY, [path.join(ROOT, 'watchparty_server.py')], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, {
      WATCHPARTY_PORT: '8799',
      WATCHPARTY_CONFIG: path.join(dir, 'config.json'),
      WATCHPARTY_JELLYFIN_URL: JF,
      WATCHPARTY_NET_SAMPLER: 'off',
      WATCHPARTY_FFMPEG: 'none',
      WATCHPARTY_EMOTE_POLL_SEC: '999999'
    })
  });
  const srvLog = [];
  srv.stderr.on('data', d => srvLog.push(String(d)));
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: !process.env.HEADED,
    args: ['--autoplay-policy=no-user-gesture-required']
  });
  try {
    await until(() => fetch(WP + '/healthz').then(r => r.ok), 15000);
    const ta = await login('wp-alice');
    await jf('/Library/Refresh', ta, { method: 'POST' });
    const ep = await until(
      async () => {
        const r = await jf(
          '/Items?Recursive=true&IncludeItemTypes=Episode&Fields=MediaStreams&searchTerm=' +
            encodeURIComponent('Tones'),
          ta
        );
        const e = r.Items[0];
        return e && (e.MediaStreams || []).filter(s => s.Type === 'Audio').length === 2 ? e : null;
      },
      90000,
      1000
    );
    ck(
      'fixture: the two-tone episode, Japanese first, English flagged',
      !!ep &&
        ep.MediaStreams.filter(s => s.Type === 'Audio')
          .map(s => s.Language + (s.IsDefault ? '*' : ''))
          .join(',') === 'jpn,eng*',
      ep && ep.MediaStreams.filter(s => s.Type === 'Audio').map(s => [s.Index, s.Language, !!s.IsDefault])
    );
    if (!ep) throw new Error('no fixture');
    const audio = ep.MediaStreams.filter(s => s.Type === 'Audio').map(s => s.Index); // [jpn, eng]
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const A = await ctx.newPage();
    A.on('pageerror', e => log('pageerror', String(e).slice(0, 200)));
    await signIn(A, ta, WP + '/room?item=' + ep.Id);
    await until(
      () =>
        A.evaluate(() => {
          const v = document.querySelector('#wp-video video');
          return v && v.readyState >= 3;
        }),
      30000
    );
    await A.click('#wp-pp');
    const heard = async () =>
      until(
        async () => {
          const t = await tone(A);
          return typeof t === 'number' ? t : null;
        },
        30000,
        500
      );
    // none picked: whatever Jellyfin's default is for the account, the menu shows what plays
    const t0n = await heard(),
      m0 = await shown(A);
    ck('no pick: the menu shows the track heard', t0n != null && audio[t0n - 1] === m0, {
      heard: t0n && audio[t0n - 1],
      menu: m0,
      via: await how(A)
    });
    for (const pick of [audio[0], audio[1], audio[0]]) {
      if (await A.evaluate(() => document.getElementById('wp-avpop').hidden)) await A.click('#wp-avbtn');
      await A.selectOption('#wp-audio', String(pick));
      await sleep(1500);
      await until(
        () =>
          A.evaluate(() => {
            const v = document.querySelector('#wp-video video');
            return v && !v.paused && v.readyState >= 3;
          }),
        30000
      );
      const t = await heard(),
        m = await shown(A);
      ck(
        'pick ' + pick + ' (' + (pick === audio[0] ? 'Japanese' : 'English') + '): heard and shown',
        t != null && audio[t - 1] === pick && m === pick,
        { heard: t && audio[t - 1], menu: m, via: await how(A) }
      );
    }
  } catch (e) {
    ck('no exception', false, String((e && e.stack) || e).slice(0, 400));
  } finally {
    await browser.close();
    srv.kill();
    unfixture();
    try {
      const ta = await login('wp-alice');
      await jf('/Library/Refresh', ta, { method: 'POST' });
      const gone = await until(
        async () => (await jf('/Items?Recursive=true&IncludeItemTypes=Series&searchTerm=Tones', ta)).Items.length === 0,
        60000,
        1000
      );
      ck('the fixture is out of the throwaway again', !!gone);
    } catch (e) {
      ck('the fixture is out of the throwaway again', false, String(e));
    }
    if (fails.length) log('server log tail:\n' + srvLog.join('').slice(-1500));
    log(fails.length ? 'FAILED: ' + fails.join('; ') : 'PASSED');
    process.exit(fails.length ? 1 : 0);
  }
})();
