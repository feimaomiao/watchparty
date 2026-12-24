// A map as an object that JavaScript beside us indexes by a name somebody chose (a call id, a user): it has no
// prototype, so that nobody is called "constructor". In TypeScript alone it is a Map.

const isEmpty = <T>(o: object): o is Record<string, T> => !Object.keys(o).length;

export function dict<T>(): Record<string, T> {
  const made: unknown = Object.create(null);
  if (typeof made === 'object' && made !== null && isEmpty<T>(made)) return made;
  throw new Error('unreachable: a new object is empty');
}

export function own(o: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key);
}
