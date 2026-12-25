// The seek bar under a hand, a finger or the arrow keys: it shows where that is, and the room goes there once it is let
// go of. In thousandths of the film.
import { say } from '../shown.ts';
import { R, shown } from '../page/core.ts';

let from: string | null = null; // where it was as it was taken hold of
const { clock } = shown;

/** Pressed, before it moves. */
export function grab(value: string): void {
  from = value;
}
export function drag(value: string): void {
  say(clock, { held: +value });
}
export function drop(value: string): void {
  from = null;
  const { duration } = clock.get(),
    pos = (duration * +value) / 1000;
  say(clock, { held: null, ...(duration && { at: +value, pos }) });
  if (duration) R.seekRoom(pos);
}
/** Let go of where it was: the browser says nothing of that, and the bar goes on with the film. */
export function release(value: string): void {
  if (value === from) lose();
}
/** The hand is gone, and it is nobody's pick. */
export function lose(): void {
  from = null;
  say(clock, { held: null });
}
