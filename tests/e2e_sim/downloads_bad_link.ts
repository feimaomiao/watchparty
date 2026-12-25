// 2026-11-09: a viewer's link (~4-5 Mbps) dropped for seconds every few minutes, and their party
// copies failed ("Download failed: network error") or hung (fixed 34d5323: a cut keeps what came
// down and resumes, a silent connection is ended after 45 s, the tries start again whenever bytes
// arrived). An episode downloads ahead in a party room over a link that does the same, scaled down
// so a run takes minutes: parts of 1-2 MiB take 4-8 s (production: 32 MiB, about a minute), with a
// fault every 10-20 s (production: every few minutes).
//   cuts   (default) the link goes down 2-4 s: the download in flight is reset, new requests fail
//   hangs  the download in flight goes silent for good (a half-open connection); the link is fine
//   night  the whole link at once, as it is in life: downloads, requests and the room's socket, for
//          3 s, 3 s, then 12 s (long enough for the server to close the room socket), again and again
//   conv   (default) mkv + AC3: the copy is Jellyfin's conversion, read from watchparty's cache
//   plain  an mp4 show: the copy is the original straight from Jellyfin, checked byte for byte
//          against the server's file
//   node tests/e2e_sim/downloads_bad_link.ts [cuts|hangs|night] [conv|plain]      (lib.ts has the setup)
import { execFileSync } from 'node:child_process';
import { flag, number, shape, text } from '../../web/src/shared/shape.ts';
import * as L from './lib.ts';
import { Browser } from './cdp.ts';
import { flaky } from './flaky.ts';

const profile = process.argv[2] || 'cuts',
  kind = process.argv[3] || 'conv',
  port = L.freePort();
// the link's speed (bytes/s), the part size, and how much longer between faults (conv: a 15 MB episode)
const RATE = kind === 'conv' ? 125000 : 500000,
  PART = kind === 'conv' ? 1048576 : 2097152,
  SLOW = kind === 'conv' ? 2 : 1;
const SCOPE = profile === 'night' ? 'all' : 'dl';
const readRow = shape(
  { type: text },
  {
    action: text,
    reason: text,
    mb: number,
    fromMb: number,
    retries: number,
    stalls: number,
    rateKbps: number,
    cuts: text,
    waitMs: number,
    page: text,
    proto: text,
    paced: flag
  }
);
const pJ = await flaky(L.JF, { rate: RATE, scope: SCOPE });
const srv = await L.startServer(port, pJ.url);
const pW = await flaky(srv.url, { rate: RATE, scope: SCOPE });
const br = await Browser.launch({ headless: true });
let bad = 1,
  stop = false;
try {
  const ta = await L.login('wp-alice'),
    tb = await L.login('wp-bob');
  await L.clearPlayed([tb]);
  const movieA = await L.itemId(ta, 'WP Test A', 'Movie');
  const B = await br.newTab('about:blank');
  await L.openRoom(B, tb, pW.url + '/room?item=' + movieA);
  await L.until(async () => ((await L.state(B)).rs ?? 0) >= 3, 30000);
  await L.setting(B, 'wp_lc_ahead', '1');
  await B.eval(part => {
    localStorage.setItem('wp_lc_room_quiet_ms', '1000');
    localStorage.setItem('wp_lc_partsize', String(part));
    localStorage.setItem('wp_lc_stall_ms', '8000');
  }, PART);
  const term = kind === 'conv' ? 'WP Show' : 'WP Plain';
  const next = await L.addShow(B, term);
  L.ck('the show is in the room, with a next episode to download', !!next, next);
  if (!next) throw new Error('nothing to download');
  const look = () =>
    B.eval(id => {
      const T = window.__WP_LC_TEST__,
        st = T && T.st;
      if (!st || !st.idx) return null;
      const j = st.job,
        r = st.idx.copies[id];
      return {
        job: j
          ? {
              state: j.state,
              bytes: j.sink ? j.sink.bytes() : j.rec ? j.rec.bytes : 0,
              drops: j.drops || 0,
              stalls: j.stalls || 0
            }
          : null,
        note: st.note || '',
        rec: r
          ? {
              bytes: r.bytes,
              parts: (r.parts || []).length,
              complete: !!r.complete,
              expected: r.expected || r.estimate || 0,
              kind: r.kind
            }
          : null,
        status: window.__wpLocalCopy.status(id).state,
        bar: document.getElementById('wp-dl')?.textContent || ''
      };
    }, next);
  const started = await L.until(
    async () => {
      const s = await look();
      return s && s.job && s.job.state === 'downloading' && s.job.bytes > 0 ? s : null;
    },
    60000,
    500
  );
  L.ck('the download started', !!started, started || (await look()));
  const tStart = Date.now(),
    link = kind === 'conv' ? pW : pJ;
  // the bad link
  let faults = 0;
  void (async () => {
    if (profile === 'clean') return;
    await L.sleep(5000 * SLOW);
    while (!stop) {
      faults++;
      if (profile === 'night') {
        const ms = faults % 3 ? 3000 : 12000;
        await Promise.all([pJ.down(ms, 'cut'), pW.down(ms, 'cut')]);
      } // the whole link: downloads, requests, the room's socket
      else if (profile === 'cuts') await link.down(2000 + Math.random() * 2000, 'cut');
      else if (profile === 'stalls') await link.down(4000, 'stall');
      else link.hang();
      await L.sleep((profile === 'hangs' ? 16000 + Math.random() * 6000 : 8000 + Math.random() * 4000) * SLOW);
    }
  })();
  // what the viewer's browser does about it
  let last = '',
    jobs = 0,
    hadJob = true,
    lastBytes = 0,
    lastMove = Date.now(),
    outcome = 'TIMEOUT',
    s = await look();
  const notes: string[] = [];
  const LIMIT = 900000;
  while (Date.now() - tStart < LIMIT) {
    const now = await look().catch(() => null);
    if (!now) {
      await L.sleep(1000);
      continue;
    }
    s = now;
    const key =
      (s.job ? s.job.state + '/' + s.job.drops + '/' + s.job.stalls : 'nojob') + '|' + s.status + '|' + s.note;
    if (key !== last) {
      last = key;
      L.log(
        '     ',
        JSON.stringify({
          job: s.job,
          copy: s.status,
          held: s.rec && +(s.rec.bytes / 1e6).toFixed(1),
          note: s.note.slice(0, 90),
          faults
        })
      );
    }
    if (s.note && notes[notes.length - 1] !== s.note) notes.push(s.note);
    if (s.job && !hadJob) jobs++;
    hadJob = !!s.job;
    const b = s.job ? s.job.bytes : s.rec ? s.rec.bytes : 0;
    if (b !== lastBytes) {
      lastBytes = b;
      lastMove = Date.now();
    }
    if (s.status === 'done') {
      outcome = 'done';
      break;
    }
    if (Date.now() - lastMove > 120000) {
      outcome = s.job ? 'STUCK (a job, no bytes for 2 min)' : 'GAVE UP (no job, nothing for 2 min)';
      break;
    }
    await L.sleep(1000);
  }
  stop = true;
  if (!s) throw new Error('the page never said how the download goes');
  const secs = Math.round((Date.now() - tStart) / 1000);
  const size = s.rec ? (s.rec.complete ? s.rec.bytes : s.rec.expected) : 0;
  const reqs = link.link.dlRequests;
  L.ck(
    'the episode finishes downloading over the bad link (2026-11-09: it failed, or hung)',
    outcome === 'done' && faults >= 3,
    {
      outcome,
      secs,
      faults,
      cleanSecs: Math.round(size / RATE),
      heldMB: s.rec && +(s.rec.bytes / 1e6).toFixed(1),
      ofMB: +(size / 1e6).toFixed(1),
      note: s.note
    }
  );
  L.ck('nothing was downloaded twice (a cut keeps what came down)', size > 0 && link.link.dlBytes <= size * 1.02, {
    sentMB: +(link.link.dlBytes / 1e6).toFixed(1),
    fileMB: +(size / 1e6).toFixed(1)
  });
  L.note('what it cost', {
    requests: reqs.length,
    sentMB: +(link.link.dlBytes / 1e6).toFixed(1),
    fileMB: +(size / 1e6).toFixed(1),
    wastedPct: size ? Math.round((link.link.dlBytes / size - 1) * 100) : null,
    jobsStarted: jobs + 1,
    ranges: reqs
      .map(c => (c.range || 'whole').replace('bytes=', ''))
      .slice(0, 40)
      .join(' ')
  });
  L.note('what the viewer was told', notes.slice(-4));
  if (outcome === 'done' && kind === 'plain') {
    const h = await B.eval(async id => {
      const st = window.__WP_LC_TEST__.st,
        r = st.idx?.copies[id];
      if (!r) throw new Error('no copy of ' + id);
      const rootd = await (await navigator.storage.getDirectory()).getDirectoryHandle('watchparty-copies'),
        d = await rootd.getDirectoryHandle(r.dir);
      const files: File[] = [];
      for (let i = 0; i < r.parts.length; i++)
        files.push(await (await d.getFileHandle('part-' + ('00' + i).slice(-3) + '.bin')).getFile());
      const buf = await new Blob(files).arrayBuffer();
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
    }, next);
    const me = await L.ask(shape({ Id: text }, {}), '/Users/Me', tb),
      item = await L.ask(shape({ Path: text }, {}), '/Items/' + next + '?userId=' + me.Id, tb);
    const src = String(execFileSync('docker', ['exec', L.NAME, 'sha256sum', item.Path])).slice(0, 64);
    L.ck("the copy is byte for byte the server's file", h === src, {
      copy: h.slice(0, 12),
      server: src.slice(0, 12)
    });
  }
  if (profile === 'night') {
    const page = await L.state(B);
    L.ck('the room page is connected again at the end', !/Reconnect/.test(page.status), {
      status: page.status,
      silentCloses: srv.grep(/closing a silent/).length
    });
  }
  // what ended each attempt (2026-11-10: 37 retries in one download, and no word on why)
  const rows = srv
    .telemetry()
    .map(readRow)
    .filter(r => r?.type === 'copy');
  const row = rows.filter(r => r?.action === 'done').pop(),
    { retries = 0, waitMs = 0 } = row || {},
    cuts = (row?.cuts || '').split(';').filter(Boolean);
  L.note("the copy row's cuts", {
    cuts: row?.cuts,
    retries: row?.retries,
    waitedS: Math.round(waitMs / 1000),
    page: row?.page,
    proto: row?.proto,
    paced: row?.paced
  });
  if (profile !== 'clean') {
    L.ck(
      'the copy row says what ended each attempt it resumed after',
      retries > 0 &&
        cuts.length === Math.min(retries, 30) &&
        cuts.every(c => /^\d+\+\d+:(connect|body|write|stall|http\d+)(\/[A-Za-z]+)?:[\d.]+:h?o?e?[nrx]?$/.test(c)) &&
        waitMs > 0,
      cuts.length
    );
    const kinds = cuts.map(c => c.split(':')[1] ?? ''),
      flags = cuts.map(c => c.split(':')[3] ?? '');
    if (profile === 'hangs')
      L.ck(
        'a silent connection is told apart: every cut is our own stall check',
        kinds.every(k => k === 'stall'),
        kinds
      );
    else
      L.ck(
        'a reset shows as the answer breaking off, or no answer',
        kinds.every(k => k === 'body' || k === 'connect') && kinds.indexOf('body') >= 0,
        kinds
      );
    if (profile === 'night')
      L.ck(
        "the whole link down: this server didn't answer either (x) at some cut",
        flags.some(f => /x$/.test(f)),
        flags
      );
    else
      L.ck(
        'only the downloads cut: this server answered at every cut (n or r, never x)',
        flags.every(f => /[nr]$/.test(f)),
        flags
      );
  }
  L.note(
    'telemetry copy rows',
    rows.map(r => ({
      action: r?.action,
      reason: r?.reason,
      mb: r?.mb,
      fromMb: r?.fromMb,
      retries: r?.retries,
      stalls: r?.stalls,
      kbps: r?.rateKbps
    }))
  );
  L.note(
    'server log',
    srv
      .grep(/copy slot|copy cache/)
      .map(l =>
        l
          .replace(/ user=\S+/, '')
          .replace(/item=\S+ /, '')
          .slice(0, 170)
      )
      .slice(-8)
  );
  bad = L.summary('downloads_bad_link ' + profile + ' ' + kind);
} catch (e) {
  console.error('ERROR', e);
} finally {
  stop = true;
  await br.close();
  pJ.close();
  pW.close();
  srv.stop();
}
process.exit(bad ? 1 : 0);
