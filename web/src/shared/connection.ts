/** A request in Resource Timing: what only its entry has is missing in one of another kind. */
export interface RequestEntry extends PerformanceEntry {
  readonly initiatorType?: string;
  readonly responseEnd?: number;
  readonly connectStart?: number;
  readonly connectEnd?: number;
}

/**
 * 'n': a new one had to be opened (Chrome closes every HTTP/2 connection when the OS reports a network change), 'r':
 * the one already there was reused, '': the entry doesn't say (no timing across origins, an old browser).
 */
export function connKind(entry: Pick<RequestEntry, 'connectStart' | 'connectEnd'> | null | undefined): '' | 'n' | 'r' {
  const end = entry?.connectEnd ?? 0;
  if (!(end > 0)) return '';
  return end > (entry?.connectStart ?? NaN) ? 'n' : 'r';
}

/** What the browser guesses of the network it is on (Chrome). */
export interface NetworkGuess {
  downlink?: number;
  rtt?: number;
  effectiveType?: string;
}
declare global {
  interface Navigator {
    connection?: NetworkGuess;
  }
}

/** A speed, in bits/s. */
export function fmtRate(bps: number): string {
  return bps >= 1e6 ? +(bps / 1e6).toFixed(1) + ' Mbps' : Math.round(bps / 1e3) + ' kbps';
}
