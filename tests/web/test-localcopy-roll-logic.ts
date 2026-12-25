// Movies in pieces (web/src/copies/), the pure helpers. Run: node tests/web/test-localcopy-roll-logic.ts
import fs from 'node:fs';
import path from 'node:path';
import type { Frag } from '../../web/src/copies/index-file.ts';
import { mseFix } from '../../web/src/copies/mse.ts';
import { quietRead } from '../../web/src/copies/quiet-read.ts';
import {
  ROLL_URGENT_S,
  allHere,
  fragAt,
  playlist,
  rollBudget,
  rollGo,
  rollPace,
  rollPlan,
  rollWhyOf,
  wholeRec
} from '../../web/src/copies/roll-plan.ts';
import type { Parts, Pieces } from '../../web/src/copies/roll-plan.ts';
import { PIECES_SAFE_S } from '../../web/src/shared/buffer.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { CodedError } from '../../web/src/shared/errors.ts';
import { there } from './typed.ts';

let failures = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
// async: an await that never settles would end the run early and quietly; that is a failure too
let reachedEnd = false;
process.on('exit', () => {
  if (reachedEnd) return;
  console.error(`ended before the last test (${failures} failure(s) so far)`);
  process.exitCode = 1;
});

// shared/buffer.ts has the one the call and the room go by
eq('ROLL_URGENT_S', ROLL_URGENT_S, PIECES_SAFE_S);

// the fixture is shaped like Jellyfin's conversion (frag_keyframe+empty_moov+delay_moov): 8 fragments of 1 s
const body = fs.readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'frag.mp4'));
type Box = [type: string, at: number, size: number];
function top(buf: Buffer): Box[] {
  const out: Box[] = [];
  let o = 0;
  while (o + 8 <= buf.length) {
    const n = buf.readUInt32BE(o);
    out.push([buf.toString('latin1', o + 4, o + 8), o, n]);
    o += n;
  }
  return out;
}
const boxes = top(body),
  moofs = boxes.filter(b => b[0] === 'moof'),
  after = (box: Box) => there(boxes[boxes.indexOf(box) + 1]);

// ---- mseFix: the same bytes' length, no base-data-offset, default-base-is-moof ----
{
  const moof = there(moofs[2]),
    [, off, n] = moof,
    mdat = after(moof);
  const ab = body.buffer.slice(body.byteOffset + off, body.byteOffset + off + n + mdat[2]);
  const before = Buffer.from(ab.slice(n)); // the mdat: untouched
  eq('mseFix patches both trafs', mseFix(ab, off), 2);
  const b = Buffer.from(ab),
    kids: [type: string, size: number][] = [];
  let p = 8;
  while (p < n) {
    const sz = b.readUInt32BE(p);
    kids.push([b.toString('latin1', p + 4, p + 8), sz]);
    p += sz;
  }
  eq('the moof keeps its size', b.readUInt32BE(0), n);
  const traf = kids.findIndex(k => k[0] === 'traf'),
    tp = 8 + kids.slice(0, traf).reduce((a, k) => a + k[1], 0);
  const tf = tp + 8,
    flags = b.readUInt32BE(tf + 8) & 0xffffff;
  eq('tfhd: base-data-offset gone, default-base-is-moof set', [flags & 1, !!(flags & 0x020000)], [0, true]);
  eq(
    'a free box after the tfhd fills its 8 bytes',
    b.toString('latin1', tf + b.readUInt32BE(tf) + 4, tf + b.readUInt32BE(tf) + 8),
    'free'
  );
  eq('the mdat is untouched', Buffer.from(ab.slice(n)).equals(before), true);
  eq('patched twice: nothing more to do', mseFix(ab, off), 0);
  eq('the init (ftyp+moov) has no traf', mseFix(body.buffer.slice(body.byteOffset, body.byteOffset + 1355), 0), 0);
}

// ---- fragAt + playlist ----
const ix = { init: 1355, frags: moofs.map((m, k): Frag => [m[1], m[2] + after(m)[2], k, 1]), done: false };
eq('fragAt: before the first', fragAt(ix.frags, -1), -1);
eq(
  'fragAt: on a start, between, past the end',
  [fragAt(ix.frags, 3), fragAt(ix.frags, 3.5), fragAt(ix.frags, 99)],
  [3, 3, 7]
);
{
  const pl = playlist(ix, 'https://x.invalid/m.mp4').split('\n');
  eq(
    'playlist: an EVENT one until done',
    pl.includes('#EXT-X-PLAYLIST-TYPE:EVENT') && !pl.includes('#EXT-X-ENDLIST'),
    true
  );
  eq('playlist: the init by range', pl.includes('#EXT-X-MAP:URI="https://x.invalid/m.mp4",BYTERANGE="1355@0"'), true);
  eq('playlist: one range per fragment', pl.filter(l => l.startsWith('#EXT-X-BYTERANGE:')).length, 8);
  eq(
    'playlist: the first fragment',
    pl[pl.indexOf('#EXTINF:1.000,') + 1],
    '#EXT-X-BYTERANGE:' + there(ix.frags[0])[1] + '@1355'
  );
  const done = playlist({ ...ix, done: true }, 'u').split('\n');
  eq(
    'playlist: VOD with ENDLIST once done',
    [done.includes('#EXT-X-PLAYLIST-TYPE:VOD'), done.includes('#EXT-X-ENDLIST')],
    [true, true]
  );
}

// ---- rollPlan: a 2-hour movie at ~5 Mbps, 2 s fragments of ~1.25 MB, 32 MiB parts ----
const P = 32 * 1048576,
  FR = 1250000,
  N = 3600;
const size = 1300 + N * FR + 5000;
const movie: Pieces = { init: 1300, frags: [], end: size, size, done: true };
for (let k = 0; k < N; k++) movie.frags.push([1300 + k * FR, FR, k * 2, 2]);
const parts = Math.ceil(size / P); // 135
const held = (from: number, to: number) => {
  const o: Parts = dict();
  for (let i = from; i <= to; i++) o[i] = i === parts - 1 ? size - i * P : P;
  return o;
};
const base = { ix: movie, part: P, backS: 120, budget: 10 * P };
{
  const p = rollPlan({ ...base, pos: 0, held: dict() });
  eq(
    'start: the window is the budget, from part 0, nearest first',
    [p.at, p.from, p.to, p.want.slice(0, 3), p.want.length],
    [0, 0, 9, [0, 1, 2], 10]
  );
  eq('start: nothing here yet, nothing to drop', [p.aheadS, p.drop], [0, []]);
}
{
  // an hour in: 3600 s -> byte 1300 + 1800*FR = part 67; ROLL_BACK_S (120 s) behind -> part 64
  const p = rollPlan({ ...base, pos: 3600, held: held(60, 70) });
  eq('an hour in: from the back window, the budget ahead', [p.at, p.from, p.to], [67, 64, 73]);
  eq('an hour in: the parts played long ago go', p.drop, [60, 61, 62, 63]);
  eq('an hour in: only the end of the window is wanted', p.want, [71, 72, 73]);
  eq(
    'an hour in: what is here ahead, in seconds (parts 67-70 end at byte 71*P)',
    Math.round(p.aheadS),
    Math.round(((71 * P - 1300) / FR) * 2 - 3600 - 2)
  );
}
{
  // a seek far ahead: the old window is all dropped, the new one wanted from the seek on
  const p = rollPlan({ ...base, pos: 6000, held: held(64, 73) });
  eq('seek ahead: everything held is outside, all of it goes', p.drop, [64, 65, 66, 67, 68, 69, 70, 71, 72, 73]);
  eq('seek ahead: the part of the seek first', [p.want[0], p.at, p.aheadS], [p.at, 111, 0]);
}
{
  // near the end: the window stops at the last part
  const p = rollPlan({ ...base, pos: 7150, held: dict() });
  eq('the end: no part past the last', [p.to, p.want.at(-1)], [parts - 1, parts - 1]);
}
{
  // a tiny budget still holds the room's part and two ahead
  const p = rollPlan({ ...base, pos: 3600, held: dict(), budget: P });
  eq("a tiny budget: the room's part and two ahead", [p.from, p.to], [67, 69]);
}
{
  // still converting: only parts the server has whole are wanted; the rest counted missing
  const conv = { ...movie, done: false, frags: movie.frags.slice(0, 200), end: 1300 + 200 * FR };
  const p = rollPlan({ ...base, ix: conv, pos: 0, held: dict() });
  eq('converting: only whole parts the server has', [p.want, p.missing], [[0, 1, 2, 3, 4, 5, 6], 10]);
  eq('converting: the front in seconds', p.frontS, 400);
  eq('done: no front', rollPlan({ ...base, pos: 0, held: dict() }).frontS, Infinity);
}

// ---- a whole movie (2026-11-24): all of it, nothing dropped, while it fits ----
{
  const W = { ...base, whole: true, budget: size };
  const p = rollPlan({ ...W, pos: 3600, held: held(0, 2) });
  eq(
    'whole: from the room on, then what is behind it',
    [p.whole, p.want[0], p.want.length, p.want.slice(-2), p.drop],
    [true, 67, parts - 3, [65, 66], []]
  );
  eq(
    'whole: a fetch goes on until it is all here',
    [rollGo(p, false), rollGo({ ...p, want: [] }, false)],
    [true, false]
  );
  eq('whole: all here, nothing to do', rollPlan({ ...W, pos: 3600, held: held(0, parts - 1) }).want, []);
  const no = rollPlan({ ...W, pos: 3600, held: held(60, 70), budget: 10 * P });
  eq(
    'whole: more than the storage: the window, and how much it needs',
    [no.whole, no.from, no.to, no.drop, no.need],
    [false, 64, 73, [60, 61, 62, 63], size]
  );
  const conv = { ...movie, done: false, frags: movie.frags.slice(0, 200), end: 1300 + 200 * FR, size: 0 };
  const c = rollPlan({ ...W, ix: conv, pos: 100, held: dict(), estimate: size });
  eq('whole: converting: what the server has', [c.whole, c.want], [true, [1, 2, 3, 4, 5, 6, 0]]);
  eq(
    'whole: converting: an estimate over the storage: the window',
    rollPlan({ ...W, ix: conv, pos: 0, held: dict(), estimate: size + 1 }).whole,
    false
  );
  const rec = {
    itemId: 'm',
    name: 'M',
    ver: 'v',
    dir: 'd',
    size,
    runTicks: 7,
    added: 1,
    parts: held(0, parts - 1),
    copy: { msId: 's', audio: { index: 1 }, container: 'mp4' }
  };
  eq(
    'allHere',
    [
      allHere(rec, P),
      allHere({ ...rec, parts: held(0, parts - 2) }, P),
      allHere({ ...rec, size: 0 }, P),
      allHere(null, P)
    ],
    [true, false, false, false]
  );
  const w = wholeRec(rec, P, 99);
  eq(
    'wholeRec: a complete copy of its parts, in order',
    [
      w.complete,
      w.parts.length,
      w.parts.reduce((a, b) => a + b, 0),
      w.bytes,
      w.pre,
      w.dir,
      w.msId,
      w.kind,
      w.ver,
      w.type
    ],
    [true, parts, size, size, 'p', 'd', 's', 'convert', 'v', 'Movie']
  );
}

// ---- rollGo: bursts ----
{
  const mk = (want: number[], missing: number) => ({ want, missing, at: 0, to: 9 });
  eq('nothing wanted: no fetch', rollGo(mk([], 0), true), false);
  eq('a burst goes on while anything is wanted', rollGo(mk([9], 1), true), true);
  eq("full but one at the far end: wait (the link is the call's)", rollGo(mk([9], 1), false), false);
  eq('a quarter missing: a burst starts', rollGo(mk([7, 8, 9], 3), false), true);
  eq("the room's next part missing: at once", rollGo(mk([1], 1), false), true);
}

// ---- rollWhyOf: what the room's play row says stopped it ----
// (each code: end to end in test-localcopy-logic.ts's rollWhy cases)
eq("rollWhyOf: a name on Object's prototype is no code", rollWhyOf('toString'), 'error');

// ---- rollPace + rollBudget ----
eq('rollPace: no call, full speed', rollPace(900, false, 1e6), 0);
eq('rollPace: a call, plenty here: paced', rollPace(900, true, 1e6), 1e6);
eq('rollPace: a call, nearly out: full speed', rollPace(30, true, 1e6), 0);
eq('rollBudget: what the other copies leave', rollBudget(10 * P, 4 * P, P), 6 * P);
eq('rollBudget: never under three parts', rollBudget(2 * P, 4 * P, P), 3 * P);

// ---- quietRead: a range for the player comes whole or fails, and never just goes quiet ----
// (its body hands out `chunks`, then ends, or hangs until stopped)
type FetchFn = NonNullable<Parameters<typeof quietRead>[3]>;
const fakeFetch =
  (status: number, chunks: Uint8Array[], hang?: 'answer' | 'body'): FetchFn =>
  (_url, { signal }) => {
    const never = () =>
      new Promise<never>((_yes, no) => {
        there(signal).addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    if (hang === 'answer') return never();
    let i = 0;
    const body = new ReadableStream({
      async pull(out) {
        const chunk = chunks[i++];
        if (chunk) out.enqueue(chunk);
        else if (hang) await never();
        else out.close();
      }
    });
    return Promise.resolve(new Response(body, { status }));
  };
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof CodedError ? e.code : e instanceof Error ? e.name : e)
  );
const whole = await quietRead('u', null, 50, fakeFetch(206, [new Uint8Array([1, 2]), new Uint8Array([3])]));
eq('quietRead: the chunks, as one buffer', Array.from(new Uint8Array(whole)), [1, 2, 3]);
eq('quietRead: no answer: a timeout', await code(quietRead('u', null, 30, fakeFetch(206, [], 'answer'))), 'timeout');
eq(
  'quietRead: a body that stops coming: a timeout',
  await code(quietRead('u', null, 30, fakeFetch(206, [new Uint8Array(4)], 'body'))),
  'timeout'
);
eq(
  'quietRead: the server no longer has it',
  [await code(quietRead('u', null, 30, fakeFetch(404, []))), await code(quietRead('u', null, 30, fakeFetch(409, [])))],
  ['gone', 'gone']
);
eq('quietRead: any other answer', await code(quietRead('u', null, 30, fakeFetch(500, []))), 'http500');
const ctrl = new AbortController(),
  stopped = code(quietRead('u', ctrl.signal, 5000, fakeFetch(206, [], 'body')));
setTimeout(() => ctrl.abort(), 10);
eq('quietRead: stopped by the player: its own error, not a timeout', await stopped, 'AbortError');
const t0 = Date.now(),
  slow = [new Uint8Array(1), new Uint8Array(1), new Uint8Array(1), new Uint8Array(1)];
const trickle = () => {
  const body = new ReadableStream({
    pull: async out => {
      await new Promise(next => setTimeout(next, 30));
      const chunk = slow.shift();
      if (chunk) out.enqueue(chunk);
      else out.close();
    }
  });
  return Promise.resolve(new Response(body, { status: 206 }));
};
eq(
  'quietRead: a slow body that keeps coming is not a timeout',
  [(await quietRead('u', null, 80, trickle)).byteLength, Date.now() - t0 >= 120],
  [4, true]
);
reachedEnd = true;
if (failures) {
  console.error(failures + ' FAILED');
  process.exit(1);
}
console.log('all roll logic tests passed');
