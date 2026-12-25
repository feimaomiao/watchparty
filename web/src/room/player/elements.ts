// The room's <video>s, for a browser where each one needs a tap of its own (Safari on an iPhone): before it, one loads
// no more of a file than its metadata, plays no sound, and a jump it was asked for never ends, not even once it plays.
// load() during a tap is enough, for as long as the element lives, and with nothing to load too: every tap leaves some
// ready for the loads to come, as one episode follows another with nobody near the screen. A browser that lets a page set an
// element's volume has none of this: only an iPhone's (and an iPad's) does either.
import { volumeLocked } from '../../shared/volume-lock.ts';
import type { Player } from '../app.ts';
import { R } from '../page/core.ts';

const SPARES = 8;
const spare: HTMLVideoElement[] = [];
const early: HTMLVideoElement[] = []; // made before any tap
let each: boolean | null = null; // each one needs a tap; null: not known yet

/** Whether every tap counts here, and not the first alone. As long as nobody knows it does. */
export const tapsCount = (): boolean => each !== false;
export function askTaps(): void {
  volumeLocked().then(
    is => {
      each = is;
      if (!is) early.length = spare.length = 0;
    },
    () => {}
  );
}

export function newVideo(): HTMLVideoElement {
  const ready = spare.pop();
  if (ready) return ready;
  const v = document.createElement('video');
  if (tapsCount()) early.push(v);
  return v;
}

/** The browser stopped at the metadata of the file it plays: the rest waits for a tap. */
export function isHeld({ kind, meta, v }: Player): boolean {
  return tapsCount() && kind === 'file' && meta && !!v?.paused && v.readyState === 1 && v.networkState === 1; // (HAVE_METADATA, NETWORK_IDLE)
}
/** During a click or a key. refused: this page couldn't play sound until now. */
export function tapped(refused: boolean): void {
  while (tapsCount() && spare.length < SPARES) {
    const v = document.createElement('video');
    v.load();
    spare.push(v);
  }
  // (the next episode's, made ready off the page (ahead.ts))
  for (const v of early.splice(0)) if (!v.parentNode && v.readyState <= 1) v.load();
  const p = R.P;
  if (!p?.v) return;
  if (isHeld(p)) R.loadAgain(p, { trigger: 'tap' });
  else if (refused && p.v.paused) {
    p.v.play()?.catch(() => {}); // (the room may start it long after this tap)
    p.v.pause();
  }
}
