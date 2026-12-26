// Safari on an iPhone wants a tap for each <video>: before it, one loads no more of a file than its metadata, plays no
// sound, and a jump asked of it never ends. load() during a tap is enough, for as long as the element lives, with
// nothing to load too.
import type { Player } from '../app.ts';
import { R } from '../page/core.ts';
import { askLock, isLocked } from './lock.ts';

const SPARES = 8,
  HAVE_METADATA = 1,
  NETWORK_IDLE = 1;
const spare: HTMLVideoElement[] = [];
const early: HTMLVideoElement[] = [];

export const tapsCount = (): boolean => isLocked() !== false;
export function askTaps(): void {
  askLock(is => {
    if (!is) early.length = spare.length = 0;
  });
}

export function newVideo(): HTMLVideoElement {
  const ready = spare.pop();
  if (ready) return ready;
  const v = document.createElement('video');
  if (tapsCount()) early.push(v);
  return v;
}

export function isHeld({ kind, meta, v }: Player): boolean {
  return (
    tapsCount() &&
    kind === 'file' &&
    meta &&
    !!v?.paused &&
    v.readyState === HAVE_METADATA &&
    v.networkState === NETWORK_IDLE
  );
}
export function tapped(soundWasRefused: boolean): void {
  while (tapsCount() && spare.length < SPARES) {
    const v = document.createElement('video');
    v.load();
    spare.push(v);
  }
  for (const v of early.splice(0)) if (!v.parentNode && v.readyState <= HAVE_METADATA) v.load();
  const p = R.P;
  if (!p?.v) return;
  if (isHeld(p)) R.loadAgain(p, { kind: 'again', trigger: 'tap' });
  else if (soundWasRefused && p.v.paused) {
    p.v.play()?.catch(() => {});
    p.v.pause();
  }
}
