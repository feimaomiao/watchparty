import type { Player } from '../app.ts';
import { R } from '../page/core.ts';
import { playDone } from './play-row.ts';

export function copyHere(id: string): boolean {
  const s = window.__wpLocalCopy?.status(id);
  return !s || s.state === 'done';
}
export const copyGone = (p: Player): boolean => !!p.copy && p.kind === 'file' && !copyHere(p.item);
export function copyCheck(): void {
  const p = R.P;
  if (!p || p.loading || !copyGone(p)) return;
  playDone('failed', p);
  R.loadAgain(p, { why: 'copy-gone', trigger: 'fallback', tries: 0 });
}
