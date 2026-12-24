// The room's socket as everything here sends on it, and the server's clock. socket.ts opens it and hears it.
import type { HelloIn, PageMessage } from '../../shared/protocol.gen.ts';
import { roomApp } from '../app.ts';
import { R } from './core.ts';
import { clockOffset } from '../socket-health.ts';

export const wire: { ws: WebSocket | null } = { ws: null };

/** Another script's own frame, as it is. */
export function sendText(text: string): boolean {
  try {
    if (wire.ws?.readyState === 1) {
      wire.ws.send(text);
      return true;
    }
  } catch {}
  return false;
}
// true when the socket took the frame (a latch on what was said must not outlive a frame that wasn't)
export const send = (m: PageMessage | HelloIn): boolean => sendText(JSON.stringify(m));
// Something of the room's changed by this viewer, sent at once. False when the room can't be reached, which
// a pop-up says: the control goes back to what the room has.
export function sendChange(m: PageMessage): boolean {
  if (roomApp().send(m)) return true;
  R.notice("The room can't be reached right now: that wasn't saved", 'cloud_off');
  return false;
}

interface Sample {
  c: number;
  s: number;
  r: number;
}
const clock: { samples: Sample[]; offset: number } = { samples: [], offset: 0 };
/** The server's clock, as well as it is known, ms. */
export const sNow = (): number => Date.now() + clock.offset;

export function clockPing(): void {
  send({ type: 'clock', c: Date.now() });
}
/** The room has answered: `now` is the server's time, rough until the pings answer. */
export function clockStart(now: number): void {
  if (typeof now === 'number') clock.offset = now - Date.now();
  clock.samples = [];
  for (let i = 0; i < 5; i++) setTimeout(clockPing, i * 200);
}
export function onClock(m: { c: number; s: number }): void {
  if (!m.c) return; // (the liveness question's answer: not a sample)
  clock.samples.push({ c: m.c, s: m.s, r: Date.now() });
  if (clock.samples.length > 8) clock.samples.shift();
  const best = clockOffset(clock.samples);
  if (best) clock.offset = best.offset;
}
