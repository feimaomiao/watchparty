import type { CopyRecord, WholeWord } from './index-file.ts';

// A deadline that counts only time the tab is in front: onLate() once `ms` run out while it is.
// Chrome doesn't load media in a hidden tab that hasn't played any, so the copy check's <video>
// never answered in a background tab and every check failed as 'probe' though the copy was whole
// (2026-11-08, a viewer's room tab). A tab that has played answers hidden too, so the check
// starts at once either way; run out while hidden -> onWait() (once), then a fresh `ms` from the
// moment the tab is shown. -> cancel(). tm: { set, clear } (tests).
interface Timer {
  set(f: () => void, ms: number): number;
  clear(t: number): void;
}
const pageTimer: Timer = { set: (f, ms) => setTimeout(f, ms), clear: t => clearTimeout(t) };
type Seen = Pick<Document, 'hidden'> & {
  addEventListener(type: 'visibilitychange', heard: () => void): void;
  removeEventListener(type: 'visibilitychange', heard: () => void): void;
};
export function visibleDeadline(
  doc: Seen,
  ms: number,
  onLate: () => void,
  onWait?: () => void,
  tm: Timer = pageTimer
): () => void {
  let t: number | null = null,
    onVis: (() => void) | null = null,
    waited = false;
  function arm() {
    t = tm.set(up, ms);
  }
  function up() {
    t = null;
    if (!doc.hidden) {
      onLate();
      return;
    }
    if (!waited) {
      waited = true;
      onWait?.();
    }
    const shown = () => {
      if (doc.hidden) return;
      doc.removeEventListener('visibilitychange', shown);
      onVis = null;
      arm();
    };
    onVis = shown;
    doc.addEventListener('visibilitychange', shown);
  }
  arm();
  return function cancel() {
    if (t !== null) tm.clear(t);
    if (onVis) doc.removeEventListener('visibilitychange', onVis);
    t = null;
    onVis = null;
  };
}
// The server's word for a copy read from its cache, for a tab that can't check the copy itself yet
// (/copies/index: the server indexed that very file as it fetched it from Jellyfin). j: its answer;
// rec: the copy here; want: the item's length in seconds (0: not known). True only when it is that
// file, whole (its closing mfra is in), every byte of it is here and it is the item's length, with
// the tolerance the tab's own check has. Anything else is "can't say", never "bad": the tab's own
// check decides then, once it can.
export function cacheVouches(
  j: WholeWord | null | undefined,
  rec: Pick<CopyRecord, 'ver' | 'bytes'> | null | undefined,
  want: number
): boolean {
  if (j?.ok !== true || j.done !== true || !rec?.ver || j.ver !== rec.ver) return false;
  if (
    j.bad ||
    j.init == null ||
    j.whole !== true ||
    typeof j.secs !== 'number' ||
    j.size !== rec.bytes ||
    !(rec.bytes > 0)
  )
    return false;
  return !want || Math.abs(j.secs - want) <= Math.max(5, want * 0.01);
}
