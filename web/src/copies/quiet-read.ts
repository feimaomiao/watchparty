import { CodedError } from '../shared/errors.ts';

// A range of the server's conversion, whole, for the player: the bytes or a failure, never neither.
// hls.js's own loaders time out, and its retries follow from that; these stand in for them, and a
// fetch has no timeout of its own -- one that went quiet (a connection dead on a link that roamed or
// slept) left the player stalled and the room waiting for it, with no end (2026-11-10 review). No
// answer, or no more of the body, for quietMs: stopped, as code 'timeout'. signal: the player's own
// stop. What's asked for is in the index, so the server has it: it never waits for the conversion.
export const READ_QUIET_MS = 15000;
export function quietRead(
  url: string,
  signal?: AbortSignal | null,
  quietMs?: number,
  fetchFn?: (url: string, init: RequestInit) => Promise<Response>
): Promise<ArrayBuffer> {
  const ctrl = new AbortController();
  let late = false,
    t: number | undefined;
  function arm() {
    clearTimeout(t);
    t = setTimeout(function () {
      late = true;
      ctrl.abort();
    }, quietMs || READ_QUIET_MS);
  }
  function stop() {
    ctrl.abort();
  }
  function over() {
    clearTimeout(t);
    if (signal) signal.removeEventListener('abort', stop);
  }
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', stop);
  }
  arm();
  return (fetchFn || fetch)(url, { signal: ctrl.signal, cache: 'no-store' })
    .then(function (r) {
      if (r.status === 409 || r.status === 403 || r.status === 404) throw new CodedError('gone');
      if (r.status !== 206) throw new CodedError('http' + r.status);
      arm();
      if (!r.body?.getReader) return r.arrayBuffer(); // (nothing to watch: the one wait is for all of it)
      const reader = r.body.getReader(),
        chunks: Uint8Array[] = [];
      let n = 0;
      function step(): Promise<void> {
        return reader.read().then(function (x) {
          if (x.done) return;
          arm();
          chunks.push(x.value);
          n += x.value.length;
          return step();
        });
      }
      return step().then(function () {
        const out = new Uint8Array(n);
        let at = 0;
        chunks.forEach(function (c) {
          out.set(c, at);
          at += c.length;
        });
        return out.buffer;
      });
    })
    .then(
      function (b) {
        over();
        return b;
      },
      function (e) {
        over();
        throw late ? new CodedError('timeout') : e;
      }
    );
}
