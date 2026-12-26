import { CodedError, codeOf, thrown } from '../shared/errors.ts';

export const RETRY_TRIES = 8,
  RETRY_MAX_MS = 30000;
export function retryWait(tries: number): number {
  return tries > RETRY_TRIES ? -1 : Math.min(3000 * tries, RETRY_MAX_MS);
}
export function netFailure(e: unknown): boolean {
  const code = codeOf(e);
  return !code || /^http5/.test(String(code)) || code === 'stall';
}
// The storage is full: what we counted ourselves, or the browser's own error, which has a name to go by (its code is a number)
export function noRoom(e: unknown): boolean {
  return codeOf(e) === 'space' || thrown(e).name === 'QuotaExceededError';
}

export const outOfSpace = (): CodedError => new CodedError('space', 'out of storage space');

export type CutPhase = 'connect' | 'body' | 'write';
export interface Cut {
  t: number;
  ran: number;
  kind: string;
  got: number;
  hidden: boolean;
  offline: boolean;
  net: boolean;
  conn: '' | 'n' | 'r' | 'x';
}

export function cutKind(e: unknown, phase?: CutPhase): string {
  const own = codeOf(e),
    code = typeof own === 'string' ? own : '';
  if (code === 'stall' || /^http\d/.test(code)) return code;
  const name = thrown(e).name;
  return (
    (phase || 'connect') +
    (name && name !== 'TypeError' && name !== 'Error' ? '/' + name.replace(/[^A-Za-z]/g, '').slice(0, 20) : '')
  );
}
export const CUTS_MAX = 30;
export function cutsNote(cuts: Cut[] | undefined): string {
  return (cuts ?? [])
    .map(
      c =>
        Math.round(c.t / 1000) +
        '+' +
        Math.round(c.ran / 1000) +
        ':' +
        c.kind +
        ':' +
        Math.round(c.got / 1e5) / 10 +
        ':' +
        (c.hidden ? 'h' : '') +
        (c.offline ? 'o' : '') +
        (c.net ? 'e' : '') +
        (c.conn || '')
    )
    .join(';');
}
