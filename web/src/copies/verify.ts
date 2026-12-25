import { cacheVouches, visibleDeadline } from './check.ts';
import type { CopyRecord, WholeWord } from './index-file.ts';
import { err, resolved } from './state.ts';
import { copyUrl } from './store.ts';

// the copy really is the movie: exact size, or (a conversion, size unknown) the right length.
// The length check gets PROBE_MS of the tab in front (visibleDeadline); onWait() runs if it has to
// wait for the tab, and the signal (the job's Stop) ends a wait.
// ask (a copy read from the server's cache): -> the server's /copies/index answer for that file.
// While the tab is hidden it stands in for the <video> (cacheVouches), so a tab in the background
// that never played media saves the copy and goes on to the next one, instead of every download
// queued behind it waiting for the tab to be looked at (2026-11-09). onServer() runs if it did.
// An answer that can't vouch (the server asked during a network drop, another file by now) is asked
// for again a few times; the tab's own check stays the fallback throughout.
const PROBE_MS = 30000,
  ASK_AGAIN_MS = 20000,
  ASK_TRIES = 10;
interface VerifyOptions {
  signal: AbortSignal;
  onWait(): void;
  ask: (() => Promise<WholeWord | undefined>) | null;
  onServer(): void;
}
export function verify(rec: CopyRecord, o: VerifyOptions): Promise<void> {
  if (rec.expected) return rec.bytes === rec.expected ? resolved() : Promise.reject(err('short'));
  const want = (rec.runTicks || 0) / 1e7,
    { ask, signal } = o;
  return copyUrl(rec).then(
    url =>
      new Promise<void>((res, rej) => {
        if (signal.aborted) {
          rej(err('stopped'));
          return;
        }
        const v = document.createElement('video');
        let over = false,
          asks = 0,
          asking = false,
          askT: number | undefined;
        const cancel = visibleDeadline(
          document,
          PROBE_MS,
          () => done(err('probe', 'no answer in ' + PROBE_MS / 1000 + ' s')),
          () => o.onWait()
        );
        function onAbort() {
          done(err('stopped'));
        }
        signal.addEventListener('abort', onAbort);
        function askServer() {
          if (over || asking || !ask || !document.hidden || asks >= ASK_TRIES) return;
          asks++;
          asking = true;
          const again = () => {
            asking = false;
            if (!over) {
              clearTimeout(askT);
              askT = setTimeout(askServer, ASK_AGAIN_MS);
            }
          };
          ask().then(j => {
            if (over) return;
            if (cacheVouches(j, rec, want)) {
              o.onServer();
              done();
            } else again();
          }, again);
        }
        if (ask) document.addEventListener('visibilitychange', askServer);
        function done(e?: Error) {
          if (over) return;
          over = true;
          cancel();
          clearTimeout(askT);
          if (ask) document.removeEventListener('visibilitychange', askServer);
          signal.removeEventListener('abort', onAbort);
          v.removeAttribute('src');
          try {
            v.load();
          } catch {}
          if (e) rej(e);
          else res();
        }
        v.preload = 'metadata';
        v.muted = true;
        v.onloadedmetadata = () => {
          done(
            !want || Math.abs(v.duration - want) <= Math.max(5, want * 0.01)
              ? undefined
              : err('short', 'copy is ' + Math.round(v.duration) + ' s, the movie ' + Math.round(want) + ' s')
          );
        };
        v.onerror = () => {
          done(err('probe', "the browser can't read it" + (v.error?.code ? ', media error ' + v.error.code : '')));
        };
        v.src = url;
        askServer();
      })
  );
}
