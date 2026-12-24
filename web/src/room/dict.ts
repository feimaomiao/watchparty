// Maps by names people choose, as the plain objects the scripts still in JavaScript index (R.suboffsets, R.subfiles).
// Between TypeScript files it is a Map.
export type Dict<T> = Record<string, T | undefined>;

const isEmpty = <T>(o: unknown): o is Dict<T> => typeof o === 'object' && o !== null && !Object.keys(o).length;

/** An empty one: with no prototype, so nothing is in it that nobody put there. */
export function dict<T>(): Dict<T> {
  const o: unknown = Object.create(null);
  if (isEmpty<T>(o)) return o;
  throw new Error('an empty object has something in it');
}
