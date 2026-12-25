// End-to-end: the sound picked in the party room is the sound heard (production 2026-11-10, room
// "Show A / Show B": Show A S2's dual-audio MKVs, Japanese first and English flagged default, played Japanese under
// "English - Default", and every pick played the track picked before it).
// REAL watchparty (watchparty_server.py) serving web/room.html, the REAL throwaway Jellyfin
// (throwaway_jellyfin.sh), one headless Chrome. The fixture is an episode with two
// sound tracks that are pure tones: track 1 Japanese 440 Hz (not default), track 2 English 1760 Hz
// (flagged default), like the dual-audio files. Each load's <video> goes through an AnalyserNode, so the
// tone that comes out says which track plays. Checks, for no pick and then picks 1, 2, 1:
//   - the tone heard is the track the menu shows, and a pick's tone is the pick's
// Not in run-tests.sh: .github/workflows/e2e.yml runs it (~1 min). By hand, with Docker:
//   bash tests/e2e_jellyfin/throwaway_jellyfin.sh
//   node tests/e2e_room/audio_tracks.ts
// It adds "WP Tones" (Season 01) to the throwaway's /tv with the container's own ffmpeg, and takes it
// out again when done, so the other e2e tests find the throwaway's library as they left it. HEADED=1
// shows the browser.
import { execFileSync } from 'node:child_process';
import type { Page } from 'playwright';
import type { Item } from '../../web/src/shared/jellyfin.ts';
import { readItems } from '../../web/src/shared/jellyfin.ts';
import * as L from './lib.ts';

declare global {
  interface Window {
    /** What each <video> that was listened to goes through. */
    __tones?: { ctx: AudioContext; seen: WeakMap<HTMLVideoElement, AnalyserNode> };
  }
}
// the two-tone episode, made for the run and taken out after it (unfixture: the folder and a library scan)
const SHOW = '/tv/WP Tones';
const inJellyfin = (...cmd: string[]) => execFileSync('docker', ['exec', L.NAME, ...cmd]);
function unfixture() {
  inJellyfin('rm', '-rf', SHOW);
}
function fixture() {
  // (there whole or not at all, as throwaway_jellyfin.sh's own films are: half of one, left by a run that was
  // stopped, is a film no scan can read, and no `up` would finish again)
  inJellyfin(
    'bash',
    '-euc',
    `mkdir -p "$1"
    f="$1/WP Tones - S01E01 - Tones.mkv"
    /usr/lib/jellyfin-ffmpeg/ffmpeg -nostdin -v error -y -f lavfi -i testsrc=size=640x360:rate=24 \\
      -f lavfi -i sine=f=440:sample_rate=48000 -f lavfi -i sine=f=1760:sample_rate=48000 -t 120 \\
      -map 0:v -map 1:a -map 2:a -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 48 -c:a libopus -b:a 64k \\
      -metadata:s:a:0 language=jpn -metadata:s:a:1 language=eng -disposition:a:0 0 -disposition:a:1 default \\
      -f matroska "$f.part"
    mv "$f.part" "$f"`,
    'fixture',
    SHOW + '/Season 01'
  );
}

// the room's current <video>, through an analyser: which tone is louder (440 = track 1, 1760 = track 2)
const tone = (p: Page) =>
  p.evaluate(async () => {
    const v = document.querySelector<HTMLVideoElement>('#wp-video video');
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
    const at = (f: number) => d[Math.round((f * an.fftSize) / T.ctx.sampleRate)] ?? NaN;
    const lo = at(440),
      hi = at(1760);
    return lo > hi + 20 ? 1 : hi > lo + 20 ? 2 : 'unclear ' + lo.toFixed(0) + '/' + hi.toFixed(0);
  });
const shown = (p: Page) => p.$eval('#wp-audio', (s: HTMLSelectElement) => (s.selectedOptions[0] ? +s.value : null));
const how = (p: Page) =>
  p.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('#wp-video video');
    return v ? (v.currentSrc || '').slice(0, 5) : '';
  });

fixture();
const tracks = (e: Item | null) => (e?.MediaSources?.[0]?.MediaStreams || []).filter(s => s.Type === 'Audio');

const srv = await L.serve();
const browser = await L.launch(L.AUTOPLAY);
try {
  const ta = await L.login('wp-alice');
  await L.jf('/Library/Refresh', ta, { method: 'POST' });
  const ep = await L.until(
    async () => {
      const all = '/Items?Recursive=true&IncludeItemTypes=Episode&Fields=MediaSources&searchTerm=Tones',
        e = (await L.ask(readItems, all, ta)).Items?.[0];
      return e && tracks(e).length === 2 ? e : null;
    },
    90000,
    1000
  );
  L.ck(
    'fixture: the two-tone episode, Japanese first, English flagged',
    !!ep &&
      tracks(ep)
        .map(s => s.Language + (s.IsDefault ? '*' : ''))
        .join(',') === 'jpn,eng*',
    tracks(ep).map(s => [s.Index, s.Language, !!s.IsDefault])
  );
  if (!ep) throw new Error('no fixture');
  const [jpn, eng] = tracks(ep).map(s => s.Index);
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  const A = await ctx.newPage();
  await L.signIn(A, ta, srv.url + '/room?item=' + ep.Id, L.NO_SHARE);
  await L.until(
    () =>
      A.evaluate(() => {
        const v = document.querySelector<HTMLVideoElement>('#wp-video video');
        return v && v.readyState >= 3;
      }),
    30000
  );
  await A.click('#wp-pp');
  const heard = async () =>
    L.until(
      async () => {
        const t = await tone(A);
        return t === 1 ? { track: jpn } : t === 2 ? { track: eng } : null;
      },
      30000,
      500
    );
  // none picked: whatever Jellyfin's default is for the account, the menu shows what plays
  const t0n = await heard(),
    m0 = await shown(A);
  L.ck('no pick: the menu shows the track heard', t0n?.track !== undefined && t0n.track === m0, {
    heard: t0n?.track,
    menu: m0,
    via: await how(A)
  });
  for (const pick of [jpn, eng, jpn]) {
    if (await A.isHidden('#wp-avpop')) await A.click('#wp-avbtn');
    await A.selectOption('#wp-audio', String(pick));
    await L.sleep(1500);
    await L.until(
      () =>
        A.evaluate(() => {
          const v = document.querySelector<HTMLVideoElement>('#wp-video video');
          return v && !v.paused && v.readyState >= 3;
        }),
      30000
    );
    const t = await heard(),
      m = await shown(A);
    L.ck(
      'pick ' + pick + ' (' + (pick === jpn ? 'Japanese' : 'English') + '): heard and shown',
      t?.track !== undefined && t.track === pick && m === pick,
      { heard: t?.track, menu: m, via: await how(A) }
    );
  }
} catch (e) {
  L.crashed(e);
} finally {
  await browser.close();
  srv.stop();
  unfixture();
  try {
    const ta = await L.login('wp-alice');
    await L.jf('/Library/Refresh', ta, { method: 'POST' });
    const gone = await L.until(
      async () => !(await L.itemIds('Recursive=true&IncludeItemTypes=Series&searchTerm=Tones', ta)).length,
      60000,
      1000
    );
    L.ck('the fixture is out of the throwaway again', !!gone);
  } catch (e) {
    L.ck('the fixture is out of the throwaway again', false, String(e));
  }
}
L.finish('audio_tracks', srv);
