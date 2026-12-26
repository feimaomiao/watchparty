export function there<T>(x: T): NonNullable<T> {
  if (x === null || x === undefined) throw new Error('not there');
  return x;
}

export const loosely = (f: (...args: never[]) => unknown, ...args: unknown[]): unknown =>
  Reflect.apply(f, undefined, args);
