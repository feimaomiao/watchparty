import { dict } from './dict.ts';

export type Reader<T> = (x: unknown) => T | undefined;
export type Shaped<R> = R extends Reader<infer T> ? T : never;

type Readers = Record<string, Reader<unknown>>;
type Shape<Must extends Readers, May extends Readers> = { [K in keyof Must]: Shaped<Must[K]> } & {
  [K in keyof May]?: Shaped<May[K]>;
};

export const text: Reader<string> = x => (typeof x === 'string' ? x : undefined);
export const number: Reader<number> = x => (typeof x === 'number' ? x : undefined);
export const flag: Reader<boolean> = x => (typeof x === 'boolean' ? x : undefined);

export function listOf<T>(one: Reader<T>): Reader<T[]> {
  return x => (Array.isArray(x) ? x.map(one).filter(v => v !== undefined) : undefined);
}

export const orNull =
  <T>(one: Reader<T>): Reader<T | null> =>
  x =>
    x === null ? null : one(x);

export function everyOf<T>(one: Reader<T>): Reader<T[]> {
  return x => {
    if (!Array.isArray(x)) return undefined;
    const all = x.map(one).filter(v => v !== undefined);
    return all.length === x.length ? all : undefined;
  };
}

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
