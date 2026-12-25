// A map as an object, for the JavaScript beside us that indexes it by a name somebody chose (a call id, a user, an
// item): it has no prototype, so nobody is called "constructor". Between TypeScript files it is a Map.

const isEmpty = <T>(o: unknown): o is Record<string, T> =>
  typeof o === 'object' && o !== null && !Object.keys(o).length;

export function dict<T>(): Record<string, T> {
  const made: unknown = Object.create(null);
  if (isEmpty<T>(made)) return made;
  throw new Error('unreachable: a new object is empty');
}

/** What is in one there may not be. */
export const valuesOf = <T>(map: Record<string, T> | null | undefined): T[] => (map ? Object.values(map) : []);

/** Whether `key` is `o`'s own: "constructor" is not, in an object that has a prototype. */
export const own = (o: object, key: string): boolean => Object.hasOwn(o, key);

/** What a map has at `key`, undefined for nothing of its own. */
export const lookUp = <T>(map: Record<string, T> | null | undefined, key: string): T | undefined =>
  map && Object.hasOwn(map, key) ? map[key] : undefined;
