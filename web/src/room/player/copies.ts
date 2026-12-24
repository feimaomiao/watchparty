// The whole copies on this browser, as the player that plays one sees them.
import type { Player } from '../app.ts';
import { fromHere } from './asks.ts';
import { R } from './from-room.ts';
import { playDone } from './play-row.ts';

/** A whole copy of the item is here (true when it can't be told: then it's taken as there). */
export function copyHere(id: string): boolean {
  const s = window.__wpLocalCopy?.status(id);
  return !s || s.state === 'done';
}
/** The whole copy this player plays isn't one here any more (deleted, outdated). */
export const copyGone = (p: Player): boolean => !!p.copy && p.kind === 'file' && !copyHere(p.item);
/**
 * The copies changed (local-copy.js onChange): a whole copy deleted under the player (2026-11-25: the
 * page had it ready, the viewer deleted it, Play failed on it) loads again where the room is, from its
 * pieces or a stream, before the <video> trips over a file that's gone.
 */
export function copyCheck(): void {
  const p = R.P;
  if (!p || p.loading || !copyGone(p)) return;
  playDone('failed', p);
  R.loadItem(p.item, { ...fromHere(p), why: 'copy-gone', trigger: 'fallback' });
}
