import { codeOf, thrown } from '../shared/errors.ts';

// A download cut by the network resumes on its own. tries: failures in a row that brought nothing
// (bytes since the last one start the count again, so a long download over a link that drops every
// few minutes never runs out); -> the wait before the next try, or -1 to give up.
export const RETRY_TRIES = 8,
  RETRY_MAX_MS = 30000;
export function retryWait(tries: number): number {
  return tries > RETRY_TRIES ? -1 : Math.min(3000 * tries, RETRY_MAX_MS);
}
// a failure the network may be to blame for (not a refusal, a full disk, a bad copy)
export function netFailure(e: unknown): boolean {
  const code = codeOf(e);
  return !code || /^http5/.test(String(code)) || code === 'stall';
}
// The storage is full: what we counted ourselves, or the browser's own error, which has a name to go by (its code is a number)
export function noRoom(e: unknown): boolean {
  return codeOf(e) === 'space' || thrown(e).name === 'QuotaExceededError';
}

/** Where an attempt was: no answer yet, in the answer, or saving a chunk. */
export type CutPhase = 'connect' | 'body' | 'write';
export interface Cut {
  t: number; // ms into the run
  ran: number; // ms the attempt lasted
  kind: string;
  got: number; // bytes it saved
  hidden: boolean;
  offline: boolean;
  net: boolean;
  // How this server's own connection was when asked right after: 'n' a new one had to be opened (the browser had
  // dropped that one too), 'r' the old one was reused (only the download's went), 'x' no answer, '' not known
  conn: '' | 'n' | 'r' | 'x';
}

// -- why a download was cut (the copy row's `cuts`; 2026-11-10: 37 retries in one download and no
// word on what ended each) --
// What ended one attempt: 'stall' (ours: no bytes for STALL_MS), 'http503', or where the attempt was
// when the browser's error came -- 'connect' (no answer yet), 'body' (the answer broke off), 'write'
// (saving a chunk: the disk, not the network) -- with the error's name when it says more than the
// plain network TypeError.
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
// The cuts of one download run, "t+ran:kind:MB:flags;…": seconds into the run, seconds the attempt
// lasted, cutKind, MB it saved, and flags -- h the tab was hidden, o the browser said offline, e an
// online/offline event in the seconds before, then connKind's letter or x (this server didn't
// answer either: the link was down). The first CUTS_MAX only; `retries` counts them all.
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
