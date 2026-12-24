/** The part of a Resource Timing entry that says which connection a request went on. */
export type ConnectTiming = Pick<PerformanceResourceTiming, 'connectStart' | 'connectEnd'>;

/**
 * 'n': a new one had to be opened (Chrome closes every HTTP/2 connection when the OS reports a network change), 'r':
 * the one already there was reused, '': the entry doesn't say (no timing across origins, an old browser).
 */
export function connKind(entry: Partial<ConnectTiming> | null | undefined): '' | 'n' | 'r' {
  const end = entry?.connectEnd ?? 0;
  if (!(end > 0)) return '';
  return end > (entry?.connectStart ?? NaN) ? 'n' : 'r';
}
