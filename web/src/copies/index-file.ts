import { dict } from '../shared/dict.ts';
import { everyOf, flag, number, orNull, recordOf, shape, text } from '../shared/shape.ts';
import type { Reader, Shaped } from '../shared/shape.ts';

const readSound = shape({ index: number }, { codec: text, channels: number, lang: text });
export type Sound = Shaped<typeof readSound>;

const readDownloader = shape({ device: text, session: text }, {});
export type Downloader = Shaped<typeof readDownloader>;

function noneIfOdd<T extends object>(read: Reader<T>, fields: readonly (string & keyof T)[]): Reader<T> {
  return x => {
    const got = read(x);
    if (!got || typeof x !== 'object' || x === null) return undefined;
    const lost = fields.some(k => {
      const had: unknown = Reflect.get(x, k);
      return had != null && got[k] === undefined;
    });
    return lost ? undefined : got;
  };
}

const copyShape = shape(
  { itemId: text, dir: text, bytes: number, parts: everyOf(number) },
  {
    msId: text,
    name: text,
    kind: text,
    cap: number,
    level: number,
    container: text,
    audio: orNull(readSound),
    expected: orNull(number),
    estimate: orNull(number),
    sourceSize: orNull(number),
    complete: flag,
    runTicks: number,
    added: number,
    dl: orNull(readDownloader),
    ver: orNull(text),
    pre: text,
    type: text,
    title: text,
    seriesId: orNull(text),
    series: text,
    season: number,
    episode: number,
    lease: text,
    done: number,
    stale: flag,
    staleAt: number,
    watched: number,
    seen: number
  }
);
export type CopyRecord = Shaped<typeof copyShape>;
const readCopy = noneIfOdd(copyShape, [
  'complete',
  'kind',
  'ver',
  'msId',
  'pre',
  'type',
  'stale',
  'staleAt',
  'watched',
  'seen'
]);

const about = { ok: flag, done: flag, ver: text, whole: flag, secs: number, size: number, init: number } as const;
const readWhole = shape({}, { ...about, bad: text });
export type WholeWord = Shaped<typeof readWhole>;

const readFrag = (x: unknown): Frag | undefined => {
  const [offset, length, start, secs] = everyOf(number)(x) ?? [];
  return offset === undefined || length === undefined || start === undefined || secs === undefined
    ? undefined
    : [offset, length, start, secs];
};
export type Frag = [offset: number, length: number, start: number, secs: number];

export const readIndexAnswer = shape(
  {},
  { ...about, bad: text, error: text, from: number, end: number, frags: everyOf(readFrag) }
);

const rollShape = shape(
  { itemId: text, dir: text, parts: recordOf(number) },
  {
    name: text,
    ver: orNull(text),
    init: number,
    runTicks: number,
    added: number,
    used: number,
    cap: number,
    level: number,
    size: number,
    ix: readWhole,
    full: number,
    nofit: number,
    copy: shape(
      {},
      {
        msId: text,
        cap: number,
        container: text,
        audio: orNull(readSound),
        estimate: orNull(number),
        sourceSize: orNull(number)
      }
    )
  }
);
export type RollRecord = Shaped<typeof rollShape>;
const readRoll = noneIfOdd(rollShape, ['ver', 'added', 'used']);

const readWholeIndex = shape(
  { copies: recordOf(readCopy), rolls: recordOf(readRoll), done: recordOf(number) },
  { v: number }
);
export type CopyIndex = Shaped<typeof readWholeIndex>;

export function readIndexFile(x: unknown): CopyIndex | undefined {
  if (typeof x !== 'object' || x === null) return undefined;
  const { done, rolls }: { done?: unknown; rolls?: unknown } = x;
  return readWholeIndex({ ...x, done: done || dict(), rolls: rolls || dict() });
}

export const noCopies = (): CopyIndex => ({ v: 1, copies: dict(), done: dict(), rolls: dict() });

export type Deletions = Record<string, number>;
export const markDeleted = (done: Deletions, itemId: string): void => {
  done[itemId] = Date.now();
};
export const liftDeletion = (done: Deletions, itemId: string): void => {
  done[itemId] = -Date.now();
};
export const isDeleted = (done: Deletions | undefined, itemId: string): boolean => (done?.[itemId] ?? 0) > 0;
export const markedAt = (mark: number): number => Math.abs(mark);

type Kept<T> = Record<string, T> | undefined;

function mergeKind<T>(dc: Kept<T>, mc: Kept<T>, base: Record<string, string>, pre: string, left: typeof base) {
  const out = dict<T>(),
    ids = new Set([...Object.keys(dc ?? {}), ...Object.keys(mc ?? {})]);
  for (const k of Object.keys(base)) if (pre ? k.startsWith(pre) : !k.startsWith('roll:')) ids.add(k.slice(pre.length));
  for (const k of ids) {
    const m = mc?.[k],
      b = base[pre + k],
      d = dc?.[k];
    const mine = m ? JSON.stringify(m) !== b : b !== undefined;
    const r = mine ? m : d && m && JSON.stringify(d) === JSON.stringify(m) ? m : d;
    if (r) out[k] = r;
    if (mine) {
      if (b !== undefined) left[pre + k] = b;
    } else if (d) left[pre + k] = JSON.stringify(d);
  }
  return out;
}

export type IndexLike = Pick<CopyIndex, 'copies'> & Partial<CopyIndex>;

export function mergeIndex(disk: IndexLike | null, mem: IndexLike, base: Record<string, string>) {
  const left = dict<string>(),
    done = dict<number>();
  const copies = mergeKind(disk?.copies, mem.copies, base, '', left),
    rolls = mergeKind(disk?.rolls, mem.rolls, base, 'roll:', left);
  for (const o of [disk?.done ?? dict<number>(), mem.done ?? dict<number>()])
    for (const [k, at] of Object.entries(o)) {
      const had = done[k];
      if (had === undefined || markedAt(at) > markedAt(had)) done[k] = at;
    }
  return { copies, rolls, done, base: left };
}
export type Merged = ReturnType<typeof mergeIndex>;
