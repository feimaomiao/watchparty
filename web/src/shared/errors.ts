// Errors our own code tells apart by a short `code` ('timeout', 'auth', 'slot', 'http404').

/** Its `name` stays 'Error': a name of its own is how a browser's errors are known from ours (cutKind). */
export class CodedError extends Error {
  readonly code: string;
  constructor(code: string, text?: string) {
    super(text || code);
    this.code = code;
  }
}

/**
 * The `code` of whatever was thrown, '' for none. A browser's own DOMException has a number there (an AbortError 20):
 * no code of ours, but no "none" either.
 */
export function codeOf(e: unknown): string | number {
  if (typeof e !== 'object' || e === null || !('code' in e)) return '';
  return typeof e.code === 'string' || typeof e.code === 'number' ? e.code : '';
}
