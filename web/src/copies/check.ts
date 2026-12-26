import type { CopyRecord, WholeWord } from './index-file.ts';

// Chrome doesn't load media in a hidden tab that hasn't played any, so the deadline counts only time in front.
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
