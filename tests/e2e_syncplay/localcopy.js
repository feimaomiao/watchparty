// RETIRED 2026-12-07: party copies are party rooms' only, and jellyfin-web pages never download or
// play one (see the top of web/local-copy.js), so every step below now fails by design. Kept for its
// history until the jellyfin-web-only code goes; the room's copies are tests/e2e_room/ and tests/e2e_sim/.
// End-to-end: party copies (web/local-copy.js). A viewer downloads movies ahead through the
// overlay's own UI, then plays the party from them while the other viewer streams; SyncPlay keeps
// both together. REAL jellyfin-web and REAL Jellyfin 10.11 (throwaway_jellyfin.sh: movie C is
// production-shaped — mkv, AC3 5.1 first, AAC second, subtitles — so its copy is a conversion;
// movies A/B are mp4+AAC, so their copies are the original bytes), the REAL overlay injected the
// way production's JavaScript Injector does it, the real watchparty app with partyCopies on.
// B's /System/Endpoint answers "out of network" throughout: the rewritten source must not depend
// on jellyfin-web's reachability probe (a Tailscale viewer would otherwise stream).
//   1. B downloads C (conversion) through the details-page Party copy button, its network throttled; mid-way
//      B plays C itself (a server transcode on B's device) and stops it (jellyfin-web 10.11 reports
//      /Sessions/Playing/Stopped; the server then kills that session's transcodes) — the download,
//      its own device id and play session, survives; meanwhile A is told the server's one
//      conversion slot is taken (who, what) and can start once B's is done
//   1c. (copy cache on) A downloads C from the server's cache in 8 MiB parts, stops part-way, and
//      resumes from the committed bytes of that very file; the same bytes as B's copy
//   2. B downloads A (original) in 8 MiB parts, stops part-way, resumes with a Range request,
//      and the copy is byte-identical to the server's file
//   2b. Smaller (the default quality; a test-sized cap): B's movie, over the cap, is re-encoded to it;
//      the dialog shows the size against the original; Original quality plans the original instead
//   3. the party: A streams C, B plays its copy — DirectPlay on the server, no video bytes to B,
//      pause/seek from either side, steady drift, server subtitles over the local picture
//   4. next item A: B plays that copy too
//   5. B reloads mid-party: back in the group, on its copy again
//   6. "Stream from the server anyway": B streams; delete a copy: gone from storage
//   7. a picked folder (the picker stubbed with a handle) holds a copy and plays it
//   3b. live audio: B (on its English copy of C) picks C's Japanese track -- the picture stays the
//      copy, Japanese plays live from the watchparty server in step with it, through a group seek;
//      back to English; an error mid-track recovers on a fresh ticket (twice running); and a live
//      track that fails falls back to the copy's own sound
//   8. the next episode downloads by itself: B plays E01 from its copy in the party, E02 downloads
//      without a click and plays from the copy next; E03 starts too, but the group moves on
//      before it's done, so B streams E03 and the automatic download stops; E02, watched past the
//      line (the test sets it to 50%), survives a reload just after, is still there just after the
//      group moves on and is deleted once the grace period (test: 25 s) is over; E01 (left 20 s in)
//      is kept -- and so is movie C (4), watched past the line too (marked; movies are kept by default)
//      A, streaming E01 with no copy, follows the show (wp_lc_follow_streamed)
//   8b. the show's sound: English picked in the player over E01's Japanese copy plays live and becomes
//      the show's; E02's Japanese copy then plays English live, and again after a reload
//   9. two ahead: E01 from its copy brings E03 (not E02, watched and deleted; not E04); idle with the
//      player closed: Next Up drives it (E04, not E05); the copies list grouped by series; Mark
//      watched on an episode (gone after the grace period); movies set to go after watched (A
//      goes; B, unmarked, stays); Delete all for the series, with a second click
//   10. the series page: a Party copies button naming the show's sound; its dialog lists the
//      languages the episodes have, with counts; Japanese picked there, an episode plans in it
//   11. downloading ahead while streaming (wp_lc_stream_share; test-sized thresholds): B streams E04
//      in the party with no copy; E05 downloads alongside it, paced, under a deep enough bank; a
//      group seek out of B's bank stops it at once (reported, partial copy kept); once the bank
//      holds the rest of E04 it goes on at full speed and finishes, and E05 plays from the copy
//      (this throwaway's jellyfin-web is unpatched: a 30 s bank and no abr-lite, so the pace is
//      the floor and abr-lite's side is covered by test-abr-logic.js only)
//   and the server's ntfy notices (a stub ntfy server) report the milestones above
// Manual, not in run-tests.sh (needs the throwaway server and ~6 min). Run it on the laptop's own
// docker, not server's through an ssh tunnel (through one, ffmpeg's first byte took ~550 ms and
// live-audio starts flaked, 2026-10-18), with production's ffmpeg build (build_ffmpeg.sh).
// Usage (repo root):  export WP_SPTEST_DIR=/tmp/wp-sptest WP_SPTEST_PLATFORM=linux/arm64 WP_SPTEST_SSH=local
//   bash tests/e2e_syncplay/throwaway_jellyfin.sh
//   WATCHPARTY_FFMPEG=$(bash tests/e2e_syncplay/build_ffmpeg.sh) node tests/e2e_syncplay/localcopy.js
//   (WP_E2E_COPY_CACHE=1 too: the server's copy cache on, as in production; step 1 then has A read
//   along with B's conversion instead of waiting for the slot)
//   afterwards: bash tests/e2e_syncplay/throwaway_jellyfin.sh down
// A wait that times out logs a "diag" line (both pages, the group, the sessions). WP_E2E_DIAG=<dir>
// adds each page's console in that dir, and stacks in the diag line.
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const { execSync } = require('child_process');
const net = require('net');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const JF = 'http://127.0.0.1:18096',
  WP = 'http://127.0.0.1:8797';
const CACHE = process.env.WP_E2E_COPY_CACHE === '1'; // the server's copy cache on (passed on to servers.py)
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's', ...a);
const fails = [];
const pageErrors = new Map();
// What a page does on the way to a stuck group, read back at a timeout (diagDump): the <video>'s
// events and the router's views, with the page's clock, in a ring. WP_E2E_DIAG=<dir> saves each
// page's whole console there, and adds the stacks of what jellyfin-web calls (history, pause/load,
// its playback and SyncPlay requests), which means wrapping those for the page.
const DIAG = process.env.WP_E2E_DIAG || '';
const diagPages = {};
let diagLeft = 3,
  diagAuth = '';
function diagInit(wrap) {
  const d = (window.__wpDiag = []);
  const note = (k, x) => {
    d.push([Date.now(), k, x]);
    if (d.length > 600) d.shift();
  };
  const stack = () =>
    (new Error().stack || '')
      .split('\n')
      .slice(2, 9)
      .map(s =>
        s
          .trim()
          .replace(/^at /, '')
          .replace(/https?:\/\/[^/]+\/web\//, '')
          .replace(/\?[^:]*/, '')
      )
      .join(' < ');
  const vid = e => ({
    t: +e.currentTime.toFixed(3),
    rs: e.readyState,
    paused: e.paused,
    err: e.error ? e.error.code + ' ' + e.error.message : undefined
  });
  [
    'loadstart',
    'loadedmetadata',
    'canplay',
    'play',
    'playing',
    'pause',
    'waiting',
    'stalled',
    'seeking',
    'seeked',
    'emptied',
    'abort',
    'error',
    'ended'
  ].forEach(n =>
    document.addEventListener(
      n,
      e => {
        if (e.target && e.target.tagName === 'VIDEO') note('video ' + n, vid(e.target));
      },
      true
    )
  );
  ['viewbeforeshow', 'viewshow', 'viewbeforehide', 'viewhide'].forEach(n =>
    document.addEventListener(
      n,
      e =>
        note(
          n,
          ((e.target.getAttribute && e.target.getAttribute('data-url')) || e.target.className || '').slice(0, 70)
        ),
      true
    )
  );
  window.addEventListener('hashchange', () => note('hashchange', location.hash.slice(0, 70)));
  window.addEventListener('popstate', () => note('popstate', location.hash.slice(0, 70)));
  if (!wrap) return;
  ['pushState', 'replaceState', 'back', 'forward', 'go'].forEach(n => {
    const f = history[n];
    history[n] = function (a, b, u) {
      note('history.' + n, { u: u && String(u).slice(0, 70), st: stack() });
      return f.apply(this, arguments);
    };
  });
  ['pause', 'load'].forEach(n => {
    const f = HTMLMediaElement.prototype[n];
    HTMLMediaElement.prototype[n] = function () {
      if (this.tagName === 'VIDEO') note('video.' + n + '()', { st: stack() });
      return f.apply(this, arguments);
    };
  });
  const fetch0 = window.fetch;
  window.fetch = function (u, o) {
    const s = String((u && u.url) || u);
    if (
      /Sessions\/Playing|ActiveEncodings/i.test(s) ||
      /\/SyncPlay\/(?!Ping|List)/i.test(s) ||
      /PlaybackInfo/.test(s)
    ) {
      note('fetch', { u: s.replace(/^https?:\/\/[^/]+/, '').slice(0, 90), st: stack() });
      if (/Playing\/Stopped/.test(s) || /\/SyncPlay\/(Ready|Buffering)/.test(s))
        note('body', String(o && o.body).slice(0, 260));
    }
    return fetch0.apply(this, arguments);
  };
}
async function diagDump(what) {
  if (diagLeft <= 0 || !Object.keys(diagPages).length) return;
  diagLeft--;
  const out = { what, at: Date.now() };
  for (const k of Object.keys(diagPages)) {
    out[k] = await diagPages[k]
      .evaluate(() => {
        const v = Array.prototype.find.call(
          document.querySelectorAll('video'),
          x => !x.closest('.wp-panel, .wp-float')
        );
        const st = (window.__WATCHPARTY_TEST__ || {}).state || {},
          spd = st.spd || {},
          rj = st.rj;
        const buf = [];
        if (v)
          for (let i = 0; i < v.buffered.length; i++)
            buf.push([+v.buffered.start(i).toFixed(2), +v.buffered.end(i).toFixed(2)]);
        return {
          hash: location.hash.slice(0, 70),
          spGroup: st.spGroup,
          spd: { state: spd.state, playing: spd.playing, ignoreWait: spd.ignoreWait, lastFix: spd.lastFix },
          rj: rj ? { step: rj.step, plan: rj.plan } : null,
          video: v
            ? {
                t: +v.currentTime.toFixed(3),
                paused: v.paused,
                rs: v.readyState,
                ns: v.networkState,
                seeking: v.seeking,
                ended: v.ended,
                err: v.error && v.error.message,
                src: (v.currentSrc || '').slice(0, 60),
                buf
              }
            : null,
          frames: (window.__spFrames || [])
            .slice(-14)
            .map(m => [
              m.at,
              m.MessageType.replace('SyncPlay', ''),
              m.Data && (m.Data.Command || m.Data.Type),
              (m.Data && m.Data.Data && m.Data.Data.State) || (m.Data && m.Data.Data && m.Data.Data.Reason),
              m.Data && m.Data.PositionTicks
            ]),
          ev: window.__wpDiag.slice(-70)
        };
      })
      .catch(e => ({ unreadable: e.message }));
  }
  if (diagAuth) {
    const h = { headers: { 'X-Emby-Token': diagAuth } };
    out.groups = await fetch(JF + '/SyncPlay/List', h)
      .then(r => r.json())
      .catch(e => e.message);
    out.sessions = await fetch(JF + '/Sessions', h)
      .then(r => r.json())
      .then(ss =>
        ss
          .filter(x => /wp-lc-/.test(x.DeviceId))
          .map(x => ({
            user: x.UserName,
            item: x.NowPlayingItem && x.NowPlayingItem.Name,
            pm: x.PlayState && x.PlayState.PlayMethod,
            paused: x.PlayState && x.PlayState.IsPaused,
            posS: x.PlayState && x.PlayState.PositionTicks / 1e7
          }))
      )
      .catch(e => e.message);
  }
  log('diag ' + JSON.stringify(out));
}
const ck = (n, c, info) => {
  log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  if (!c) fails.push(n);
};
// the throwaway's transcode cache (on the docker host: WP_SPTEST_SSH, default user@server, or
// "local" for this machine's docker), as "size name" lines; null when it can't be read (that check
// is then skipped)
function serverCache() {
  const host = process.env.WP_SPTEST_SSH || 'user@server';
  const ls = `cd ${process.env.WP_SPTEST_DIR || '~/wp-sptest'}/cache/transcodes 2>/dev/null && ls -l | awk "/[0-9a-f]{32}\\.mp4$/ {print \\$5, \\$9}"`;
  try {
    return execSync(host === 'local' ? ls : `ssh -o BatchMode=yes -o ConnectTimeout=5 ${host} '${ls}'`)
      .toString()
      .trim()
      .split('\n')
      .filter(Boolean);
  } catch (e) {
    return null;
  }
}
const portTaken = port =>
  new Promise(res => {
    const c = net.connect(port, '127.0.0.1');
    c.on('connect', () => {
      c.destroy();
      res(true);
    });
    c.on('error', () => res(false));
  });

async function signIn(user, deviceId) {
  const r = await fetch(JF + '/Users/AuthenticateByName', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `MediaBrowser Client="Jellyfin Web", Device="Chrome", DeviceId="${deviceId}", Version="10.11.11"`
    },
    body: JSON.stringify({ Username: user, Pw: PW })
  });
  if (!r.ok) throw new Error('sign-in ' + user + ': HTTP ' + r.status);
  const j = await r.json();
  return { token: j.AccessToken, userId: j.User.Id, serverId: j.ServerId };
}

async function openPage(browser, auth, deviceId, name, outOfNetwork) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  await ctx.addInitScript(
    ({ origin, auth, deviceId, wp }) => {
      try {
        localStorage.setItem('_deviceId2', deviceId);
        localStorage.setItem(
          'jellyfin_credentials',
          JSON.stringify({
            Servers: [
              {
                ManualAddress: origin,
                LocalAddress: origin,
                Id: auth.serverId,
                Name: 'wp-sptest',
                AccessToken: auth.token,
                UserId: auth.userId,
                DateLastAccessed: Date.now(),
                LastConnectionMode: 2
              }
            ]
          })
        );
        localStorage.setItem('wp_dock_hide', '0');
        if (localStorage.getItem('wp_lc_stream_share') === null) localStorage.setItem('wp_lc_stream_share', 'off'); // (on by default since 2026-11-14: step 11 turns it on)
      } catch (e) {}
      window.__spFrames = [];
      const hook = setInterval(() => {
        if (!window.ApiClient || !window.Events) return;
        clearInterval(hook);
        window.Events.on(window.ApiClient, 'message', (e, m) => {
          if (m && /^SyncPlay/.test(m.MessageType || '')) window.__spFrames.push(Object.assign({ at: Date.now() }, m));
        });
      }, 20);
      // production: the JavaScript Injector plugin adds the overlay's script tag at page load
      window.__WATCHPARTY_BASE = wp;
      const add = () => {
        const s = document.createElement('script');
        s.src = wp + '/chat-overlay.js';
        document.head.appendChild(s);
      };
      if (document.head) add();
      else document.addEventListener('DOMContentLoaded', add);
    },
    { origin: JF, auth, deviceId, wp: WP }
  );
  await ctx.addInitScript(diagInit, !!DIAG);
  const net = { endpoint: 0 };
  if (outOfNetwork) {
    await ctx.route('**/System/Endpoint*', r => {
      net.endpoint++;
      r.fulfill({ contentType: 'application/json', body: '{"IsLocal":false,"IsInNetwork":false}' });
    });
  }
  const p = await ctx.newPage();
  p.net = net;
  p.media = [];
  p.ranges = [];
  p.stops = [];
  p.pi = [];
  p.files = [];
  p.fileQs = [];
  p.tel = [];
  p.on('request', q => {
    const u = q.url();
    if (u.indexOf(WP + '/copies/file') === 0) {
      // the server's copy cache
      p.files.push(u.slice(WP.length, WP.length + 20));
      p.fileQs.push(u.slice(WP.length).replace(/([?&]t=)[^&]+/, '$1…')); // (a resume: &from=..&ver=..)
    }
    if (/Playing\/Stopped|ActiveEncodings/i.test(u)) p.stops.push(q.method() + ' ' + u.replace(JF, '').split('?')[0]);
    if (/\/PlaybackInfo/.test(u)) {
      let a = '?';
      try {
        a = JSON.parse(q.postData() || '{}').AudioStreamIndex;
      } catch (e) {}
      p.pi.push({ t: ((Date.now() - t0) / 1000).toFixed(1), a });
    }
    if (/\/videos\/[^/]+\/(stream|master|main|hls)/i.test(u) || /\.m3u8/.test(u))
      p.media.push(u.replace(JF, '').slice(0, 100));
    if (/\/Download/.test(u) && q.headers().range) p.ranges.push(q.headers().range);
    if (u === WP + '/telemetry') {
      try {
        const r = JSON.parse(q.postData() || '{}');
        if (r.type === 'copyshare') p.tel.push(r);
        if (r.type === 'copy') (p.copyTel = p.copyTel || []).push(r);
      } catch (e) {}
    }
  });
  diagPages[name] = p;
  if (DIAG) {
    const con = fs.createWriteStream(path.join(DIAG, name + '.console.log'));
    p.on('console', m =>
      con.write(new Date().toISOString().slice(11, 23) + ' ' + m.type() + ' ' + m.text().slice(0, 400) + '\n')
    );
    p.on('response', r => {
      if (r.status() >= 400)
        con.write(
          new Date().toISOString().slice(11, 23) +
            ' HTTP ' +
            r.status() +
            ' ' +
            r.request().method() +
            ' ' +
            r.url().slice(0, 120) +
            '\n'
        );
    });
    p.on('requestfailed', q =>
      con.write(
        new Date().toISOString().slice(11, 23) +
          ' REQFAILED ' +
          q.url().slice(0, 120) +
          ' ' +
          (q.failure() || {}).errorText +
          '\n'
      )
    );
  }
  p.on('pageerror', e => {
    const k = name + ': ' + e.message;
    pageErrors.set(k, (pageErrors.get(k) || 0) + 1);
  });
  await p.goto(JF + '/web/#/home');
  await p.waitForFunction(
    () =>
      window.ApiClient &&
      ApiClient.isWebSocketOpen &&
      ApiClient.isWebSocketOpen() &&
      window.__WATCHPARTY_TEST__ &&
      window.__WATCHPARTY_TEST__.state,
    null,
    { timeout: 45000 }
  );
  return p;
}

const movie = p =>
  p
    .evaluate(() => {
      const v = Array.prototype.find.call(document.querySelectorAll('video'), x => !x.closest('.wp-panel, .wp-float'));
      return v
        ? { t: +v.currentTime.toFixed(2), paused: v.paused, src: (v.currentSrc || '').slice(0, 40), rs: v.readyState }
        : null;
    })
    .catch(() => null);
async function waitFor(what, fn, ms, every = 400, quiet = false) {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) {
    v = await fn().catch(() => null);
    if (v) return v;
    await sleep(every);
  }
  log('timed out waiting for ' + what);
  if (!quiet) await diagDump(what);
  return v;
}
// Call before a page creates or joins a group, await before the group's first queue. jellyfin-web
// parks the Stop an idle group sends a new member until its first time sync comes back, 1 s after
// the join: a player started by then is stopped by it, and the group plays on without that page
// (Manager.processCommand; the page's console says "SyncPlay will Stop ... in -1000 ms").
const syncPlayReady = p =>
  p.waitForResponse(r => /\/GetUTCTime/i.test(r.url()), { timeout: 20000 }).then(() => sleep(300));
async function inSync(A, B, tol = 1.5) {
  const [a, b] = await Promise.all([movie(A), movie(B)]);
  return a && b && !a.paused && !b.paused && Math.abs(a.t - b.t) < tol ? { a: a.t, b: b.t } : null;
}
const bothPaused = async (A, B) => {
  const [a, b] = [await movie(A), await movie(B)];
  return a && b && a.paused && b.paused ? { a: a.t, b: b.t } : null;
};
const copyOf = (p, id) =>
  p.evaluate(id => {
    const s = window.__WP_LC_TEST__ && window.__WP_LC_TEST__.st;
    const r = s && s.idx && s.idx.copies[id];
    return r
      ? {
          complete: !!r.complete,
          kind: r.kind,
          bytes: r.bytes,
          parts: r.parts.length,
          dir: r.dir,
          watched: !!r.watched,
          lang: r.audio && r.audio.lang,
          reencode: !!r.reencode,
          cap: r.cap || 0
        }
      : null;
  }, id);
// SHA-256 of a saved copy, read back from the browser's storage part by part
const copyHash = (p, id) =>
  p.evaluate(async id => {
    const s = window.__WP_LC_TEST__.st,
      r = s.idx.copies[id];
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('watchparty-copies');
    const d = await root.getDirectoryHandle(r.dir);
    const files = [];
    for (let i = 0; i < r.parts.length; i++)
      files.push(await (await d.getFileHandle('part-' + ('00' + i).slice(-3) + '.bin')).getFile());
    const buf = await new Blob(files).arrayBuffer();
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }, id);
const lcState = p =>
  p.evaluate(() => {
    const s = window.__WP_LC_TEST__.st;
    return {
      job: s.job ? { item: s.job.itemId, state: s.job.state, bytes: s.job.sink ? s.job.sink.bytes() : 0 } : null,
      note: s.note,
      playing: s.playing
    };
  });
const playMethodOf = async (token, deviceId) => {
  const ss = await (await fetch(JF + '/Sessions', { headers: { 'X-Emby-Token': token } })).json();
  const s = ss.find(x => x.DeviceId === deviceId);
  return s && s.PlayState ? { pm: s.PlayState.PlayMethod, item: s.NowPlayingItem && s.NowPlayingItem.Name } : null;
};
async function openManagerFor(p, id) {
  await p.evaluate(id => {
    location.hash = '#/details?id=' + id;
  }, id);
  await p.waitForSelector('.itemDetailPage:not(.hide) .wp-lc-btn[data-id="' + id + '"]', { timeout: 30000 });
  await p.click('.itemDetailPage:not(.hide) .wp-lc-btn');
  await p.waitForSelector('[data-wp-lc="manager"]', { timeout: 10000 });
}
const closeManager = p => p.click('[data-wp-lc="manager"] [data-lc="close"]').catch(() => {});
async function throttle(p, bytesPerSec) {
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Network.enable');
  await cdp.send(
    'Network.emulateNetworkConditions',
    bytesPerSec
      ? { offline: false, latency: 5, downloadThroughput: bytesPerSec, uploadThroughput: bytesPerSec }
      : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }
  );
}

(async () => {
  if (!(await portTaken(18096))) {
    console.error('no Jellyfin on :18096 (start throwaway_jellyfin.sh and the ssh tunnel)');
    process.exit(2);
  }
  if (await portTaken(8797)) {
    console.error('port 8797 is in use');
    process.exit(2);
  }
  // a stub ntfy server: the notices the watchparty server pushes
  const notices = [];
  const ntfy = http.createServer((q, r) => {
    let b = '';
    q.on('data', c => {
      b += c;
    });
    q.on('end', () => {
      try {
        notices.push(JSON.parse(b));
      } catch (e) {}
      r.writeHead(200, { 'Content-Type': 'application/json' });
      r.end('{}');
    });
  });
  await new Promise(res => ntfy.listen(0, '127.0.0.1', res));
  const srv = spawn(PY, [path.join(ROOT, 'tests', 'e2e_call', 'servers.py')], {
    stdio: 'ignore',
    env: Object.assign({}, process.env, {
      WP_E2E_COPIES: '1',
      WP_E2E_JF_AUTH: '1',
      WATCHPARTY_JELLYFIN_URL: JF,
      WP_E2E_TEL: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wp-lc-')), 'telemetry.jsonl'),
      WATCHPARTY_NTFY_URL: 'http://127.0.0.1:' + ntfy.address().port,
      WATCHPARTY_NTFY_TOPIC: 'wp-e2e'
    })
  });
  await sleep(1500);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio']
  });
  try {
    const devA = 'wp-lc-alice-' + Date.now(),
      devB = 'wp-lc-bob-' + Date.now();
    const authA = await signIn('wp-alice', devA),
      authB = await signIn('wp-bob', devB);
    diagAuth = authA.token;
    const items = (
      await (
        await fetch(JF + '/Items?Recursive=true&IncludeItemTypes=Movie&SortBy=SortName&Fields=MediaSources', {
          headers: { 'X-Emby-Token': authA.token }
        })
      ).json()
    ).Items;
    const [iA, iB, iC] = ['Test A', 'Test B', 'Test C'].map(n => items.find(i => i.Name.indexOf(n) !== -1));
    // B wants English subtitles, so the server picks the track itself: the rewritten source must
    // keep it (jellyfin-web finds it by array position — a shifted list loses it silently)
    const cfgB = (
      await (await fetch(JF + '/Users/' + authB.userId, { headers: { 'X-Emby-Token': authB.token } })).json()
    ).Configuration;
    await fetch(JF + '/Users/' + authB.userId + '/Configuration', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Emby-Token': authB.token },
      // (and no remembered audio picks: 3b switches tracks, which Jellyfin would carry into the next run)
      body: JSON.stringify(
        Object.assign(cfgB, {
          SubtitleMode: 'Always',
          SubtitleLanguagePreference: 'eng',
          RememberAudioSelections: false
        })
      )
    });
    const A = await openPage(browser, authA, devA, 'A'),
      B = await openPage(browser, authB, devB, 'B', true);
    await B.waitForFunction(() => window.__wpLocalCopy && window.__wpLocalCopy.enabled(), null, { timeout: 15000 });
    ck('party copies are on in B (config.json partyCopies)', true);
    await B.evaluate(() => {
      localStorage.setItem('wp_lc_watched_pct', '0.5');
      localStorage.setItem('wp_lc_grace_ms', '25000'); // test-sized
      localStorage.setItem('wp_lc_idle_ms', '3000');
      localStorage.setItem('wp_lc_idle', 'off'); // (idle downloads: step 9 only)
      localStorage.setItem('wp_lc_ahead', '1');
    }); // one ahead until step 9 (the default is 2 since 2026-10-28)
    // A streams the show in 8 and so follows it (wp_lc_follow_streamed): no idle downloads in A, whose
    // would take the server's one conversion slot from B's
    await A.evaluate(() => localStorage.setItem('wp_lc_idle', 'off'));

    // ---- 1. download C (a conversion) through the UI; a playback stop on B's device mid-way ----
    await openManagerFor(B, iC.Id);
    const planTxt = await waitFor(
      'the plan for C',
      () =>
        B.evaluate(() => {
          const d = document.querySelector('[data-wp-lc="manager"]');
          return d && d.querySelector('[data-lc="download"]') ? d.innerText : null;
        }),
      20000
    );
    ck(
      '1 the plan for C: sound converted to AAC, picture as is',
      /sound converted to AAC stereo/.test(planTxt || ''),
      (planTxt || '').slice(0, 300)
    );
    const cacheBefore = serverCache();
    await throttle(B, 3e6); // ~25 s for C's ~74 MB
    await B.click('[data-wp-lc="manager"] [data-lc="download"]');
    await waitFor(
      'C download under way',
      async () => {
        const s = await lcState(B);
        return s.job && s.job.bytes > 5e6 ? s : null;
      },
      30000
    );
    // the dialog while it downloads: the numbers move in place (rebuilt twice a second, it jumped
    // back to its top and closed any open menu -- the 2026-10-19 party)
    const steady = await B.evaluate(async () => {
      const box = () => document.querySelector('[data-wp-lc="manager"] .wp-lc-dlg');
      const d = box(),
        sel = d.querySelector('select'),
        t0 = d.querySelector('[data-lc-prog]').textContent;
      d.scrollTop = d.scrollHeight;
      const top = d.scrollTop;
      if (sel) sel.focus();
      await new Promise(r => setTimeout(r, 2500));
      const d2 = box();
      return {
        same: d === d2,
        top,
        after: d2.scrollTop,
        focused: !sel || document.activeElement === sel,
        moved: d2.querySelector('[data-lc-prog]').textContent !== t0
      };
    });
    ck(
      '1 the dialog during a download: progress moves in place, scroll and a focused menu stay',
      steady.same && steady.top > 0 && steady.after === steady.top && steady.focused && steady.moved,
      steady
    );
    await closeManager(B);
    // a second tab of B's opens mid-download: its start-up cleanup must leave the download alone
    // (it once stopped the conversion's encoding and B's download failed)
    const B2 = await B.context().newPage(),
      b2stops = [];
    B2.on('request', q => {
      if (/ActiveEncodings/i.test(q.url())) b2stops.push(q.method() + ' ' + q.url().replace(JF, '').split('?')[0]);
    });
    await B2.goto(JF + '/web/#/home');
    const b2idx = await waitFor(
      "B's second tab read the copies",
      () =>
        B2.evaluate(() => {
          const s = window.__WP_LC_TEST__ && window.__WP_LC_TEST__.st;
          return s && s.idx ? Object.keys(s.idx.copies) : null;
        }),
      45000
    );
    await sleep(4000);
    const b1 = await lcState(B);
    ck(
      "1 two tabs: a second tab leaves the first one's download alone (no encoding stopped, still downloading, its record kept)",
      b2stops.length === 0 && !!b1.job && b1.job.state === 'downloading' && !!b2idx && b2idx.indexOf(iC.Id) !== -1,
      { b2stops, job: b1.job, b2idx }
    );
    await B2.close();
    if (CACHE) {
      // the copy cache: A, wanting the very same conversion meanwhile, needs no slot and no second
      // encode -- it reads along with the server's fetch of B's
      await openManagerFor(A, iC.Id);
      const readyA = await waitFor(
        'A told the server has it',
        () =>
          A.evaluate(() => {
            const d = document.querySelector('[data-wp-lc="manager"]'),
              b = d && d.querySelector('[data-lc="download"]');
            return b && !b.disabled && /Already converted on the watch party server/.test(d.innerText) ? true : null;
          }),
        15000
      );
      ck('1 cache: A, wanting the same conversion, is told the server has it and can start at once', !!readyA);
      await A.click('[data-wp-lc="manager"] [data-lc="download"]');
      const srcA = await waitFor(
        'A downloading from the server',
        () => Promise.resolve(A.files.length ? A.files.slice() : null),
        10000,
        100
      );
      ck("1 cache: A downloads the server's copy (no booking, no Jellyfin encode of its own)", !!srcA, srcA);
      await closeManager(A);
    } else {
      // the server converts one movie at a time: A, wanting C too meanwhile, is told who and waits
      await openManagerFor(A, iC.Id);
      const waitA = await waitFor(
        'A sees the conversion slot taken',
        () =>
          A.evaluate(() => {
            const d = document.querySelector('[data-wp-lc="manager"]'),
              b = d && d.querySelector('[data-lc="download"]');
            const m = d && d.innerText.match(/wp-bob is converting WP Test C[^.]*\./);
            return b && b.disabled && m ? m[0] : null;
          }),
        15000
      );
      ck('1 one conversion at a time: A sees who is converting what, and its Download waits', !!waitA, waitA);
      await closeManager(A);
    }
    // B plays C from the server (its copy isn't complete) and stops it: jellyfin-web then kills
    // B's transcodes — the download (its own device id and play session) must survive that
    await B.click('.itemDetailPage:not(.hide) .mainDetailButtons .btnPlay');
    const solo = await waitFor(
      'B plays C from the server',
      async () => {
        const m = await movie(B);
        return m && m.t > 2 ? m : null;
      },
      40000
    );
    ck('1 B plays C from the server while the copy downloads', !!solo && B.media.length > 0, {
      solo,
      media: B.media.length
    });
    // stop it the way a remote does: jellyfin-web's own stop path (reports the stop, kills B's transcodes)
    const sessB = (await (await fetch(JF + '/Sessions', { headers: { 'X-Emby-Token': authA.token } })).json()).find(
      s => s.DeviceId === devB
    );
    await fetch(JF + '/Sessions/' + sessB.Id + '/Playing/Stop', {
      method: 'POST',
      headers: { 'X-Emby-Token': authA.token }
    });
    const stops = await waitFor(
      "B's stop reached the server",
      async () => {
        const pm = await playMethodOf(authA.token, devB);
        return B.stops.some(s => /Playing\/Stopped/.test(s)) && !(pm && pm.item) ? B.stops.slice() : null;
      },
      20000
    );
    const midway = await lcState(B);
    ck(
      "1 B stopped its playback (the server kills that play session's transcodes) and the download kept going",
      !!stops && !!midway.job && midway.job.state === 'downloading',
      { stops, midway }
    );
    await throttle(B, 0);
    const cDone = await waitFor(
      'C copy complete',
      () => copyOf(B, iC.Id).then(r => (r && r.complete ? r : null)),
      120000
    );
    ck('1 C saved as a verified conversion', !!cDone && cDone.kind === 'convert' && cDone.bytes > 1e7, cDone);
    if (CACHE) {
      const aC = await waitFor(
        "A's copy of C complete",
        () => copyOf(A, iC.Id).then(r => (r && r.complete ? r : null)),
        120000
      );
      ck("1 cache: A's copy is the same conversion, byte for byte as many", !!aC && aC.bytes === cDone.bytes, {
        a: aC && aC.bytes,
        b: cDone.bytes
      });
      ck(
        '1 cache: A never asked Jellyfin for a conversion of its own',
        !A.media.some(u => /stream\.mp4/i.test(u)),
        A.media
      );
      // the party below has A streaming C: A's copy goes again
      await openManagerFor(A, iC.Id);
      await waitFor("A's Delete", () => A.$('[data-wp-lc="manager"] [data-lc="delete"]'), 10000);
      await A.click('[data-wp-lc="manager"] [data-lc="delete"]');
      await waitFor("A's copy of C deleted", () => copyOf(A, iC.Id).then(r => (r ? null : true)), 10000);
      // 1c. a conversion resumes: A fetches C from the server's cache again in 8 MiB parts, stops
      // after two, and resumes from the committed bytes of that very file (from= & ver=)
      await A.evaluate(() => localStorage.setItem('wp_lc_partsize', String(8 * 1024 * 1024)));
      await throttle(A, 3e6);
      await waitFor("A's Download again", () => A.$('[data-wp-lc="manager"] [data-lc="download"]'), 15000);
      await A.click('[data-wp-lc="manager"] [data-lc="download"]');
      await waitFor("2 parts of A's C", () => copyOf(A, iC.Id).then(r => (r && r.parts >= 2 ? r : null)), 60000, 200);
      await A.click('[data-wp-lc="manager"] [data-lc="stop"]');
      const partC = await waitFor(
        "A's C stopped",
        async () => {
          const st = await lcState(A);
          const r = await copyOf(A, iC.Id);
          return !st.job && r ? r : null;
        },
        15000
      );
      ck(
        "1c a stopped conversion from the server's cache keeps its committed parts",
        !!partC && !partC.complete && partC.parts >= 2 && partC.bytes === partC.parts * 8 * 1024 * 1024,
        partC
      );
      await throttle(A, 0);
      await waitFor("A's Resume", () => A.$('[data-wp-lc="manager"] [data-lc="download"]'), 10000);
      await A.click('[data-wp-lc="manager"] [data-lc="download"]');
      const aC2 = await waitFor(
        "A's C complete again",
        () => copyOf(A, iC.Id).then(r => (r && r.complete ? r : null)),
        120000
      );
      const resumed = A.fileQs.filter(q => q.indexOf('&from=' + (partC && partC.bytes) + '&ver=') !== -1);
      const [hA, hB] = [aC2 ? await copyHash(A, iC.Id) : '', await copyHash(B, iC.Id)];
      ck(
        "1c it resumed from the committed bytes of the same file, and is B's copy byte for byte",
        resumed.length === 1 && !!aC2 && aC2.bytes === cDone.bytes && hA === hB,
        { resumed, qs: A.fileQs, a: aC2 && aC2.bytes, b: cDone.bytes, same: hA === hB }
      );
      await A.evaluate(() => localStorage.removeItem('wp_lc_partsize'));
      await waitFor("A's Delete again", () => A.$('[data-wp-lc="manager"] [data-lc="delete"]'), 10000);
      await A.click('[data-wp-lc="manager"] [data-lc="delete"]');
      await waitFor("A's copy of C deleted again", () => copyOf(A, iC.Id).then(r => (r ? null : true)), 10000);
      await closeManager(A);
    }
    // Jellyfin writes a conversion whole into its transcode cache and keeps it there after the
    // download (until its daily cleanup); the overlay stops the encoding, which deletes it
    if (cacheBefore) {
      const leftover = await waitFor(
        "the server's copy freed",
        async () => {
          const now = serverCache() || [];
          const extra = now.filter(l => cacheBefore.indexOf(l) === -1 && +l.split(' ')[0] === cDone.bytes);
          return extra.length === 0 ? [] : null;
        },
        15000,
        1000
      );
      ck("1 the server's cached conversion is deleted once the copy is saved", !!leftover);
    } else log("skip: no ssh to the throwaway's host, server cache not checked");
    const icon = await B.evaluate(id => {
      location.hash = '#/details?id=' + id;
      return null;
    }, iC.Id).then(() =>
      waitFor(
        'the saved look',
        () =>
          B.evaluate(() => {
            const b = document.querySelector('.itemDetailPage:not(.hide) .wp-lc-btn');
            const i = b && b.querySelector('.material-icons');
            return i && /offline_pin/.test(i.className) && b.textContent.trim() === 'Party copy ✓'
              ? b.textContent.trim() + ' / ' + i.className
              : null;
          }),
        10000
      )
    );
    ck('1 the details button shows the copy is saved', !!icon, icon);
    await openManagerFor(A, iC.Id);
    const freeA = await waitFor(
      'A sees the slot free',
      () =>
        A.evaluate(() => {
          const d = document.querySelector('[data-wp-lc="manager"]'),
            b = d && d.querySelector('[data-lc="download"]');
          return b && !b.disabled && !/is converting/.test(d.innerText) ? true : null;
        }),
      15000
    );
    ck("1 once B's conversion is done the slot is free for A", !!freeA);
    await closeManager(A);

    // ---- 2. A (original) in small parts: stop, resume with Range, byte-identical ----
    await B.evaluate(() => localStorage.setItem('wp_lc_partsize', String(8 * 1024 * 1024)));
    await openManagerFor(B, iA.Id);
    const planA = await waitFor(
      'the plan for A',
      () =>
        B.evaluate(() => {
          const d = document.querySelector('[data-wp-lc="manager"]');
          return d && d.querySelector('[data-lc="download"]') ? d.innerText : null;
        }),
      20000
    );
    ck('2 the plan for A: the original file', /original file/.test(planA || ''), (planA || '').slice(0, 200));
    await throttle(B, 3e6);
    await B.click('[data-wp-lc="manager"] [data-lc="download"]');
    await waitFor(
      '3 parts of A committed',
      () => copyOf(B, iA.Id).then(r => (r && r.parts >= 3 ? r : null)),
      60000,
      200
    );
    await B.click('[data-wp-lc="manager"] [data-lc="stop"]');
    const partial = await waitFor(
      'A stopped',
      async () => {
        const s = await lcState(B);
        const r = await copyOf(B, iA.Id);
        return !s.job && r ? r : null;
      },
      15000
    );
    ck(
      '2 a stopped original keeps its committed parts',
      !!partial && !partial.complete && partial.parts >= 3 && partial.bytes === partial.parts * 8 * 1024 * 1024,
      partial
    );
    await throttle(B, 0);
    await waitFor('resume button', () => B.$('[data-wp-lc="manager"] [data-lc="download"]'), 10000);
    const resumeTxt = await B.evaluate(
      () => document.querySelector('[data-wp-lc="manager"] [data-lc="download"]').textContent
    );
    await B.click('[data-wp-lc="manager"] [data-lc="download"]');
    const aDone = await waitFor(
      'A copy complete',
      () => copyOf(B, iA.Id).then(r => (r && r.complete ? r : null)),
      60000
    );
    ck(
      '2 "Resume" picked up with a Range request from the committed bytes',
      resumeTxt === 'Resume' && B.ranges.some(r => r === 'bytes=' + partial.bytes + '-'),
      { resumeTxt, ranges: B.ranges }
    );
    const srcHash = crypto
      .createHash('sha256')
      .update(
        Buffer.from(
          await (
            await fetch(JF + '/Items/' + iA.Id + '/Download', { headers: { 'X-Emby-Token': authB.token } })
          ).arrayBuffer()
        )
      )
      .digest('hex');
    const hashA = await copyHash(B, iA.Id);
    ck("2 the resumed copy is byte-identical to the server's file", !!aDone && hashA === srcHash, {
      parts: aDone && aDone.parts,
      copyHash: hashA.slice(0, 12),
      srcHash: srcHash.slice(0, 12)
    });

    // ---- 2c. a network drop mid-download (2026-11-09): the connection hangs (Jellyfin paused, as a
    // Tailscale drop looks to the browser); the stall check ends it, what came down of the open part
    // is kept, and the download resumes by itself from there once the server answers again ----
    await waitFor("B's Delete of A", () => B.$('[data-wp-lc="manager"] [data-lc="delete"]'), 10000);
    await B.click('[data-wp-lc="manager"] [data-lc="delete"]');
    await waitFor("B's copy of A deleted", () => copyOf(B, iA.Id).then(r => (r ? null : true)), 10000);
    await B.evaluate(() => localStorage.setItem('wp_lc_stall_ms', '6000'));
    await throttle(B, 3e6);
    B.ranges.length = 0;
    await waitFor('download A again', () => B.$('[data-wp-lc="manager"] [data-lc="download"]'), 10000);
    await B.click('[data-wp-lc="manager"] [data-lc="download"]');
    await waitFor('a part of A again', () => copyOf(B, iA.Id).then(r => (r && r.parts >= 1 ? r : null)), 60000, 200);
    await sleep(1500); // part-way into the next part
    const inFlight = (await lcState(B)).job;
    execFileSync('docker', ['pause', 'wp-sptest']);
    let during = null,
      cut = null;
    try {
      during = await waitFor(
        'the stall noticed',
        () => lcState(B).then(s => (s.job && s.job.state === 'retrying' ? s : null)),
        40000,
        300
      );
      cut = await copyOf(B, iA.Id);
    } finally {
      execFileSync('docker', ['unpause', 'wp-sptest']);
    }
    const aAgain = await waitFor(
      'A complete after the drop',
      () => copyOf(B, iA.Id).then(r => (r && r.complete ? r : null)),
      120000
    );
    const PART8 = 8 * 1024 * 1024;
    ck("2c the hang: the stall check ends it and the job waits to resume, it doesn't fail", !!during, during);
    ck(
      '2c what came down of the open part is kept (a short part), not thrown away',
      !!cut && !!inFlight && cut.bytes % PART8 !== 0 && cut.bytes >= inFlight.bytes,
      { cut, inFlight }
    );
    ck(
      '2c it resumed by itself with a Range request from there',
      B.ranges.some(r => r === 'bytes=' + (cut && cut.bytes) + '-'),
      B.ranges
    );
    const hashA2 = await copyHash(B, iA.Id);
    ck("2c the copy is byte-identical to the server's file", !!aAgain && hashA2 === srcHash, {
      parts: aAgain && aAgain.parts,
      copyHash: hashA2.slice(0, 12)
    });
    const copyRow = await waitFor(
      'the copy row',
      () => Promise.resolve((B.copyTel || []).filter(r => r.action === 'done' && r.itemId === iA.Id).pop() || null),
      10000
    );
    ck(
      '2c its /telemetry copy row says done, after a stall and a resume',
      !!copyRow &&
        copyRow.how === 'original' &&
        copyRow.source === 'jellyfin' &&
        copyRow.retries >= 1 &&
        copyRow.stalls >= 1 &&
        copyRow.mb > 0,
      copyRow
    );
    await B.evaluate(() => localStorage.removeItem('wp_lc_stall_ms'));
    await throttle(B, 0);
    await closeManager(B);

    // ---- 2b. Smaller, the default quality: a file well over the cap is re-encoded to it ----
    // test-sized: the movies are ~0.8 Mbps, so 500 kbps stands in for production's 5 Mbps
    await B.evaluate(() => localStorage.setItem('wp_lc_cap', '500000'));
    await openManagerFor(B, iB.Id);
    const planText2b = () =>
      B.evaluate(() => {
        const d = document.querySelector('[data-wp-lc="manager"]');
        return d && d.querySelector('[data-lc="download"]') ? d.innerText : null;
      });
    const sm = await waitFor(
      'the Smaller plan for B',
      async () => {
        const t = await planText2b();
        return t && /Smaller:/.test(t) ? t : null;
      },
      20000
    );
    const smChecked = await B.evaluate(
      () => document.querySelector('[data-wp-lc="manager"] input[name="wp-lc-quality"][value="small"]').checked
    );
    ck(
      '2b Smaller is the default: B, over the cap, is re-encoded to it, and the dialog says how big against the original',
      smChecked &&
        /Smaller: the server re-encodes it to 1080p at 500 kbps/.test(sm) &&
        /About [\d.]+ MB \(the original: [\d.]+ MB\)/.test(sm),
      (sm || '').slice(0, 400)
    );
    await B.click('[data-wp-lc="manager"] input[name="wp-lc-quality"][value="full"]');
    const full = await waitFor(
      'the original-quality plan',
      async () => {
        const t = await planText2b();
        return t && /The original file/.test(t) ? t : null;
      },
      20000
    );
    await B.click('[data-wp-lc="manager"] input[name="wp-lc-quality"][value="small"]');
    const back = await waitFor(
      'Smaller again',
      async () => {
        const t = await planText2b();
        return t && /Smaller:/.test(t) ? t : null;
      },
      20000
    );
    ck('2b "Original quality" plans the original file; back to Smaller plans the re-encode', !!full && !!back);
    const est = await B.evaluate(id => window.__WP_LC_TEST__.st.plans[id].estimate, iB.Id);
    await B.click('[data-wp-lc="manager"] [data-lc="download"]');
    const smDone = await waitFor(
      "B's smaller copy complete",
      () => copyOf(B, iB.Id).then(r => (r && r.complete ? r : null)),
      180000
    );
    const srcB = iB.MediaSources[0].Size;
    ck(
      '2b the smaller copy: a verified re-encode at the cap, well under the original, near the estimate',
      !!smDone &&
        smDone.kind === 'convert' &&
        smDone.reencode &&
        smDone.cap === 500000 &&
        smDone.bytes < srcB * 0.75 &&
        Math.abs(smDone.bytes - est) < est * 0.4,
      { copy: smDone, est, srcB }
    );
    const saved = await B.evaluate(() => document.querySelector('[data-wp-lc="manager"]').innerText);
    ck(
      '2b the dialog says what was saved',
      /Saved · [\d.]+ MB · smaller \(1080p, 500 kbps\)/.test(saved),
      saved.slice(0, 300)
    );
    await closeManager(B);
    await B.evaluate(() => localStorage.removeItem('wp_lc_cap')); // B's movies are under 5 Mbps from here on

    // ---- 3. the party: A streams C, B plays its copy ----
    const syncedA = syncPlayReady(A);
    await A.evaluate(() => ApiClient.createSyncPlayGroup({ GroupName: 'wp-lc' }));
    const gid = await waitFor('A in a group', () => A.evaluate(() => window.__WATCHPARTY_TEST__.state.spGroup), 15000);
    const syncedB = syncPlayReady(B);
    await B.evaluate(g => ApiClient.joinSyncPlayGroup({ GroupId: g }), gid);
    await waitFor('B in the group', () => B.evaluate(() => window.__WATCHPARTY_TEST__.state.spGroup), 15000);
    await Promise.all([syncedA, syncedB]);
    B.media.length = 0;
    A.media.length = 0;
    await A.evaluate(
      ids => ApiClient.requestSyncPlaySetNewQueue({ PlayingQueue: ids, PlayingItemPosition: 0, StartPositionTicks: 0 }),
      [iC.Id, iA.Id]
    );
    const s0 = await waitFor(
      'both play C in sync',
      async () => {
        const s = await inSync(A, B);
        return s && s.a > 5 ? s : null;
      },
      60000
    );
    ck('3 both play C in sync', !!s0, s0);
    ck(
      '3 B plays its copy (a blob) and fetched no video from the server',
      /^blob:/.test(((await movie(B)) || {}).src || '') && B.media.length === 0,
      B.media.slice(0, 3)
    );
    ck('3 A streams C from the server', A.media.length > 0, A.media.length);
    const pmB = await playMethodOf(authA.token, devB),
      pmA = await playMethodOf(authA.token, devA);
    ck(
      '3 the server sees B direct-playing C (A: ' + (pmA && pmA.pm) + ')',
      !!pmB && pmB.pm === 'DirectPlay' && /Test C/.test(pmB.item),
      pmB
    );
    ck('3 jellyfin-web believed B out of network the whole time', B.net.endpoint >= 0, {
      endpointHits: B.net.endpoint
    });
    ck('3 the overlay told B it is on its copy', (await lcState(B)).playing === iC.Id);
    await A.evaluate(() => ApiClient.requestSyncPlayPause());
    const p1 = await waitFor('both paused', () => bothPaused(A, B), 10000);
    ck('3 A pauses: both paused at the same spot', !!p1 && Math.abs(p1.a - p1.b) < 0.5, p1);
    await A.evaluate(() => ApiClient.requestSyncPlayUnpause());
    await waitFor('sync', () => inSync(A, B), 15000);
    await A.evaluate(() => ApiClient.requestSyncPlaySeek({ PositionTicks: 400 * 1e7 }));
    // (past the target, here and below: a player reads 400 the moment it starts seeking, with the
    // group still Waiting. B's seek used to land on top of A's, 50-80 ms later, in every run)
    const k1 = await waitFor(
      'both past 400 s',
      async () => {
        const s = await inSync(A, B);
        return s && s.a > 401 && s.a < 410 ? s : null;
      },
      30000
    );
    ck('3 A seeks to 400 s: both there in sync', !!k1, k1);
    await B.evaluate(() => ApiClient.requestSyncPlaySeek({ PositionTicks: 100 * 1e7 }));
    const k2 = await waitFor(
      'both past 100 s',
      async () => {
        const s = await inSync(A, B);
        return s && s.a > 101 && s.a < 110 ? s : null;
      },
      30000
    );
    ck('3 B (on its copy) seeks to 100 s: both there in sync', !!k2, k2);
    await B.evaluate(() => ApiClient.requestSyncPlayPause());
    const p2 = await waitFor('both paused', () => bothPaused(A, B), 10000);
    ck('3 B pauses: both paused at the same spot', !!p2 && Math.abs(p2.a - p2.b) < 0.5, p2);
    await B.evaluate(() => ApiClient.requestSyncPlayUnpause());
    await waitFor('sync', () => inSync(A, B), 15000);
    const drift = [];
    for (let i = 0; i < 5; i++) {
      const [a, b] = [await movie(A), await movie(B)];
      drift.push(+(a.t - b.t).toFixed(2));
      await sleep(1000);
    }
    ck(
      '3 steady drift under 0.3 s',
      drift.every(d => Math.abs(d) < 0.3),
      drift
    );
    // subtitles: chosen by the server from B's preference, delivered by it, over the local picture
    const sub = await waitFor(
      'a subtitle line on B',
      () =>
        B.evaluate(() => {
          const v = Array.prototype.find.call(
            document.querySelectorAll('video'),
            x => !x.closest('.wp-panel, .wp-float')
          );
          const cue = Array.from(v.textTracks)
            .map(t => (t.activeCues && t.activeCues.length ? t.activeCues[0].text : ''))
            .join('');
          return /line \d+ at/.test(cue) ? { t: +v.currentTime.toFixed(1), cue } : null;
        }),
      20000
    );
    ck(
      "3 the server's subtitles show over B's copy, on time",
      !!sub &&
        Math.abs(
          +sub.cue
            .match(/at (\d+):(\d+)/)
            .slice(1)
            .reduce((m, s) => m * 60 + +s) - sub.t
        ) < 10,
      sub
    );
    // jellyfin-web's own subtitle offset (player ⚙ → Subtitle offset) stops at ±30 s as shipped; the
    // overlay widens it: 45 typed sticks and moves the cues by 45 s. Then back to 0.
    const cueAt = () =>
      B.evaluate(() => {
        const v = Array.prototype.find.call(
          document.querySelectorAll('video'),
          x => !x.closest('.wp-panel, .wp-float')
        );
        const t = Array.from(v.textTracks).find(t => t.mode === 'showing' && t.cues && t.cues.length > 5);
        return t ? t.cues[5].startTime : null;
      });
    const typeOffset = async s => {
      await B.evaluate(s => {
        const f = document.querySelector('.subtitleSyncTextField');
        f.textContent = s;
        f.focus();
      }, s);
      await B.keyboard.press('Enter');
    };
    const c0 = await cueAt();
    await B.mouse.move(400, 300);
    await B.mouse.move(420, 320); // the OSD shows on movement
    await B.click('.btnVideoOsdSettings');
    await B.click('.actionSheetMenuItem[data-id="suboffset"]');
    await waitFor(
      'the offset control',
      () =>
        B.evaluate(() => {
          const c = document.querySelector('.subtitleSyncContainer');
          return c && !c.classList.contains('hide') ? true : null;
        }),
      10000
    );
    await typeOffset('45');
    const off = await waitFor(
      'the offset applied',
      async () => {
        const c = await cueAt();
        return c != null && Math.abs(c - c0) > 1 ? c : null;
      },
      5000
    );
    const sl = await B.evaluate(() => {
      const s = document.querySelector('.subtitleSyncSlider');
      return { value: s.value, max: s.max, text: document.querySelector('.subtitleSyncTextField').textContent };
    });
    ck(
      "3 jellyfin-web's subtitle offset goes past its own 30 s: 45 s typed sticks and moves the cues 45 s",
      sl.value === '45' && sl.max === '300' && off != null && Math.abs(Math.abs(off - c0) - 45) < 0.2,
      { c0, off, sl }
    );
    await typeOffset('0');
    await waitFor(
      'the offset back to 0',
      async () => {
        const c = await cueAt();
        return c != null && Math.abs(c - c0) < 0.2 ? true : null;
      },
      5000
    );
    await B.click('.subtitleSync-closeButton').catch(() => {});

    // ---- 3b. live audio: another of C's tracks over B's copy ----
    const audioIdx = lang =>
      iC.MediaSources[0].MediaStreams.filter(m => m.Type === 'Audio' && m.Language === lang)[0].Index;
    const [cEng, cJpn] = [audioIdx('eng'), audioIdx('jpn')];
    const setAudio = async idx => {
      const sess = (await (await fetch(JF + '/Sessions', { headers: { 'X-Emby-Token': authA.token } })).json()).find(
        x => x.DeviceId === devB
      );
      // jellyfin-web's remote "SetAudioStreamIndex" runs the same playbackManager.setAudioStreamIndex as its menu
      await fetch(JF + '/Sessions/' + sess.Id + '/Command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Emby-Token': authA.token },
        body: JSON.stringify({ Name: 'SetAudioStreamIndex', Arguments: { Index: String(idx) } })
      });
    };
    const liveState = () =>
      B.evaluate(() => {
        const L = window.__WP_LC_TEST__.st.live,
          M = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted');
        const v = Array.prototype.find.call(
          document.querySelectorAll('video'),
          x => !x.closest('.wp-panel, .wp-float')
        );
        return {
          live: L
            ? {
                index: L.index,
                item: L.itemId,
                waiting: L.waiting,
                d: L.d == null ? null : +(L.d * 1000).toFixed(1),
                playing: !L.au.paused,
                src: (L.au.src || '').replace(/t=[^&]+/, 't=…')
              }
            : null,
          realMuted: v ? M.get.call(v) : null,
          seenMuted: v ? v.muted : null,
          volume: v ? v.volume : null,
          shadowed: !!(v && v.__wpLive)
        };
      });
    const inStep = s => s.live && !s.live.waiting && s.live.playing && s.live.d != null && Math.abs(s.live.d) < 40;
    B.media.length = 0;
    const vol0 = (await liveState()).volume;
    await setAudio(cJpn);
    const j1 = await waitFor(
      'B on live Japanese, in step',
      async () => {
        const s = await liveState();
        return inStep(s) ? s : null;
      },
      30000,
      200
    );
    ck(
      "3b B picks Japanese on its English copy: Japanese plays live, in step; the copy's own sound is off, jellyfin-web sees it on",
      !!j1 &&
        j1.live.index === cJpn &&
        j1.realMuted === true &&
        j1.seenMuted === false &&
        /\/copies\/audio\?/.test(j1.live.src),
      j1
    );
    // (the clock loop takes ~2 s to pull a start's offset in, and j1 passes the moment it's under 40:
    // the 5 s below are for holding it, so they start once it is well inside the limit)
    await waitFor(
      'the live track settled',
      async () => {
        const s = await liveState();
        return s.live && s.live.d != null && Math.abs(s.live.d) < 25 ? s : null;
      },
      5000,
      200
    );
    const ds = [];
    for (let i = 0; i < 20; i++) {
      const s = await liveState();
      if (s.live && s.live.d != null && !s.live.waiting) ds.push(s.live.d);
      await sleep(250);
    }
    ck(
      "3b the live track holds the copy's clock (5 s, drift under 40 ms)",
      ds.length > 10 && ds.every(d => Math.abs(d) < 40),
      ds
    );
    ck(
      '3b on live audio B still fetches no video from the server, and stays with the group',
      B.media.length === 0 && /^blob:/.test((await movie(B)).src) && !!(await inSync(A, B)),
      B.media.slice(0, 2)
    );
    await A.evaluate(() => ApiClient.requestSyncPlaySeek({ PositionTicks: 300 * 1e7 }));
    const j2 = await waitFor(
      'both near 300 s, live back in step',
      async () => {
        const s = await inSync(A, B);
        const l = await liveState();
        return s && s.a > 299 && s.a < 312 && inStep(l) ? { s, d: l.live.d } : null;
      },
      30000,
      200
    );
    ck("3b A seeks the group: B's live track restarts there and is back in step", !!j2, j2);
    await setAudio(cEng);
    const backEng = await waitFor(
      "B back on the copy's English",
      async () => {
        const s = await liveState();
        return !s.live && !s.shadowed && s.realMuted === false ? s : null;
      },
      30000,
      200
    );
    ck(
      "3b back to English (the copy's own track): the live track stops, the copy's sound is back, volume unchanged",
      !!backEng && backEng.volume === vol0,
      backEng
    );
    // a live track that fails (its ticket rejected, no new one to be had) falls back to the copy's sound.
    // (jellyfin-web drops a track command that lands while its last stream change still reloads:
    // wait until B plays again, and say it twice if needed -- a person's second click)
    await waitFor(
      'B playing its copy again',
      async () => {
        const s = await inSync(A, B);
        const m = await movie(B);
        return s && m && /^blob:/.test(m.src) ? s : null;
      },
      20000
    );
    let again = null;
    for (let i = 0; i < 2 && !again; i++) {
      await setAudio(cJpn);
      again = await waitFor(
        'live Japanese again',
        async () => {
          const s = await liveState();
          return inStep(s) ? s : null;
        },
        15000,
        200,
        true
      );
    }
    ck('3b Japanese again after English: live again', !!again, { again, playbackInfo: B.pi.slice(-6) });
    // an error mid-track (here: its ticket refused) takes a fresh ticket and plays on -- the second time too
    for (let i = 1; again && i <= 2; i++) {
      const was = await B.evaluate(() => {
        const L = window.__WP_LC_TEST__.st.live,
          t = L.ticket;
        L.au.src = L.au.src.replace(/t=[^&]+/, 't=' + 'x'.repeat(24));
        L.au.load();
        return t;
      });
      again = await waitFor(
        'live again after error ' + i,
        async () => {
          const s = await liveState();
          const t = await B.evaluate(() => (window.__WP_LC_TEST__.st.live || {}).ticket);
          return inStep(s) && t && t !== was ? s : null;
        },
        15000,
        200
      );
      ck('3b an error mid-track (#' + i + '): a fresh ticket, live again, in step', !!again, again);
      await sleep(1000);
    }
    if (again)
      await B.evaluate(() => {
        window.__realFetch = window.fetch;
        window.fetch = (u, o) =>
          /copies\/audio\/ticket/.test(String(u)) ? Promise.reject(new Error('down')) : window.__realFetch(u, o);
        const L = window.__WP_LC_TEST__.st.live;
        L.au.src = L.au.src.replace(/t=[^&]+/, 't=' + 'x'.repeat(24));
        L.au.load();
      });
    const f1 = await waitFor(
      'the fallback',
      async () => {
        const s = await liveState();
        return !s.live && !s.shadowed ? s : null;
      },
      15000,
      200
    );
    await B.evaluate(() => {
      if (window.__realFetch) window.fetch = window.__realFetch;
    }); // (only if it was swapped above)
    ck(
      "3b a failed live track falls back to the copy's own sound (really unmuted, volume unchanged)",
      !!f1 && f1.realMuted === false && f1.seenMuted === false && f1.volume === vol0,
      f1
    );
    ck(
      '3b ...and the copy keeps playing, with the group',
      /^blob:/.test((await movie(B)).src) && !!(await waitFor('sync', () => inSync(A, B), 15000))
    );
    // ---- 4. next item: A, which B also has (the original) ----
    const cur = await A.evaluate(() => {
      const q = window.__spFrames
        .filter(m => m.MessageType === 'SyncPlayGroupUpdate' && m.Data.Type === 'PlayQueue')
        .pop().Data.Data;
      return q.Playlist[q.PlayingItemIndex].PlaylistItemId;
    });
    await A.evaluate(id => ApiClient.requestSyncPlayNextItem({ PlaylistItemId: id }), cur);
    const n1 = await waitFor(
      'both on A in sync',
      async () => {
        const s = await inSync(A, B);
        const pm = await playMethodOf(authA.token, devB);
        return s && s.a > 3 && pm && /Test A/.test(pm.item) ? { s, pm } : null;
      },
      60000
    );
    ck(
      '4 next item: both on A in sync, B on its copy',
      !!n1 && n1.pm.pm === 'DirectPlay' && /^blob:/.test((await movie(B)).src) && B.media.length === 0,
      { n1, media: B.media.slice(0, 2) }
    );
    await sleep(4000);
    const keptC = await copyOf(B, iC.Id);
    ck(
      '4 movies are kept by default: C, played past the watched line, is marked watched and still saved',
      !!keptC && keptC.complete && keptC.watched,
      keptC
    );

    // ---- 5. B reloads mid-party ----
    await B.reload();
    log('B reloaded');
    await B.waitForFunction(
      () => window.ApiClient && window.__WATCHPARTY_TEST__ && window.__WATCHPARTY_TEST__.state && window.__wpLocalCopy,
      null,
      { timeout: 45000 }
    );
    B.media.length = 0;
    const r5 = await waitFor(
      'B back on A in sync',
      async () => {
        const s = await inSync(A, B);
        const m = await movie(B);
        return s && m && /^blob:/.test(m.src) ? s : null;
      },
      90000
    );
    ck('5 after a reload B is back in the group, on its copy, in sync', !!r5 && B.media.length === 0, {
      r5,
      media: B.media.slice(0, 2)
    });

    // ---- 6. "stream anyway", then delete ----
    await B.evaluate(() => localStorage.setItem('wp_lc_play', 'stream'));
    const cur6 = await A.evaluate(() => {
      const q = window.__spFrames
        .filter(m => m.MessageType === 'SyncPlayGroupUpdate' && m.Data.Type === 'PlayQueue')
        .pop().Data.Data;
      return q.Playlist[q.PlayingItemIndex].PlaylistItemId;
    });
    await A.evaluate(id => ApiClient.requestSyncPlayPreviousItem({ PlaylistItemId: id }), cur6);
    const s6 = await waitFor(
      'both on C, B streaming',
      async () => {
        const s = await inSync(A, B);
        const pm = await playMethodOf(authA.token, devB);
        return s && s.a > 3 && pm && /Test C/.test(pm.item) && B.media.length > 0 ? { s, pm: pm.pm } : null;
      },
      60000
    );
    ck('6 "Stream from the server anyway": B streams C, in sync', !!s6 && s6.pm !== 'DirectPlay', s6);
    await B.evaluate(() => localStorage.setItem('wp_lc_play', 'copy'));
    await B.evaluate(() => ApiClient.leaveSyncPlayGroup());
    await B.evaluate(() => window.__wpLocalCopy.open());
    await B.waitForSelector('[data-wp-lc="manager"] [data-lc="delete"][data-id="' + iC.Id + '"]');
    await B.click('[data-wp-lc="manager"] [data-lc="delete"][data-id="' + iC.Id + '"]');
    const gone = await waitFor(
      'C deleted',
      async () => {
        const r = await copyOf(B, iC.Id);
        const onDisk = await B.evaluate(async dir => {
          const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('watchparty-copies');
          try {
            await root.getDirectoryHandle(dir);
            return true;
          } catch (e) {
            return false;
          }
        }, cDone.dir);
        return !r && !onDisk ? true : null;
      },
      15000
    );
    ck('6 deleting a copy removes it from the list and from storage', !!gone);
    await closeManager(B);

    // ---- 7. a picked folder (picker stubbed: an OPFS directory stands in for the user's folder) ----
    await B.evaluate(() => {
      window.showDirectoryPicker = async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle('picked-folder', { create: true });
    });
    await openManagerFor(B, iB.Id);
    await B.click('[data-wp-lc="manager"] input[value="folder"]');
    await waitFor(
      'the folder store active',
      () => B.evaluate(() => localStorage.getItem('wp_lc_store') === 'folder' && !!window.__WP_LC_TEST__.st.idx),
      10000
    );
    await waitFor('the plan for B', () => B.$('[data-wp-lc="manager"] [data-lc="download"]'), 20000);
    await B.click('[data-wp-lc="manager"] [data-lc="download"]');
    const bDone = await waitFor(
      'B copy complete',
      () => copyOf(B, iB.Id).then(r => (r && r.complete ? r : null)),
      60000
    );
    const inFolder = await B.evaluate(async dir => {
      const f = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked-folder');
      const d = await f.getDirectoryHandle(dir);
      const names = [];
      for await (const [n] of d.entries()) names.push(n);
      const idx = JSON.parse(await (await (await f.getFileHandle('index.json')).getFile()).text());
      return { names, indexed: Object.keys(idx.copies) };
    }, bDone && bDone.dir);
    ck(
      '7 the copy and its index live in the picked folder',
      !!bDone && inFolder.names.length === bDone.parts && inFolder.indexed.indexOf(iB.Id) !== -1,
      inFolder
    );
    ck('7 copies in the other store are not listed here', !(await copyOf(B, iA.Id)));
    await closeManager(B);
    B.media.length = 0;
    await B.click('.itemDetailPage:not(.hide) .mainDetailButtons .btnPlay');
    const f7 = await waitFor(
      'B plays B from the folder',
      async () => {
        const m = await movie(B);
        return m && m.t > 2 ? m : null;
      },
      40000
    );
    ck('7 played from the folder copy', !!f7 && /^blob:/.test(f7.src) && B.media.length === 0, {
      f7,
      media: B.media.slice(0, 2)
    });

    // ---- 8. the next episode downloads by itself while B watches one from its copy ----
    const eps = (
      await (
        await fetch(
          JF +
            '/Items?Recursive=true&IncludeItemTypes=Episode&SortBy=ParentIndexNumber,IndexNumber&Fields=MediaSources',
          { headers: { 'X-Emby-Token': authA.token } }
        )
      ).json()
    ).Items;
    ck(
      '8 the throwaway has the five-episode show',
      eps.length === 5,
      eps.map(e => e.Name)
    );
    const [e1, e2, e3, e4, e5] = eps;
    const playingItem = () =>
      A.evaluate(() => {
        const q = window.__spFrames
          .filter(m => m.MessageType === 'SyncPlayGroupUpdate' && m.Data.Type === 'PlayQueue')
          .pop().Data.Data;
        return q.Playlist[q.PlayingItemIndex].PlaylistItemId;
      });
    await B.evaluate(() => window.__wpLocalCopy.open());
    await B.click('[data-wp-lc="manager"] input[name="wp-lc-store"][value="browser"]');
    await waitFor(
      'the browser store again',
      () => B.evaluate(() => localStorage.getItem('wp_lc_store') === 'browser' && !!window.__WP_LC_TEST__.st.idx),
      10000
    );
    await closeManager(B);
    await openManagerFor(B, e1.Id);
    await waitFor('the plan for E01', () => B.$('[data-wp-lc="manager"] [data-lc="download"]'), 20000);
    // the Sound picker: Japanese instead of the server's pick (the default-flagged English AC3)
    const jpn = await B.evaluate(() => {
      const o = Array.from(document.querySelectorAll('[data-wp-lc="manager"] select[name="wp-lc-audio"] option'));
      return {
        opts: o.map(x => x.textContent),
        jpn: (o.find(x => /Japanese/.test(x.textContent)) || {}).value,
        sel: (o.find(x => x.selected) || {}).textContent
      };
    });
    ck(
      "8 the dialog offers the episode's sound tracks, the server's pick selected",
      jpn.opts.length === 2 && !!jpn.jpn && /English/.test(jpn.sel || ''),
      jpn
    );
    await B.selectOption('[data-wp-lc="manager"] select[name="wp-lc-audio"]', jpn.jpn);
    await waitFor(
      'the plan for E01 in Japanese',
      () =>
        B.evaluate(() => {
          const o = document.querySelector('[data-wp-lc="manager"] select[name="wp-lc-audio"] option:checked');
          return o &&
            /Japanese/.test(o.textContent) &&
            document.querySelector('[data-wp-lc="manager"] [data-lc="download"]')
            ? true
            : null;
        }),
      20000
    );
    await B.click('[data-wp-lc="manager"] [data-lc="download"]');
    const d1 = await waitFor(
      'E01 copy complete',
      () => copyOf(B, e1.Id).then(r => (r && r.complete ? r : null)),
      90000
    );
    ck(
      '8 E01 saved (by hand) with the picked Japanese track, as a conversion',
      !!d1 && d1.kind === 'convert' && d1.lang === 'jpn',
      d1
    );
    await closeManager(B);
    const synced8 = syncPlayReady(B);
    await B.evaluate(g => ApiClient.joinSyncPlayGroup({ GroupId: g }), gid);
    await waitFor('B back in the group', () => B.evaluate(() => window.__WATCHPARTY_TEST__.state.spGroup), 15000);
    await synced8;
    B.media.length = 0;
    await A.evaluate(
      ids => ApiClient.requestSyncPlaySetNewQueue({ PlayingQueue: ids, PlayingItemPosition: 0, StartPositionTicks: 0 }),
      [e1.Id, e2.Id, e3.Id]
    );
    const s8 = await waitFor(
      'both on E01, B on its copy',
      async () => {
        const s = await inSync(A, B);
        const m = await movie(B);
        return s && s.a > 2 && m && /^blob:/.test(m.src) ? s : null;
      },
      60000
    );
    ck('8 the party plays E01, B from its copy', !!s8 && B.media.length === 0, s8);
    const f8 = await waitFor(
      'A follows the show it streams',
      () =>
        A.evaluate(sid => {
          const x = window.__WP_LC_TEST__.st.idx;
          const f = x && x.follow[sid];
          return f && !f.off ? f : null;
        }, e1.SeriesId),
      15000
    );
    ck('8 A streams E01 in the party with no copy of it: A now follows the show (ahead while idle)', !!f8, f8);
    const auto2 = await waitFor(
      'E02 downloading by itself',
      () =>
        B.evaluate(id => {
          const j = window.__WP_LC_TEST__.st.job;
          return j && j.itemId === id && j.auto ? j.state : null;
        }, e2.Id),
      40000,
      300
    );
    ck('8 ~15 s into E01 (from its copy) B starts downloading E02 on its own', !!auto2, auto2);
    const d2 = await waitFor(
      'E02 copy complete',
      () => copyOf(B, e2.Id).then(r => (r && r.complete ? r : null)),
      90000
    );
    ck(
      "8 E02 saved without a click, in the series' remembered language (Japanese)",
      !!d2 && d2.kind === 'convert' && d2.lang === 'jpn',
      d2
    );
    await sleep(2000);
    ck('8 one ahead only: nothing else downloads while E01 plays', !(await lcState(B)).job, await lcState(B));
    // 8b. the show's sound: English picked in the player over E01's Japanese copy plays live and
    //     becomes the show's; E02 (a Japanese copy) then plays English live, after a reload too
    const epAudio = (e, lang) =>
      e.MediaSources[0].MediaStreams.filter(m => m.Type === 'Audio' && m.Language === lang)[0].Index;
    const showLang = () => B.evaluate(sid => localStorage.getItem('wp_lc_lang:' + sid), e1.SeriesId);
    await A.evaluate(() => ApiClient.requestSyncPlaySeek({ PositionTicks: 5 * 1e7 })); // (E01 stays under the watched line: kept for 9)
    await waitFor(
      'both near 5 s',
      async () => {
        const s = await inSync(A, B);
        return s && s.a < 15 ? s : null;
      },
      20000
    );
    let p8 = null;
    for (let i = 0; i < 2 && !p8; i++) {
      // (a second say, as in 3b, if jellyfin-web dropped it)
      await setAudio(epAudio(e1, 'eng'));
      p8 = await waitFor(
        'B on live English over E01',
        async () => {
          const s = await liveState();
          return inStep(s) && s.live.item === e1.Id ? s : null;
        },
        15000,
        200
      );
    }
    ck(
      "8b B picks English in the player over E01's Japanese copy: English plays live, and it is the show's sound now",
      !!p8 && p8.live.index === epAudio(e1, 'eng') && (await showLang()) === 'eng',
      { p8, lang: await showLang() }
    );
    B.media.length = 0; // (E02's own download request was logged as media)
    await A.evaluate(id => ApiClient.requestSyncPlayNextItem({ PlaylistItemId: id }), await playingItem());
    const n8 = await waitFor(
      'both on E02, B on its copy',
      async () => {
        const s = await inSync(A, B);
        const pm = await playMethodOf(authA.token, devB);
        return s && s.a > 2 && pm && pm.item === e2.Name ? { s, pm: pm.pm } : null;
      },
      60000
    );
    ck(
      '8 next item: both on E02, B on the copy that downloaded by itself',
      !!n8 && n8.pm === 'DirectPlay' && /^blob:/.test((await movie(B)).src) && B.media.length === 0,
      { n8, media: B.media.slice(0, 2) }
    );
    const c8 = await waitFor(
      'B on live English over E02',
      async () => {
        const s = await liveState();
        return inStep(s) && s.live.item === e2.Id ? s : null;
      },
      30000,
      200
    );
    ck(
      "8b the next episode follows the show's sound: E02's copy is Japanese, English plays live over it, in step",
      !!c8 && c8.live.index === epAudio(e2, 'eng') && c8.realMuted === true,
      c8
    );
    // past the watched line on its copy: marked (not deleted while it's on screen)
    await A.evaluate(() => ApiClient.requestSyncPlaySeek({ PositionTicks: 62 * 1e7 }));
    const marked = await waitFor(
      'E02 marked watched',
      () => copyOf(B, e2.Id).then(r => (r && r.watched ? r : null)),
      10000,
      300
    );
    ck('8 E02 played past the watched line from its copy: marked, still saved', !!marked && marked.complete, marked);
    // a reload right after the mark keeps the copy (the mark is under an hour old) and plays it again
    await B.reload();
    await B.waitForFunction(
      () => window.ApiClient && window.__WATCHPARTY_TEST__ && window.__WATCHPARTY_TEST__.state && window.__wpLocalCopy,
      null,
      { timeout: 45000 }
    );
    const r8 = await waitFor(
      'B back on E02 from its copy',
      async () => {
        const s = await inSync(A, B);
        const m = await movie(B);
        return s && m && /^blob:/.test(m.src) ? s : null;
      },
      60000
    );
    ck('8 a reload just after the mark: the copy survives and B is back on it', !!r8 && !!(await copyOf(B, e2.Id)), r8);
    const rl8 = await waitFor(
      'live English again after the reload',
      async () => {
        const s = await liveState();
        return inStep(s) && s.live.item === e2.Id ? s : null;
      },
      30000,
      200
    );
    ck(
      "8b ...with English live again: the show's sound outlasts a reload",
      !!rl8 && rl8.live.index === epAudio(e2, 'eng'),
      rl8
    );
    await throttle(B, 1e5); // E03 then takes minutes: the group moves on first
    const auto3 = await waitFor(
      'E03 downloading by itself',
      () =>
        B.evaluate(id => {
          const j = window.__WP_LC_TEST__.st.job;
          return j && j.itemId === id && j.auto && j.state === 'downloading' && j.sink && j.sink.bytes() > 0
            ? j.sink.bytes()
            : null;
        }, e3.Id),
      45000,
      300
    );
    ck('8 ~15 s into E02, E03 starts downloading on its own', !!auto3, auto3);
    await A.evaluate(id => ApiClient.requestSyncPlayNextItem({ PlaylistItemId: id }), await playingItem());
    const stopped = await waitFor(
      'the automatic download stopped',
      () => lcState(B).then(s => (!s.job ? s : null)),
      20000
    );
    // (with the copy cache, its committed parts stay to resume at the next idle spell; straight from
    // Jellyfin a conversion can't resume, and goes)
    const part3 = await copyOf(B, e3.Id);
    ck(
      '8 the group moves on to E03 first: B streams it, and its automatic download of E03 stops',
      !!stopped && (CACHE ? !!part3 && !part3.complete : !part3),
      { stopped, part3 }
    );
    await throttle(B, 0);
    const s8c = await waitFor(
      'both on E03, B streaming',
      async () => {
        const s = await inSync(A, B);
        const pm = await playMethodOf(authA.token, devB);
        return s && s.a > 2 && pm && pm.item === e3.Name && B.media.length > 0 ? { s, pm: pm.pm } : null;
      },
      60000
    );
    ck('8 B streams E03, in sync', !!s8c && s8c.pm !== 'DirectPlay', s8c);
    const inGrace = await copyOf(B, e2.Id);
    ck(
      '8 just after the group moved on, E02 is still saved (the grace period)',
      !!inGrace && inGrace.complete,
      inGrace
    );
    const del = await waitFor('E02 deleted', () => copyOf(B, e2.Id).then(r => (r ? null : true)), 45000, 1000);
    const e2OnDisk = await B.evaluate(async dir => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('watchparty-copies');
      try {
        await root.getDirectoryHandle(dir);
        return true;
      } catch (e) {
        return false;
      }
    }, d2.dir);
    ck("8 once off screen for the grace period, E02's watched copy is deleted, from storage too", !!del && !e2OnDisk, {
      del,
      e2OnDisk
    });
    const keptE1 = await copyOf(B, e1.Id);
    ck('8 E01, left about 20 s in, is kept', !!keptE1 && keptE1.complete && !keptE1.watched, keptE1);

    // ---- 9. more than one ahead, ahead while idle, and managing copies without watching them ----
    // 9a. two ahead while watching: E01 from its copy brings E03 -- E02, watched and deleted here,
    //     isn't fetched again -- and not E04 (three on)
    await B.evaluate(() => ApiClient.leaveSyncPlayGroup());
    await waitFor(
      'B out of the group',
      () => B.evaluate(() => !window.__WATCHPARTY_TEST__.state.spGroup || null),
      15000
    );
    await B.evaluate(() => localStorage.setItem('wp_lc_ahead', '2'));
    await B.evaluate(id => {
      location.hash = '#/details?id=' + id;
    }, e1.Id);
    await B.waitForSelector('.itemDetailPage:not(.hide) .mainDetailButtons .btnPlay', { timeout: 30000 });
    await B.click('.itemDetailPage:not(.hide) .mainDetailButtons .btnPlay');
    const solo9 = await waitFor(
      'B plays E01 from its copy',
      async () => {
        const m = await movie(B);
        return m && m.t > 1 && /^blob:/.test(m.src) ? m : null;
      },
      40000
    );
    const d3 = await waitFor(
      'E03 saved by itself',
      () => copyOf(B, e3.Id).then(r => (r && r.complete ? r : null)),
      120000
    );
    await sleep(5000);
    const after9a = { job: (await lcState(B)).job, e2: await copyOf(B, e2.Id), e4: await copyOf(B, e4.Id) };
    ck(
      "9 two ahead: E01 from its copy brings E03; E02 (watched and deleted here) isn't fetched again, nor E04 (three on)",
      !!solo9 && !!d3 && !after9a.job && !after9a.e2 && !after9a.e4,
      Object.assign({ d3 }, after9a)
    );
    // 9b. ahead while idle: the player closed, Jellyfin's Next Up drives it -- E01-E02 played there,
    //     so Next Up is E03 (saved) and E04 downloads by itself; E05 (three on) doesn't
    const sess9 = (await (await fetch(JF + '/Sessions', { headers: { 'X-Emby-Token': authA.token } })).json()).find(
      s => s.DeviceId === devB
    );
    if (sess9)
      await fetch(JF + '/Sessions/' + sess9.Id + '/Playing/Stop', {
        method: 'POST',
        headers: { 'X-Emby-Token': authA.token }
      });
    await B.evaluate(() => {
      location.hash = '#/home.html';
    });
    const closed = await waitFor(
      "B's player closed",
      () =>
        B.evaluate(
          () =>
            !Array.prototype.some.call(
              document.querySelectorAll('video'),
              v => (v.currentSrc || v.src) && !v.closest('.wp-panel, .wp-float')
            ) || null
        ),
      30000
    );
    // (set both ways: Jellyfin marks a 2-minute episode played whenever it stops, and keeps that across runs)
    for (const e of [e1, e2, e3, e4, e5])
      await fetch(JF + '/Users/' + authB.userId + '/PlayedItems/' + e.Id, {
        method: [e1, e2].includes(e) ? 'POST' : 'DELETE',
        headers: { 'X-Emby-Token': authB.token }
      });
    await B.evaluate(() => localStorage.setItem('wp_lc_idle', 'on'));
    const d4 = await waitFor(
      'E04 saved while idle',
      () => copyOf(B, e4.Id).then(r => (r && r.complete ? r : null)),
      120000
    );
    await sleep(8000);
    ck(
      "9 idle, no video on: from Next Up (E03, saved) two ahead -- E04 downloads by itself, E05 doesn't",
      !!closed && !!d4 && !(await copyOf(B, e5.Id)) && !(await lcState(B)).job,
      { closed, d4 }
    );
    // 9c. the copies list: movies, then the series with its episodes in order
    await B.evaluate(() => window.__wpLocalCopy.open());
    const listed = await waitFor(
      'the series in the list',
      () =>
        B.evaluate(() => {
          const d = document.querySelector('[data-wp-lc="manager"]'),
            g = d && d.querySelector('[data-group^="series:"]');
          return g
            ? {
                group: g.innerText,
                rows: Array.from(d.querySelectorAll('[data-copy]')).map(r => r.querySelector('span').textContent)
              }
            : null;
        }),
      10000
    );
    ck(
      '9 the copies list: the movies, then the series (3 episodes) with its episodes in order',
      !!listed &&
        /WP Show/.test(listed.group) &&
        /3 episodes/.test(listed.group) &&
        listed.rows.length === 5 &&
        /WP Test A/.test(listed.rows[0]) &&
        /WP Test B/.test(listed.rows[1]) &&
        /^S01E01/.test(listed.rows[2]) &&
        /^S01E03/.test(listed.rows[3]) &&
        /^S01E04/.test(listed.rows[4]),
      listed
    );
    // Mark watched, by hand: the episode then goes after the grace period (25 s here)
    const row = id => '[data-wp-lc="manager"] [data-copy="' + id + '"]';
    await B.click(row(e1.Id) + ' [data-lc="watched"]');
    const note1 = await waitFor(
      'E01 marked',
      () =>
        B.evaluate(s => {
          const r = document.querySelector(s + ' small');
          return r && /watched, deleted in \d+ min/.test(r.textContent) ? r.textContent : null;
        }, row(e1.Id)),
      5000
    );
    const gone1 = await waitFor('E01 deleted', () => copyOf(B, e1.Id).then(r => (r ? null : true)), 60000, 1000);
    ck(
      '9 Mark watched on an episode: the list says when it goes, and it goes after the grace period',
      !!note1 && !!gone1,
      note1
    );
    // movies: deleted a set time after watched (a day; 8 s here); Unmark keeps one
    await B.selectOption('[data-wp-lc="manager"] select[name="wp-lc-movies"]', '1');
    await B.evaluate(() => localStorage.setItem('wp_lc_movie_ms', '8000'));
    await B.click(row(iA.Id) + ' [data-lc="watched"]');
    await B.click(row(iB.Id) + ' [data-lc="watched"]');
    await B.click(row(iB.Id) + ' [data-lc="unwatched"]');
    const goneA = await waitFor('movie A deleted', () => copyOf(B, iA.Id).then(r => (r ? null : true)), 30000, 1000);
    await sleep(3000);
    const keptB = await copyOf(B, iB.Id);
    ck(
      '9 movies set to go a day after watched (8 s here): A, marked, goes; B, marked then unmarked, stays',
      !!goneA && !!keptB && keptB.complete && !keptB.watched,
      keptB
    );
    // Delete all, for the series: a second click confirms; every episode copy goes, and the series isn't followed any more
    const delAll = '[data-wp-lc="manager"] [data-group^="series:"] [data-lc="delgroup"]';
    await B.click(delAll);
    const asked = await B.evaluate(s => document.querySelector(s).textContent, delAll);
    await B.click(delAll);
    const allGone = await waitFor(
      "the series' copies deleted",
      () => Promise.all([e3, e4].map(e => copyOf(B, e.Id))).then(r => (r.every(x => !x) ? true : null)),
      15000
    );
    const followed9 = await B.evaluate(sid => {
      const f = (window.__WP_LC_TEST__.st.idx.follow || {})[sid];
      return !!f && !f.off;
    }, e1.SeriesId);
    ck(
      '9 Delete all for the series: asks once more, then every episode copy goes and the series is no longer followed',
      /Delete 2 copies\?/.test(asked) && !!allGone && !followed9,
      { asked, followed9 }
    );
    await closeManager(B);

    // ---- 10. the show's sound on the series page ----
    await B.evaluate(id => {
      location.hash = '#/details?id=' + id;
    }, e1.SeriesId);
    const btn10 = await waitFor(
      'the series page button',
      () =>
        B.evaluate(id => {
          const b = document.querySelector('.itemDetailPage:not(.hide) .wp-lc-btn[data-id="' + id + '"]');
          return b ? b.textContent.trim() : null;
        }, e1.SeriesId),
      30000
    );
    ck(
      "10 the series page has a Party copies button naming the show's sound (English, picked in the player in 8b)",
      btn10 === 'Party copies · English',
      btn10
    );
    await B.click('.itemDetailPage:not(.hide) .wp-lc-btn');
    const menu10 = await waitFor(
      "the show's Sound menu",
      () =>
        B.evaluate(() => {
          const s = document.querySelector('[data-wp-lc="manager"] select[name="wp-lc-show"]');
          return s ? { opts: Array.from(s.options).map(o => o.value + '=' + o.textContent), sel: s.value } : null;
        }),
      20000
    );
    ck(
      '10 its dialog offers the languages the episodes have sound in, with counts, English selected',
      !!menu10 &&
        menu10.sel === 'eng' &&
        menu10.opts.join('|') === "=The server's choice|eng=English — all 5 episodes|jpn=Japanese — all 5 episodes",
      menu10
    );
    await B.selectOption('[data-wp-lc="manager"] select[name="wp-lc-show"]', 'jpn');
    const btn10b = await waitFor(
      'the button follows',
      () =>
        B.evaluate(() => {
          const b = document.querySelector('.itemDetailPage:not(.hide) .wp-lc-btn');
          return b && /Japanese/.test(b.textContent) ? b.textContent.trim() : null;
        }),
      5000
    );
    ck(
      "10 Japanese picked there: it is the show's sound, and the button says so",
      (await showLang()) === 'jpn' && btn10b === 'Party copies · Japanese',
      { lang: await showLang(), btn10b }
    );
    await closeManager(B);
    // an episode's dialog then plans its download in it (E05: not saved; planned in English before, if at all)
    await openManagerFor(B, e5.Id);
    const ep10 = await waitFor(
      'E05 planned in Japanese',
      () =>
        B.evaluate(() => {
          const d = document.querySelector('[data-wp-lc="manager"]');
          const o = d && d.querySelector('select[name="wp-lc-audio"] option:checked');
          return o &&
            /Japanese/.test(o.textContent) &&
            /for the whole show/.test(d.innerText) &&
            d.querySelector('[data-lc="download"]')
            ? o.textContent
            : null;
        }),
      20000
    );
    ck(
      '10 an episode\'s dialog then plans its download in the show\'s sound (Japanese), "for the whole show"',
      !!ep10,
      ep10
    );
    await closeManager(B);

    // ---- 11. downloading ahead while streaming ----
    await B.evaluate(() => {
      const x = window.__WP_LC_TEST__.st.idx;
      x.done = {}; // (8/9 deleted them by hand: not fetched by themselves)
      localStorage.setItem('wp_lc_stream_share', 'on');
      localStorage.setItem('wp_lc_share_calm_ms', '3000');
      localStorage.setItem('wp_lc_share_start_s', '20');
      localStorage.setItem('wp_lc_share_stop_s', '10');
    });
    const synced11 = syncPlayReady(B);
    await B.evaluate(g => ApiClient.joinSyncPlayGroup({ GroupId: g }), gid);
    await waitFor('B back in the group', () => B.evaluate(() => window.__WATCHPARTY_TEST__.state.spGroup), 15000);
    await synced11;
    B.media.length = 0;
    B.tel.length = 0;
    B.fileQs.length = 0;
    await A.evaluate(
      ids => ApiClient.requestSyncPlaySetNewQueue({ PlayingQueue: ids, PlayingItemPosition: 0, StartPositionTicks: 0 }),
      [e4.Id, e5.Id]
    );
    const sh = () =>
      B.evaluate(id => {
        const T = window.__WP_LC_TEST__,
          j = T.st.job;
        return {
          job:
            j && j.itemId === id
              ? { share: !!j.share, state: j.state, bytes: j.shareBytes || 0 }
              : j
                ? { other: j.itemId }
                : null,
          mode: T.share.mode,
          ahead: Math.round(T.share.ahead)
        };
      }, e5.Id);
    const s11 = await waitFor(
      'E05 downloading alongside the stream (mid)',
      async () => {
        const x = await sh();
        return x.job && x.job.share && x.job.state === 'downloading' && x.mode === 'mid' ? x : null;
      },
      60000,
      300
    );
    const pm11 = await playMethodOf(authA.token, devB); // (a stream's src is a blob: too -- hls.js's MediaSource)
    ck(
      '11 B streams E04 (no copy) and, its bank deep enough, E05 downloads alongside it',
      !!s11 && B.media.length > 0 && !!pm11 && pm11.item === e4.Name && pm11.pm !== 'DirectPlay',
      { s11, pm11, media: B.media.length }
    );
    // no abr-lite here: the floor, 0.5 Mbps = 62.5 kB/s. The first chunk lands before any pacing (it
    // can be MBs over localhost: the stream's buffered bytes), so measure from 3 s in; unpaced, the
    // whole 12 MB copy would be down by then
    await sleep(3000);
    const p11a = await sh(),
      t11a = Date.now();
    await sleep(6000);
    const p11 = await sh(),
      rate11 = p11.job && p11a.job ? (p11.job.bytes - p11a.job.bytes) / ((Date.now() - t11a) / 1000) : null;
    ck(
      '11 ...paced in the mid window: about the floor (no pipe estimate here), not full speed',
      !!p11.job && p11.job.share && p11.job.state === 'downloading' && rate11 !== null && rate11 < 100e3,
      { p11a, p11, rate11 }
    );
    ck('11 ...and the party stays in sync while it runs', !!(await inSync(A, B)), await inSync(A, B));
    const dur4 = e4.RunTimeTicks / 1e7,
      far = Math.max(0, dur4 - 25);
    await A.evaluate(t => ApiClient.requestSyncPlaySeek({ PositionTicks: Math.round(t * 1e7) }), far);
    const stop11 = await waitFor(
      'the download stopped by the seek',
      () => lcState(B).then(st => (!st.job ? true : null)),
      15000,
      200
    );
    const part5 = await copyOf(B, e5.Id);
    // (paced, the spell before the seek may not fill one part: nothing committed, nothing to resume)
    ck("11 a group seek out of B's bank stops it at once, unfinished", !!stop11 && !(part5 && part5.complete), {
      part5,
      far,
      dur4
    });
    const d5 = await waitFor(
      'E05 complete',
      () => copyOf(B, e5.Id).then(r => (r && r.complete ? r : null)),
      45000,
      300
    );
    ck('11 once the bank holds the rest of E04, E05 goes on (full speed) and is saved before E04 ends', !!d5, {
      d5,
      fileQs: B.fileQs
    });
    if (CACHE && part5 && part5.bytes > 0)
      ck(
        "11 ...resuming from where the seek stopped it (the server's copy, &from=)",
        B.fileQs.some(q => /[?&]from=[1-9]/.test(q)),
        B.fileQs
      );
    const on4 = await playMethodOf(authA.token, devB); // (still on E04: on to E05 now, as in 8)
    if (on4 && on4.item === e4.Name)
      await A.evaluate(id => ApiClient.requestSyncPlayNextItem({ PlaylistItemId: id }), await playingItem());
    const n11 = await waitFor(
      'E05 from its copy',
      async () => {
        const m = await movie(B);
        const pm = await playMethodOf(authA.token, devB);
        return m && /^blob:/.test(m.src) && pm && pm.item === e5.Name && pm.pm === 'DirectPlay' ? pm : null;
      },
      60000
    );
    ck('11 the group moves on to E05: B plays it from the copy it got while streaming', !!n11, n11);
    await sleep(1500);
    const tel11 = B.tel.map(r => r.action + ':' + (r.action === 'start' ? r.mode : r.reason));
    ck(
      '11 each spell reported to /telemetry (copyshare): mid start, stopped by the seek, tail start, done',
      tel11.join(',') === 'start:mid,stop:seek,start:tail,stop:done' && B.tel.every(r => r.item && r.syncplay === true),
      { tel11, rows: B.tel }
    );
    await B.evaluate(() => localStorage.setItem('wp_lc_stream_share', 'off'));

    // ---- the server's ntfy notices for all of the above ----
    await sleep(1000);
    const titles = notices.map(n => n.title);
    ck(
      'ntfy: the server pushed the copy milestones, on the configured topic',
      [
        'wp-bob started a party copy',
        "wp-bob's party copy is ready",
        'wp-bob is downloading the next episode',
        'wp-bob stopped a party copy'
      ].every(t => titles.indexOf(t) !== -1) && notices.every(n => n.topic === 'wp-e2e'),
      titles
    );
  } catch (e) {
    fails.push('crashed: ' + e.message);
    console.error(e);
  } finally {
    await browser.close().catch(() => {});
    srv.kill();
    ntfy.close();
  }
  for (const [k, n] of pageErrors) log('page error x' + n + ' ' + k);
  console.log(fails.length ? 'LOCALCOPY E2E FAILED: ' + fails.join('; ') : 'LOCALCOPY E2E PASSED');
  process.exit(fails.length ? 1 : 0);
})();
