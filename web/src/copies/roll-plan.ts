import { PIECES_SAFE_S } from '../shared/buffer.ts';
import { dict } from '../shared/dict.ts';
import type { CopyRecord, Frag, RollRecord } from './index-file.ts';

export const ROLL_BACK_S = 120;
export const ROLL_URGENT_S = PIECES_SAFE_S;
const ROLL_LOW = 0.25;
// Playing at the edge of what the server has converted, hls.js would wait at the end of what it's told, and the room
// take it for the movie's end.
export const ROLL_FRONT_S = 30,
  ROLL_FRONT_WAIT_MS = 15000;

export type Parts = Record<string, number>;
export interface Pieces {
  init?: number;
  frags: Frag[];
  end?: number;
  size?: number;
  done: boolean;
}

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

export function partFull(held: Parts, i: number, part: number, size: number): boolean {
  const n = held[i];
  return !!n && (n >= part || (size > 0 && i * part + n >= size));
}
export function allHere(rec: Pick<RollRecord, 'size' | 'parts'> | null | undefined, part: number): boolean {
  const size = rec?.size ?? 0,
    n = size > 0 ? Math.ceil(size / part) : 0;
  for (let i = 0; i < n; i++) if (!partFull(rec?.parts ?? dict(), i, part, size)) return false;
  return n > 0;
}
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
  fittedWholeIn?: number;
  estimate?: number | null;
}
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
  const cameOutTooBig = !!o.whole && !!o.fittedWholeIn && o.budget >= o.fittedWholeIn;
  if (!whole && !cameOutTooBig)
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
export function rollPace(aheadS: number, inCall: boolean, rate: number, urgentS?: number): number {
  return inCall && aheadS >= (urgentS == null ? ROLL_URGENT_S : urgentS) ? rate : 0;
}
export function rollBudget(budget: number, others: number, part: number): number {
  return Math.max(3 * part, budget - others);
}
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
