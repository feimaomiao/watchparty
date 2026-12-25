/** What a list, a map or a search gave, which has to be there: a test goes no further without it. */
export function must<T>(x: T | null | undefined): T {
  if (x === null || x === undefined) throw new Error('not there');
  return x;
}
