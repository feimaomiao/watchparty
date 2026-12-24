// Shapes for JSON from outside: one declaration is both the check and the type (`Shaped<typeof readItem>`).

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
