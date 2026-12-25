// For a test's own types, where a cast would only say so.

/** What has to be there by now: with `?.` in its place, a check that wants undefined would pass without it. */
export function there<T>(x: T): NonNullable<T> {
  if (x === null || x === undefined) throw new Error('not there');
  return x;
}

/** f's answer to what its types don't let in: another kind of value, or no more of a thing than f looks at. */
export const loosely = (f: (...args: never[]) => unknown, ...args: unknown[]): unknown =>
  Reflect.apply(f, undefined, args);
