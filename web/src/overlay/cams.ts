// Which cameras a viewer sees, and what each one's tile says of it.
import { dict } from '../shared/dict.ts';
import type { Cam, CamPrefs, CamRotation, CamState, LinkLook, TileLook, TileNote } from './app.ts';

/** How many the rotation shows, at most; 0: all. */
export const CAM_MAX: readonly number[] = [1, 2, 3, 4, 6, 0];

// What's wrong with a camera tile that should be showing a live picture (all plain numbers,
// see checkTiles): [] when fine. 'stuck' needs two samples of the frame counter.
export function tileTrouble(i: TileLook): string[] {
  const out: string[] = [];
  if (!i.connected) out.push('detached');
  else if (i.hidden) out.push('hidden');
  else if (!(i.w > 0 && i.h > 0)) out.push('zero-size');
  else if (i.right <= 0 || i.bottom <= 0 || i.left >= i.vw || i.top >= i.vh) out.push('offscreen');
  if (!i.srcOk) out.push('no-stream');
  if (i.paused) out.push('paused');
  else if (i.frames !== null && i.lastFrames !== null && i.frames === i.lastFrames) out.push('stuck');
  return out;
}
// What a tile says about its link, {text, over: it's over a picture that still shows}. p: call.js's
// snapshot of one person; shownMs: how long the tile has been up. A camera held back on purpose is not a
// broken one, so each has its own words. There's no telling when a link comes back: a lost one counts
// down to the fresh connection that's then made (call.js GRACE_MS).
export function linkNote(p: LinkLook, shownMs: number): TileNote {
  const secs = (ms: number): string => Math.max(1, Math.floor(ms / 1000)) + ' s';
  if (p.state !== 'connected') {
    if (p.grace) return { text: 'They lost the connection. Waiting for them…', over: false };
    if (typeof p.badMs !== 'number') return { text: 'Connecting…', over: false };
    const left = p.retryMs - p.badMs;
    return {
      text: 'Connection lost. Reconnecting…' + (p.badMs >= 3000 && left >= 1000 ? ' A fresh try in ' + secs(left) : ''),
      over: false
    };
  }
  if (p.held && !p.hasVideo) return { text: shownMs < 4000 ? '' : 'Camera paused to protect the movie', over: false };
  const still = typeof p.stillMs === 'number' ? p.stillMs : null;
  if (still !== null && still >= 3000 && still < 60000) {
    if ((p.quietMs ?? 0) >= 3000) return { text: 'Nothing is coming through. Waiting… ' + secs(still), over: true };
    return { text: 'Picture stopped, the sound still works… ' + secs(still), over: true };
  }
  if (!p.hasVideo && (still === null || still >= 3000))
    return { text: shownMs < 4000 ? '' : 'Camera paused', over: false };
  if ((p.slowMs ?? 0) >= 5000) return { text: 'Weak connection: the picture is slow', over: true };
  return { text: '', over: false };
}
// Sidebar video: the column splits into one section per camera (people first, you last).
// Up to 3 stack in one column; from 4 they go two across, scrolling past 6.
export function gridLayout(n: number): { cols: number; rows: number; scroll: boolean } {
  if (n <= 0) return { cols: 0, rows: 0, scroll: false };
  if (n <= 3) return { cols: 1, rows: n, scroll: false };
  return { cols: 2, rows: Math.ceil(n / 2), scroll: n > 6 };
}
// Which cameras this viewer sees (the rotation) and, in Speaker view, which one is large.
//   cams  = people whose camera is on, in roster order: [{id, user, speaking}]
//   prefs = {max (0 = all), pick: {user: 'pin'|'hide'}, spot: user|null, speaker: bool}
//   prev  = the last call's .st (or null); now = ms
// Pinned people always show (even past max); hidden never do (their voice still plays). The
// other slots go to whoever spoke most recently, with hysteresis so tiles don't flicker:
// speech counts after ROT_TALK_MS of continuous talking, a tile stays at least ROT_MIN_ON_MS
// before a newer speaker can take its slot, and a large tile that has spoken holds ROT_LARGE_MS.
const ROT_TALK_MS = 1500,
  ROT_MIN_ON_MS = 10000,
  ROT_LARGE_MS = 3000;
export function rotateCams(cams: Cam[], prefs: CamPrefs, prev: Partial<CamState> | null, now: number): CamRotation {
  const max = prefs.max && prefs.max > 0 ? prefs.max : Infinity,
    pick = prefs.pick;
  const pTalk = prev?.talk,
    pLast = prev?.last,
    pOn = prev?.on;
  const talk = dict<number>(),
    last = dict<number>(),
    on = dict<number>(),
    ids = cams.map(c => c.id),
    pinned: string[] = [],
    rest: string[] = [];
  const started = new Set<string>();
  for (const c of cams) {
    const id = c.id,
      choice = pick?.[c.user || id];
    last[id] = pLast?.[id] ?? 0;
    if (c.speaking) {
      const since = pTalk?.[id] ?? now;
      talk[id] = since;
      if (now - since >= ROT_TALK_MS) last[id] = now;
    }
    if (choice === 'hide') continue;
    (choice === 'pin' ? pinned : rest).push(id);
  }
  const spoke = (id: string): number => last[id] ?? 0;
  const recent = (a: string, b: string): number => spoke(b) - spoke(a) || ids.indexOf(a) - ids.indexOf(b);
  const slots = Math.max(0, max - pinned.length);
  let inc = rest.filter(x => pOn?.[x] !== undefined);
  if (inc.length > slots) inc = inc.sort(recent).slice(0, slots); // max was lowered
  const out = rest.filter(x => !inc.includes(x)).sort(recent);
  inc.push(...out.splice(0, slots - inc.length)); // free slots
  // a newer speaker takes the slot of the stalest incumbent that has had its minimum time
  for (const ch of out) {
    if (!spoke(ch)) break; // sorted: nobody after this spoke
    let weak: string | null = null;
    for (const x of inc) {
      if (spoke(x) >= spoke(ch) || started.has(x) || now - (pOn?.[x] ?? now) < ROT_MIN_ON_MS) continue;
      if (weak === null || recent(x, weak) > 0) weak = x;
    }
    if (weak === null) continue;
    inc[inc.indexOf(weak)] = ch;
    started.add(ch); // its clock starts now
  }
  const shownSet = new Set([...pinned, ...inc]);
  for (const x of shownSet) on[x] = started.has(x) ? now : (pOn?.[x] ?? now);
  const shown = ids.filter(x => shownSet.has(x));
  const extra = ids.filter(x => !shownSet.has(x));
  let large: string | null = null,
    largeSince = prev?.largeSince || now;
  if (prefs.speaker && shown.length) {
    let spot: string | null = null;
    for (const c of cams) if (prefs.spot && (c.user || c.id) === prefs.spot && shownSet.has(c.id)) spot = c.id;
    const cur = prev?.large && shownSet.has(prev.large) ? prev.large : null;
    const best = shown.slice().sort(recent)[0] ?? null;
    if (spot) large = spot;
    else if (!cur || !best) large = best;
    else if (best !== cur && spoke(best) > spoke(cur) && (!spoke(cur) || now - largeSince >= ROT_LARGE_MS))
      large = best;
    else large = cur;
    if (large !== prev?.large) largeSince = now;
  }
  return { shown, extra, large, st: { talk, last, on, large, largeSince } };
}
// Speaker view grid: the large picture across the top, the strip in up to 3 columns under it.
export function speakerCols(n: number): number {
  return Math.max(1, Math.min(3, n - 1));
}
