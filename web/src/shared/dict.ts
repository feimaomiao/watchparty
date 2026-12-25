// A map as an object, for what is JSON on its way in or out (the index of the copies, what a call reports), and for the
// state that was one from the start (the call's peers, the room's subtitles): it has no prototype, so nobody is called
// "constructor". A new map of ours is a Map.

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
