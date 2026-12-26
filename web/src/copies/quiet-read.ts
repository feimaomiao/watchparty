import { CodedError } from '../shared/errors.ts';

// A fetch has no timeout of its own: one that went quiet (a connection dead on a link that roamed or slept) left
// the player stalled with no end.
export const READ_QUIET_MS = 15000;
export function quietWatch(ms: number, ctrl: AbortController) {
  let t: number | undefined,
    late = false;
  return {
    arm(): void {
      clearTimeout(t);
      t = setTimeout(() => {
        late = true;
        ctrl.abort();
      }, ms);
    },
    calm: (): void => clearTimeout(t),
    wentQuiet: (): boolean => late
  };
}
export function quietRead(
  url: string,
  signal?: AbortSignal | null,
  quietMs?: number,
  fetchFn?: (url: string, init: RequestInit) => Promise<Response>
): Promise<ArrayBuffer> {
  const ctrl = new AbortController(),
    quiet = quietWatch(quietMs || READ_QUIET_MS, ctrl);
  function stop() {
    ctrl.abort();
  }
  function over() {
    quiet.calm();
    if (signal) signal.removeEventListener('abort', stop);
  }
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', stop);
  }
  quiet.arm();
  return (fetchFn || fetch)(url, { signal: ctrl.signal, cache: 'no-store' })
    .then(function (r) {
      if (r.status === 409 || r.status === 403 || r.status === 404) throw new CodedError('gone');
      if (r.status !== 206) throw new CodedError('http' + r.status);
      quiet.arm();
      if (!r.body?.getReader) return r.arrayBuffer();
      const reader = r.body.getReader(),
        chunks: Uint8Array[] = [];
      let n = 0;
      function step(): Promise<void> {
        return reader.read().then(function (x) {
          if (x.done) return;
          quiet.arm();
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
        throw quiet.wentQuiet() ? new CodedError('timeout') : e;
      }
    );
}
