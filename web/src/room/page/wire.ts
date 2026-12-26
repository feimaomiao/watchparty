import type { HelloIn, PageMessage } from '../../shared/protocol.gen.ts';
import { R } from './core.ts';
import { clockOffset } from '../socket-health.ts';

export const wire: { ws: WebSocket | null } = { ws: null };

export function sendText(text: string): boolean {
  try {
    if (wire.ws?.readyState === 1) {
      wire.ws.send(text);
      return true;
    }
  } catch {}
  return false;
}
export const send = (m: PageMessage | HelloIn): boolean => sendText(JSON.stringify(m));
export function sendOnce(
  latch: 'sentReadyRev' | 'sentEndedRev' | 'sentNextRev',
  m: PageMessage & { rev: number }
): boolean {
  if (R[latch] === m.rev || !send(m)) return false;
  R[latch] = m.rev;
  return true;
}
export function sendChange(m: PageMessage): boolean {
  if (R.send(m)) return true;
  R.notice("The room can't be reached right now: that wasn't saved", 'cloud_off');
  return false;
}

interface Sample {
  c: number;
  s: number;
  r: number;
}
const clock: { samples: Sample[]; offset: number } = { samples: [], offset: 0 };
export const sNow = (): number => Date.now() + clock.offset;

const PROBE_C = 0;
export function clockPing(): void {
  send({ type: 'clock', c: Date.now() });
}
export const clockProbe = (): boolean => send({ type: 'clock', c: PROBE_C });
export function clockStart(now: number): void {
  if (typeof now === 'number') clock.offset = now - Date.now();
  clock.samples = [];
  for (let i = 0; i < 5; i++) setTimeout(clockPing, i * 200);
}
export function onClock(m: { c: number; s: number }): void {
  if (m.c === PROBE_C) return;
  clock.samples.push({ c: m.c, s: m.s, r: Date.now() });
  if (clock.samples.length > 8) clock.samples.shift();
  const best = clockOffset(clock.samples);
  if (best) clock.offset = best.offset;
}
