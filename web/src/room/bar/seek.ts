import { say } from '../shown.ts';
import { R, shown } from '../page/core.ts';

let from: string | null = null;
const { clock } = shown;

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
/** A range input fires no `change` when it is let go at the value it was taken at. */
export function release(value: string): void {
  if (value === from) lose();
}
export function lose(): void {
  from = null;
  say(clock, { held: null });
}
