// The index of the copies here (index.json, beside their folders) and what it says of each. People's downloads hang on
// it: a page of any version since 2026-10-13 must find what another one wrote. So a record keeps every field it came
// with, those this page doesn't know too, and `must` names only what all of them have written.
import { dict } from '../shared/dict.ts';
import { everyOf, flag, number, orNull, recordOf, shape, text } from '../shared/shape.ts';
import type { Reader, Shaped } from '../shared/shape.ts';

/** The one sound track a copy carries: Jellyfin's index of it. */
const readSound = shape({ index: number }, { codec: text, channels: number, lang: text });
export type Sound = Shaped<typeof readSound>;

/** The names a conversion straight from Jellyfin was asked for under, to stop it by. */
const readDownloader = shape({ device: text, session: text }, {});
export type Downloader = Shaped<typeof readDownloader>;

/**
 * A record that keeps the fields a deletion hangs on. shape() leaves out one of the wrong type, and a copy without its
 * `complete` is a leftover to tidy(): so a record that lost one of these can't be read, like one without its `dir`, and
 * nothing is written or deleted. Null and missing are for shape() to say.
 */
function sure<T extends object>(read: Reader<T>, fields: readonly (string & keyof T)[]): Reader<T> {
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

/** A copy that is one file, whole or as far as it got (idx.copies). */
const copyShape = shape(
  { itemId: text, dir: text, bytes: number, parts: everyOf(number) },
  {
    msId: text,
    name: text,
    kind: text, // 'original' | 'convert'
    cap: number, // the bitrate it was held to, 0 for none
    level: number, // and the level picked, 0 for the original
    container: text,
    audio: orNull(readSound),
    expected: orNull(number),
    estimate: orNull(number),
    sourceSize: orNull(number),
    complete: flag,
    runTicks: number,
    added: number,
    dl: orNull(readDownloader),
    ver: orNull(text), // which fetch of the conversion, in the server's cache
    pre: text, // its parts are named p0, p1, ...: it came in pieces
    type: text,
    title: text,
    seriesId: orNull(text),
    series: text,
    season: number,
    episode: number,
    lease: text, // the booking of a download under way
    done: number,
    stale: flag,
    staleAt: number,
    watched: number,
    seen: number
  }
);
export type CopyRecord = Shaped<typeof copyShape>;
// (canResume, keepPartial and dueForDrop go by them; without `pre` its parts aren't found, and it counts as lost)
const readCopy = sure(copyShape, [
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

/** What the server says of a conversion it holds (/copies/index), and what a roll keeps of it. */
const about = { ok: flag, done: flag, ver: text, whole: flag, secs: number, size: number, init: number } as const;
const readWhole = shape({}, { ...about, bad: text });
export type WholeWord = Shaped<typeof readWhole>;

const readFrag = (x: unknown): Frag | undefined => {
  const [offset, length, start, secs] = everyOf(number)(x) ?? [];
  return offset === undefined || length === undefined || start === undefined || secs === undefined
    ? undefined
    : [offset, length, start, secs];
};
/** One fragment of a conversion: offset, length, start (s), length (s). */
export type Frag = [offset: number, length: number, start: number, secs: number];

export const readIndexAnswer = shape(
  {},
  { ...about, bad: text, error: text, from: number, end: number, frags: everyOf(readFrag) }
);

/** A movie in pieces (idx.rolls): `parts` has the bytes of each part that is here, by its number. */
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
    size: number, // of the whole conversion, once the server has it
    ix: readWhole,
    full: number, // when what was wanted of it had come in
    nofit: number, // bytes all of it needs, when that didn't fit
    // what its plan said, for the whole copy it can become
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
// (recordOf in pieces/open.ts goes by the first, sweep by the others)
const readRoll = sure(rollShape, ['ver', 'added', 'used']);

/** done: episode copies deleted here (when), or fetched by hand since (minus when). */
const readWholeIndex = shape(
  { copies: recordOf(readCopy), rolls: recordOf(readRoll), done: recordOf(number) },
  { v: number }
);
export type CopyIndex = Shaped<typeof readWholeIndex>;

/**
 * What index.json says; undefined when it can't be read. One record that can't is enough for that: leaving it out
 * would read as a copy deleted in another tab, and its folder as nobody's. (An index from before there were rolls has none.)
 */
export function readIndexFile(x: unknown): CopyIndex | undefined {
  if (typeof x !== 'object' || x === null) return undefined;
  const { done, rolls }: { done?: unknown; rolls?: unknown } = x;
  return readWholeIndex({ ...x, done: done || dict(), rolls: rolls || dict() });
}

export const noCopies = (): CopyIndex => ({ v: 1, copies: dict(), done: dict(), rolls: dict() });

type Kept<T> = Record<string, T> | undefined;

// one family of records, 'copies' or 'rolls': what this tab changed is as it has it, the rest as the file does
function mergeKind<T>(dc: Kept<T>, mc: Kept<T>, base: Record<string, string>, pre: string, left: typeof base) {
  const out = dict<T>(),
    ids = new Set([...Object.keys(dc ?? {}), ...Object.keys(mc ?? {})]);
  for (const k of Object.keys(base)) if (pre ? k.startsWith(pre) : !k.startsWith('roll:')) ids.add(k.slice(pre.length));
  for (const k of ids) {
    const m = mc?.[k],
      b = base[pre + k],
      d = dc?.[k];
    const mine = m ? JSON.stringify(m) !== b : b !== undefined;
    const r = mine ? m : d && m && JSON.stringify(d) === JSON.stringify(m) ? m : d; // (an unchanged copy keeps its object)
    if (r) out[k] = r;
    if (mine) {
      if (b !== undefined) left[pre + k] = b;
    } else if (d) left[pre + k] = JSON.stringify(d);
  }
  return out;
}

/** An index as mergeIndex takes it: one from before rolls, or done, has none. */
export type IndexLike = Pick<CopyIndex, 'copies'> & Partial<CopyIndex>;

// Every open tab holds the index in memory and writes it whole, so a save merges with the file
// instead of overwriting it. base: each copy as this tab last read or wrote it (JSON by id). A copy
// this tab changed, added or deleted since: this tab's version; any other: the file's (another
// tab's change, addition or deletion). done (episode copies deleted here: itemId -> when; not
// fetched again by themselves; -when: cleared, fetched by hand since) keeps the latest entry of
// both -- so an entry is never removed, only overtaken. -> {copies, rolls, done, base}: base for
// what this tab hasn't written yet keeps its old value, so its own changes still count next time.
// rolls (movies in pieces, local-copy-roll.js) merge the same way, their base under 'roll:' + id.
export function mergeIndex(disk: IndexLike | null, mem: IndexLike, base: Record<string, string>) {
  const left = dict<string>(),
    done = dict<number>();
  const copies = mergeKind(disk?.copies, mem.copies, base, '', left),
    rolls = mergeKind(disk?.rolls, mem.rolls, base, 'roll:', left);
  for (const o of [disk?.done ?? dict<number>(), mem.done ?? dict<number>()])
    for (const [k, at] of Object.entries(o)) {
      const had = done[k];
      if (had === undefined || Math.abs(at) > Math.abs(had)) done[k] = at;
    }
  return { copies, rolls, done, base: left };
}
export type Merged = ReturnType<typeof mergeIndex>;
