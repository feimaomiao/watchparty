const isEmpty = <T>(o: unknown): o is Record<string, T> =>
  typeof o === 'object' && o !== null && !Object.keys(o).length;

export function dict<T>(): Record<string, T> {
  const made: unknown = Object.create(null);
  if (isEmpty<T>(made)) return made;
  throw new Error('unreachable: a new object is empty');
}

export const valuesOf = <T>(map: Record<string, T> | null | undefined): T[] => (map ? Object.values(map) : []);

export const own = (o: object, key: string): boolean => Object.hasOwn(o, key);

export const lookUp = <T>(map: Record<string, T> | null | undefined, key: string): T | undefined =>
  map && Object.hasOwn(map, key) ? map[key] : undefined;
