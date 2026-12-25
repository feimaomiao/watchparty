// Shapes for JSON from outside: one declaration is both the check and the type (`Shaped<typeof readItem>`).
import { dict } from './dict.ts';

/** What x is as a T; undefined when it is no T. */
export type Reader<T> = (x: unknown) => T | undefined;
export type Shaped<R> = R extends Reader<infer T> ? T : never;

type Readers = Record<string, Reader<unknown>>;
type Shape<Must extends Readers, May extends Readers> = { [K in keyof Must]: Shaped<Must[K]> } & {
  [K in keyof May]?: Shaped<May[K]>;
};

export const text: Reader<string> = x => (typeof x === 'string' ? x : undefined);
export const number: Reader<number> = x => (typeof x === 'number' ? x : undefined);
export const flag: Reader<boolean> = x => (typeof x === 'boolean' ? x : undefined);

/** A list, without what isn't one of its kind. */
export function listOf<T>(one: Reader<T>): Reader<T[]> {
  return x => (Array.isArray(x) ? x.map(one).filter(v => v !== undefined) : undefined);
}

/** A T, or null where that says something of its own. */
export const orNull =
  <T>(one: Reader<T>): Reader<T | null> =>
  x =>
    x === null ? null : one(x);

/** A list all of one kind: undefined when one of them isn't, so what is at i stays at i. */
export function everyOf<T>(one: Reader<T>): Reader<T[]> {
  return x => {
    if (!Array.isArray(x)) return undefined;
    const all = x.map(one).filter(v => v !== undefined);
    return all.length === x.length ? all : undefined;
  };
}

/** An object used as a map, all of one kind: undefined when one of them isn't, so nothing is lost without a word. */
export function recordOf<T>(one: Reader<T>): Reader<Record<string, T>> {
  return x => {
    if (typeof x !== 'object' || x === null || Array.isArray(x)) return undefined;
    const all = dict<T>();
    for (const [k, v] of Object.entries(x)) {
      const got = one(v);
      if (got === undefined) return undefined;
      all[k] = got;
    }
    return all;
  };
}

/**
 * An object that has every field of `must`, as a copy. A field of `may` that is something else (null, mostly) is left
 * out: missing is the one case its readers need to know. What the shape doesn't name stays, unseen by the types.
 */
export function shape<Must extends Readers, May extends Readers>(must: Must, may: May): Reader<Shape<Must, May>> {
  const whole = (o: Record<string, unknown>): o is Shape<Must, May> => Object.keys(must).every(k => o[k] !== undefined);
  return x => {
    if (typeof x !== 'object' || x === null || Array.isArray(x)) return undefined;
    const o: Record<string, unknown> = { ...x };
    for (const [k, read] of Object.entries({ ...may, ...must })) {
      const v = read(o[k]);
      if (v === undefined) delete o[k];
      else o[k] = v;
    }
    return whole(o) ? o : undefined;
  };
}
