import { dict } from '../shared/dict.ts';
import { ALL_CAMS } from './app.ts';
import type { Cam, CamMax, CamPrefs, CamRotation, CamState, LinkLook, TileLook, TileNote, TileTrouble } from './app.ts';

export const CAM_MAX: readonly CamMax[] = [1, 2, 3, 4, 6, ALL_CAMS];

export function tileTrouble(i: TileLook): TileTrouble[] {
  const out: TileTrouble[] = [];
  if (!i.connected) out.push('detached');
  else if (i.hidden) out.push('hidden');
  else if (!(i.w > 0 && i.h > 0)) out.push('zero-size');
  else if (i.right <= 0 || i.bottom <= 0 || i.left >= i.vw || i.top >= i.vh) out.push('offscreen');
  if (!i.srcOk) out.push('no-stream');
  if (i.paused) out.push('paused');
  else if (i.frames !== 'uncounted' && i.frames === i.lastFrames) out.push('stuck');
  return out;
}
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
export function gridLayout(n: number): { cols: number; rows: number; scroll: boolean } {
  if (n <= 0) return { cols: 0, rows: 0, scroll: false };
  if (n <= 3) return { cols: 1, rows: n, scroll: false };
  return { cols: 2, rows: Math.ceil(n / 2), scroll: n > 6 };
}
const ROT_TALK_MS = 1500,
  ROT_MIN_ON_MS = 10000,
  ROT_LARGE_MS = 3000;
type Spoke = (id: string) => number;
type Order = (a: string, b: string) => number;

function speechSoFar(cams: Cam[], prev: Partial<CamState> | null, now: number): Pick<CamState, 'talk' | 'last'> {
  const talk = dict<number>(),
    last = dict<number>();
  for (const { id, speaking } of cams) {
    last[id] = prev?.last?.[id] ?? 0;
    if (!speaking) continue;
    const since = prev?.talk?.[id] ?? now;
    talk[id] = since;
    if (now - since >= ROT_TALK_MS) last[id] = now;
  }
  return { talk, last };
}
function pinnedAndRest(cams: Cam[], pick: CamPrefs['pick']): { pinned: string[]; rest: string[] } {
  const pinned: string[] = [],
    rest: string[] = [];
  for (const { id, user } of cams) {
    const choice = pick?.[user || id];
    if (choice !== 'hide') (choice === 'pin' ? pinned : rest).push(id);
  }
  return { pinned, rest };
}
function keepOrFill(
  rest: string[],
  slots: number,
  on: CamState['on'] | undefined,
  recent: Order
): { inc: string[]; waiting: string[] } {
  let inc = rest.filter(x => on?.[x] !== undefined);
  if (inc.length > slots) inc = inc.sort(recent).slice(0, slots);
  const waiting = rest.filter(x => !inc.includes(x)).sort(recent);
  inc.push(...waiting.splice(0, slots - inc.length));
  return { inc, waiting };
}
function giveWay(
  inc: string[],
  waiting: string[],
  on: CamState['on'] | undefined,
  spoke: Spoke,
  recent: Order,
  now: number
): ReadonlySet<string> {
  const started = new Set<string>();
  for (const ch of waiting) {
    if (!spoke(ch)) break;
    let weak: string | null = null;
    for (const x of inc) {
      if (spoke(x) >= spoke(ch) || started.has(x) || now - (on?.[x] ?? now) < ROT_MIN_ON_MS) continue;
      if (weak === null || recent(x, weak) > 0) weak = x;
    }
    if (weak === null) continue;
    inc[inc.indexOf(weak)] = ch;
    started.add(ch);
  }
  return started;
}
function largeOf(
  spot: string | null,
  cur: string | null,
  best: string | null,
  spoke: Spoke,
  largeMs: number
): string | null {
  if (spot) return spot;
  if (!cur || !best) return best;
  return best !== cur && spoke(best) > spoke(cur) && (!spoke(cur) || largeMs >= ROT_LARGE_MS) ? best : cur;
}
export function rotateCams(cams: Cam[], prefs: CamPrefs, prev: Partial<CamState> | null, now: number): CamRotation {
  const max = prefs.max === undefined || prefs.max === ALL_CAMS ? Infinity : prefs.max,
    pOn = prev?.on,
    ids = cams.map(c => c.id);
  const { talk, last } = speechSoFar(cams, prev, now);
  const spoke: Spoke = id => last[id] ?? 0;
  const recent: Order = (a, b) => spoke(b) - spoke(a) || ids.indexOf(a) - ids.indexOf(b);
  const { pinned, rest } = pinnedAndRest(cams, prefs.pick);
  const { inc, waiting } = keepOrFill(rest, Math.max(0, max - pinned.length), pOn, recent);
  const started = giveWay(inc, waiting, pOn, spoke, recent, now);
  const on = dict<number>(),
    shownSet = new Set([...pinned, ...inc]);
  for (const x of shownSet) on[x] = started.has(x) ? now : (pOn?.[x] ?? now);
  const shown = ids.filter(x => shownSet.has(x));
  const extra = ids.filter(x => !shownSet.has(x));
  let large: string | null = null,
    largeSince = prev?.largeSince || now;
  if (prefs.speaker && shown.length) {
    let spot: string | null = null;
    for (const c of cams) if (prefs.spot && (c.user || c.id) === prefs.spot && shownSet.has(c.id)) spot = c.id;
    const cur = prev?.large && shownSet.has(prev.large) ? prev.large : null;
    large = largeOf(spot, cur, shown.slice().sort(recent)[0] ?? null, spoke, now - largeSince);
    if (large !== prev?.large) largeSince = now;
  }
  return { shown, extra, large, st: { talk, last, on, large, largeSince } };
}
export function speakerCols(n: number): number {
  return Math.max(1, Math.min(3, n - 1));
}
