// The room's <video>s, for a browser where each one needs a tap of its own (Safari on an iPhone): before it, one loads
// no more of a file than its metadata, plays no sound, and a jump it was asked for never ends, not even once it plays.
// load() during a tap is enough, for as long as the element lives, and with nothing to load too: every tap leaves some
// ready for the loads to come, as one episode follows another with nobody near the screen.
import type { Player } from '../app.ts';
import { R } from '../page/core.ts';

const SPARES = 8;
const spare: HTMLVideoElement[] = [];
const early: HTMLVideoElement[] = []; // made before any tap

export function newVideo(): HTMLVideoElement {
  let v = spare.pop();
  if (!v) early.push((v = document.createElement('video')));
  return v;
}

/** The browser stopped at the metadata of the file it plays: the rest waits for a tap. */
export function isHeld({ kind, meta, v }: Player): boolean {
  return kind === 'file' && meta && !!v?.paused && v.readyState === 1 && v.networkState === 1; // (HAVE_METADATA, NETWORK_IDLE)
}
/** During a click or a key. refused: this page couldn't play sound until now. */
export function tapped(refused: boolean): void {
  while (spare.length < SPARES) {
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
