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
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { Page } from 'playwright';
import type { ItemSource } from '../../web/src/shared/jellyfin.ts';
import { readItem, readItems, readPlaybackInfo } from '../../web/src/shared/jellyfin.ts';
import { shape } from '../../web/src/shared/shape.ts';
import * as L from './lib.ts';

// the episode, made for the run and taken out after it (unfixture: the folder)
const SHOW = '/tv/WP Lines';
const inJellyfin = (...cmd: string[]) => execFileSync('docker', ['exec', L.NAME, ...cmd]);
const unfixture = () => inJellyfin('rm', '-rf', SHOW);
const CUES = 30,
  LENGTH = CUES * 10; // s
const cueAt = (t: number) => (t % 10 >= 1 && t % 10 < 8 ? Math.floor(t / 10) : null);
const cues = Array.from({ length: CUES }, (_, n) => ({ n, on: 10 * n + 1, off: 10 * n + 8 }));
const clock = (s: number) => new Date(s * 1000).toISOString().slice(11, 19);
// a cue's bar, in the 1920x1080 that both picture kinds are made for: its left edge says which
const BAR = { w: 300, h: 80, y: 720 },
  barX = (n: number) => 640 + 15 * n;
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
  const u16 = (n: number) => [n >> 8, n & 255],
    parts: Buffer[] = [];
  const seg = (t: number, type: number, data: number[]) => {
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
  const none = (t: number, count: number) => {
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
    execFileSync('docker', ['exec', '-i', L.NAME, 'sh', '-c', 'cat > /tmp/' + name], { input });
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

const video = async <K extends 'currentTime' | 'paused' | 'readyState' | 'seeking'>(p: Page, what: K) =>
  (
    await p.evaluate(() => {
      const v = document.querySelector<HTMLVideoElement>('#wp-video video');
      return v && { currentTime: v.currentTime, paused: v.paused, readyState: v.readyState, seeking: v.seeking };
    })
  )?.[what];
let shots = 0;
type Kind = 'text' | 'ass' | 'pgs';
/** What lies on the picture: {t, line: the text shown, ass, pgs: the cue whose bar is there, ink: anything at all}. */
async function look(p: Page, name?: string) {
  const t = await video(p, 'currentTime');
  if (t === undefined) throw new Error('no video to look at');
  const png = await p.screenshot(
    process.env.SHOTS && name ? { path: path.join(process.env.SHOTS, `${++shots}-${name}.png`) } : {}
  );
  const seen = await p.evaluate(
    async ({ b64, w0, y0, h0 }) => {
      const im = new Image();
      im.src = 'data:image/png;base64,' + b64;
      await im.decode();
      const c = document.createElement('canvas'),
        g = c.getContext('2d'),
        box = document.getElementById('wp-video')?.getBoundingClientRect(),
        line = document.getElementById('wp-textsubs');
      if (!g || !box || !line) throw new Error('no picture');
      const k = Math.min(box.width / 1920, box.height / 1080), // screen pixels to one of the film's 1920x1080
        left = box.x + (box.width - 1920 * k) / 2,
        top = box.y + (box.height - 1080 * k) / 2;
      c.width = im.width;
      c.height = im.height;
      g.drawImage(im, 0, 0);
      const like = (d: Uint8ClampedArray, i: number, color: number[]) =>
        color.reduce((off, part, n) => off + Math.abs((d[i + n] ?? NaN) - part), 0) < 60;
      const row = g.getImageData(0, Math.round(top + (y0 + h0 / 2) * k), im.width, 1).data;
      const bar = (color: number[]) => {
        const on: number[] = [];
        for (let x = 0; x < im.width; x++) if (like(row, 4 * x, color)) on.push(x);
        const [first] = on;
        return first !== undefined && on.length > w0 * k * 0.9 ? Math.round(((first - left) / k - 640) / 15) : null;
      };
      // where bars and lines go, clear of the pop-ups and the status line
      const part = g.getImageData(left + 600 * k, top + 660 * k, 800 * k, 400 * k).data;
      let ink = 0;
      for (let i = 0; i < part.length; i += 4) if (!like(part, i, [32, 48, 96])) ink++;
      return {
        line: line.getClientRects().length ? line.textContent : '',
        ass: bar([0, 255, 255]),
        pgs: bar([236, 236, 16]),
        ink
      };
    },
    { b64: png.toString('base64'), w0: BAR.w, y0: BAR.y, h0: BAR.h }
  );
  return { t: +t.toFixed(2), ...seen };
}
type Seen = Awaited<ReturnType<typeof look>>;
const shows = (kind: Kind, s: Seen) => {
  const n = cueAt(s.t);
  return s.ink > 100 && (kind === 'text' ? s.line === 'line ' + n : s[kind] === n);
};
/** The film well inside a cue: a screenshot takes a moment. */
async function inCue(p: Page) {
  const well = async () => {
    const t = ((await video(p, 'currentTime')) ?? 0) % 10;
    return t > 1.5 && t < 6;
  };
  await L.until(well, 15000, 100);
  // (what the room says of a pause lies over the picture for a moment)
  await L.until(() => p.evaluate(() => !document.querySelector('.wp-notice')), 10000, 100);
  await L.until(well, 15000, 100);
}
const ready = async (p: Page) => ((await video(p, 'readyState')) ?? 0) >= 3;
const paused = (p: Page, want: boolean, ms = 15000) =>
  L.until(async () => (await video(p, 'paused')) === want && (await ready(p)), ms);
async function drawn(p: Page, kind: Kind, name: string) {
  let s: Seen | null = null;
  const ok = await L.until(
    async () => {
      await inCue(p);
      s = await look(p);
      return shows(kind, s);
    },
    12000,
    300
  );
  if (process.env.SHOTS) await look(p, name.replace(/\W+/g, '-'));
  L.ck(name, !!ok, s);
}
async function pick(p: Page, index: number) {
  await p.click('#wp-avbtn');
  await p.selectOption('#wp-sub', String(index));
  await p.click('#wp-avbtn'); // (its panel would lie over the picture)
}
const clean = async (p: Page, name: string) => {
  const s = await L.until(async () => {
    await inCue(p);
    const x = await look(p);
    return x.ink === 0 ? x : null;
  }, 5000);
  L.ck(name, !!s, s || (await look(p, 'not-clean')));
};
const seekTo = (p: Page, s: number) => p.evaluate(t => window.__wpRoomApp.seekRoom(t), s);
const said = (p: Page) => L.textOf(p, '#wp-msg');
const tracks = (of: ItemSource | undefined) => (of?.MediaStreams || []).filter(s => s.Type === 'Subtitle');

fixture();
const srv = await L.serve();
const browser = await L.launch(L.AUTOPLAY, '--disable-features=HardwareMediaKeyHandling');
let ta: string | undefined, encoding: object | undefined;
const saveEncoding = (body: object) =>
  L.jf('/System/Configuration/encoding', ta, { method: 'POST', body: JSON.stringify(body) });
try {
  ta = await L.login('wp-alice');
  encoding = await L.ask(shape({}, {}), '/System/Configuration/encoding', ta);
  await saveEncoding({ ...encoding, EnableSubtitleExtraction: false });
  await L.jf('/Library/Refresh', ta, { method: 'POST' });
  const ep = await L.until(
    async () => {
      const all = '/Items?Recursive=true&IncludeItemTypes=Episode&Fields=MediaSources&searchTerm=Lines',
        e = (await L.ask(readItems, all, ta)).Items?.[0];
      return e && tracks(e.MediaSources?.[0]).length === 3 ? e : null;
    },
    90000,
    1000
  );
  const [TEXT, ASS, PGS] = tracks(ep?.MediaSources?.[0]).map(s => s.Index);
  if (!ep || TEXT === undefined || ASS === undefined || PGS === undefined) throw new Error('no fixture');

  const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  const A = await ctx.newPage();
  const streams: string[] = [];
  let offer: ReturnType<typeof tracks> = []; // the last one: the room asks again when Jellyfin first offers a file this browser can't play as it is
  A.on('response', r => {
    if (/\/PlaybackInfo/.test(r.url()))
      void r.json().then((x: unknown) => {
        offer = tracks(readPlaybackInfo(x)?.MediaSources?.[0]);
      });
  });
  A.on('request', r => {
    if (/\/master\.m3u8/.test(r.url())) streams.push(r.url());
  });
  await L.signIn(A, ta, srv.url + '/room?item=' + ep.Id, L.NO_SHARE);
  await L.until(() => ready(A), 30000);
  L.ck(
    'fixture: streamed, and Jellyfin names a file for the PGS track alone',
    streams.length > 0 && offer.map(s => !!s.DeliveryUrl).join() === 'false,false,true',
    offer.map(s => [s.Codec, s.DeliveryUrl])
  );
  await A.click('#wp-pp');
  await seekTo(A, 20); // (not where the account was in it)
  await pick(A, -1); // (Jellyfin's default for the account may be any of them)
  await clean(A, 'Off from the start: a clean picture');

  let at = 40;
  const kinds: [Kind, number][] = [
    ['text', TEXT],
    ['ass', ASS],
    ['pgs', PGS]
  ];
  for (const [kind, index] of kinds) {
    await pick(A, index);
    await drawn(A, kind, kind + ': drawn while it plays');
    await seekTo(A, (at += 62));
    await L.until(async () => ((await video(A, 'currentTime')) ?? 0) >= at && !(await video(A, 'seeking')), 15000);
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
  const kept = await L.until(
    async () => (await L.ask(readItem, '/Items/' + ep.Id, ta)).MediaSources?.[0]?.DefaultSubtitleStreamIndex === TEXT,
    30000,
    1000
  );
  L.ck('reload: Jellyfin has the text subtitle for the account', !!kept);
  streams.length = 0;
  await A.reload();
  if (!(await paused(A, false, 8000))) await A.click('#wp-pp'); // (the room may have stopped with its only viewer away)
  await paused(A, false);
  await drawn(A, 'text', 'reload: the text subtitle is on again');
  await pick(A, -1);
  await clean(A, "reload: Off is a clean picture: it isn't in the video");
  L.ck(
    'reload: Jellyfin was asked for no subtitle in the picture',
    streams.length > 0 && !streams.some(u => /SubtitleStreamIndex=/i.test(u)),
    streams.map(u => /Subtitle\w+=[^&]*/gi.exec(u)?.[0] ?? 'none')
  );

  // a file that is slow, and one that fails
  const file = new RegExp(`/Subtitles/${PGS}/`);
  let letGo = () => {};
  await ctx.route(file, async r => {
    await new Promise<void>(go => {
      letGo = go;
    });
    await r.continue();
  });
  await pick(A, PGS);
  const late = await L.until(
    () =>
      A.evaluate(() => [...document.querySelectorAll('.wp-notice')].some(n => /subtitles ready/.test(n.textContent))),
    6000
  );
  L.ck('slow: the page says the subtitles are on their way', !!late);
  letGo();
  await drawn(A, 'pgs', 'slow: drawn once they are here');
  await ctx.unroute(file);
  await pick(A, -1);
  await ctx.route(file, r => r.fulfill({ status: 500, body: '' }));
  await pick(A, PGS);
  L.ck(
    'failed: the page says so',
    !!(await L.until(async () => /failed to load/.test(await said(A)), 5000)),
    await said(A)
  );
  await pick(A, TEXT);
  L.ck('failed: the next pick takes that away', !(await said(A)), await said(A));
  await drawn(A, 'text', 'failed: and is drawn');
} catch (e) {
  L.crashed(e);
} finally {
  await browser.close();
  srv.stop();
  unfixture();
  if (encoding) await saveEncoding(encoding).catch(e => L.ck("Jellyfin's setting is back", false, String(e)));
  if (ta) await L.jf('/Library/Refresh', ta, { method: 'POST' }).catch(() => {});
}
L.finish('subtitles', srv);
