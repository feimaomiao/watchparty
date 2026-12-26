export class CodedError extends Error {
  readonly code: string;
  constructor(code: string, text?: string) {
    super(text || code);
    this.code = code;
  }
}

/** A browser's own DOMException has a number as its `code` (an AbortError 20). */
export function codeOf(e: unknown): string | number {
  if (typeof e !== 'object' || e === null || !('code' in e)) return '';
  return typeof e.code === 'string' || typeof e.code === 'number' ? e.code : '';
}

export function thrown(e: unknown): { name: string; message: string } {
  const of = (key: 'name' | 'message') => {
    const v: unknown = typeof e === 'object' && e !== null && key in e ? Reflect.get(e, key) : '';
    return typeof v === 'string' ? v : '';
  };
  return { name: of('name'), message: of('message') };
}
