import { PIECES_SAFE_S } from '../shared/buffer.ts';
import { dict } from '../shared/dict.ts';
import type { CopyRecord, Frag, RollRecord } from './index-file.ts';

export const ROLL_BACK_S = 120; // kept behind the room: a rewind or a late joiner needn't fetch
export const ROLL_URGENT_S = PIECES_SAFE_S; // less than this here, ahead of the room: fetched at full speed
const ROLL_LOW = 0.25; // a full window refills once this share of it is missing
// what the server has converted must be this far past the room, or the player streams instead
// (playing at its edge, hls.js would wait at the end of what it's told, and the room take it for
// the movie's end); at the start, it waits this long for the conversion to get there (as is ~80x
// real time, Smaller ~7x)
export const ROLL_FRONT_S = 30,
  ROLL_FRONT_WAIT_MS = 15000;

/** The bytes held of each part, by its number. */
export type Parts = Record<string, number>;
/** A conversion's index, as far as the server has it. */
export interface Pieces {
  init?: number;
  frags: Frag[];
  end?: number; // bytes there are, while fetching
  size?: number;
  done: boolean;
}

// the fragment playing at t s: the last one starting at or before it (-1: none yet)
export function fragAt(frags: Frag[], t: number): number {
  let lo = 0,
    hi = frags.length - 1,
    k = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1,
      f = frags[mid];
    if (f && f[2] <= t + 0.001) {
      k = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return k;
}

// The hls.js playlist of a copy's index ({init, frags [[offset, length, start, length s]], done}):
// one byte range per fragment of `url` (never fetched: the loaders read the ranges). Not done yet:
// EVENT, which hls.js reloads and which only grows; done: VOD (ENDLIST).
export function playlist(ix: Pick<Pieces, 'init' | 'frags' | 'done'>, url: string): string {
  let max = 1;
  for (const f of ix.frags) if (f[3] > max) max = f[3];
  const out = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:' + Math.ceil(max),
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:' + (ix.done ? 'VOD' : 'EVENT'),
    '#EXT-X-INDEPENDENT-SEGMENTS',
    '#EXT-X-MAP:URI="' + url + '",BYTERANGE="' + ix.init + '@0"'
  ];
  for (const f of ix.frags) out.push('#EXTINF:' + f[3].toFixed(3) + ',', '#EXT-X-BYTERANGE:' + f[1] + '@' + f[0], url);
  if (ix.done) out.push('#EXT-X-ENDLIST');
  return out.join('\n') + '\n';
}

// whether part i is here whole: held[i] bytes from i*part on, the part's full size or up to the end
export function partFull(held: Parts, i: number, part: number, size: number): boolean {
  const n = held[i];
  return !!n && (n >= part || (size > 0 && i * part + n >= size));
}
// whether all of it is here (rec: a rolls record; size: the whole conversion's, once the server has it)
export function allHere(rec: Pick<RollRecord, 'size' | 'parts'> | null | undefined, part: number): boolean {
  const size = rec?.size ?? 0,
    n = size > 0 ? Math.ceil(size / part) : 0;
  for (let i = 0; i < n; i++) if (!partFull(rec?.parts ?? dict(), i, part, size)) return false;
  return n > 0;
}
// the whole copy's record (idx.copies) a movie in pieces becomes, all of it here: rec.copy is what its
// plan said, its parts stay where they are, under their own names (pre)
export function wholeRec(rec: RollRecord & { size: number }, part: number, now: number): CopyRecord {
  const parts: number[] = [],
    n = Math.ceil(rec.size / part);
  for (let i = 0; i < n; i++) parts.push(rec.parts[i] ?? 0);
  return {
    ...rec.copy,
    itemId: rec.itemId,
    name: rec.name,
    kind: 'convert',
    ver: rec.ver,
    dir: rec.dir,
    pre: 'p',
    parts: parts,
    bytes: rec.size,
    expected: null,
    runTicks: rec.runTicks || 0,
    dl: null,
    type: 'Movie',
    added: rec.added || now,
    done: now,
    complete: true
  };
}
// whether bytes [a, b) are all here
export function rangeHere(held: Parts, a: number, b: number, part: number): boolean {
  for (let i = Math.floor(a / part); i * part < b; i++) {
    const n = held[i];
    if (!n || i * part + n < Math.min(b, (i + 1) * part)) return false;
  }
  return true;
}

interface Holding {
  pos: number;
  ix: Pieces;
  held: Parts;
  part: number;
  budget: number;
  backS: number;
  whole?: boolean;
  estimate?: number | null;
}
// What a rolling copy should hold now. o: {pos (s, where the room is), ix {init, frags, end (bytes
// there are, while fetching), size, done}, held {i: bytes}, part, budget (bytes this movie may
// hold), backS, whole (all of it, while it fits the budget: estimate until the size is known)}. The window: from the part ROLL_BACK_S behind the room to as many parts as the
// budget allows (at least 2 ahead), only parts the server has whole (or the last, once done).
// -> {at: the room's part, from, to, want: [parts to fetch, nearest first], drop: [parts held
//     outside it], missing (parts of [at, to] not here, fetchable or not), aheadS (s here,
//     unbroken, from pos), frontS (s the server has converted, Infinity once done), whole (it's after
//     all of it: nothing dropped, the parts behind the room fetched last), need (bytes of all of it)}
export function rollPlan(o: Holding) {
  const P = o.part,
    ix = o.ix,
    size = ix.size ?? 0,
    frags = ix.frags || [],
    k = fragAt(frags, o.pos);
  const kb = fragAt(frags, Math.max(0, o.pos - o.backS));
  const at = Math.floor((frags[k]?.[0] ?? 0) / P),
    back = Math.floor((frags[kb]?.[0] ?? 0) / P);
  const room = Math.max(3, Math.floor(o.budget / P));
  let from = Math.max(back, at - (room - 3)),
    to = from + room - 1;
  const total = ix.done && size > 0 ? Math.ceil(size / P) - 1 : Infinity;
  to = Math.min(to, total);
  const fetchable = ix.done ? total : Math.floor((ix.end || 0) / P) - 1;
  const need = ix.done ? size : Math.max(o.estimate || 0, ix.end || 0),
    whole = !!o.whole && need <= o.budget;
  if (whole) {
    from = 0;
    to = fetchable;
  }
  const want: number[] = [];
  let missing = 0;
  const drop: number[] = [];
  let i;
  for (i = at; i <= to; i++) {
    if (partFull(o.held, i, P, ix.done ? size : 0)) continue;
    missing++;
    if (i <= fetchable) want.push(i);
  }
  for (i = 0; whole && i < at && i <= to; i++)
    if (!partFull(o.held, i, P, ix.done ? size : 0)) {
      missing++;
      want.push(i);
    }
  if (!whole)
    Object.keys(o.held).forEach(s => {
      const j = +s;
      if (j < from || j > to) drop.push(j);
    });
  drop.sort((a, b) => a - b);
  let aheadS = 0;
  if (k >= 0) {
    for (const f of frags.slice(k)) {
      if (!rangeHere(o.held, f[0], f[0] + f[1], P)) break;
      aheadS = f[2] + f[3] - o.pos;
    }
  }
  const last = frags.at(-1);
  return {
    at: at,
    from: from,
    to: to,
    want: want,
    drop: drop,
    missing: missing,
    aheadS: Math.max(0, aheadS),
    whole: whole,
    need: need,
    frontS: ix.done ? Infinity : last ? last[2] + last[3] : 0
  };
}
export type RollPlan = ReturnType<typeof rollPlan>;
// whether to fetch now: a burst under way goes on while anything is wanted; otherwise one starts
// when the room's part or the next is missing, or a quarter (ROLL_LOW) of the window is
export function rollGo(
  plan: Pick<RollPlan, 'want' | 'at' | 'to' | 'missing'> & { whole?: boolean },
  bursting: boolean,
  low?: number
): boolean {
  const first = plan.want[0];
  if (first === undefined) return false;
  if (bursting || plan.whole) return true;
  if (first <= plan.at + 1) return true;
  return plan.missing >= Math.max(1, Math.ceil((plan.to - plan.at + 1) * (low == null ? ROLL_LOW : low)));
}
// bytes/s a burst is held to (0: not paced): in a call, unless the movie is nearly out of what's here
export function rollPace(aheadS: number, inCall: boolean, rate: number, urgentS?: number): number {
  return inCall && aheadS >= (urgentS == null ? ROLL_URGENT_S : urgentS) ? rate : 0;
}
// bytes the other copies here hold, and this movie's share of the budget (at least 3 parts)
export function rollBudget(budget: number, others: number, part: number): number {
  return Math.max(3 * part, budget - others);
}
// why open() gave the player no session: the `reason` of the room's play row, from what stopped it
const ROLL_WHY = new Map<string | number, string>([
  ['asis', 'as-is'],
  ['slot', 'slot-busy'],
  ['slotdown', 'slot-error'],
  ['nocache', 'no-cache'],
  ['front', 'not-converted']
]);
export function rollWhyOf(code: string | number): string {
  return ROLL_WHY.get(code) ?? 'error';
}
