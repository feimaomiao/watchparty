import type { Channel } from '../host.ts';
import { sendText } from './wire.ts';

const open = new Set<Channel>(),
  room: { joined: string | null } = { joined: null };

export function openChannel(): Channel {
  const ch: Channel = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data) {
      if (ch.readyState !== 1) return;
      if (!/^\{"type":\s*"hello"/.test(data)) {
        sendText(data);
        return;
      }
      setTimeout(() => {
        if (ch.readyState === 1) ch.onmessage?.({ data: room.joined });
      }, 0);
    },
    close: () => drop(ch)
  };
  open.add(ch);
  if (room.joined !== null) setTimeout(() => start(ch), 0);
  return ch;
}
function start(ch: Channel): void {
  if (ch.readyState !== 0) return;
  ch.readyState = 1;
  ch.onopen?.({});
}
function drop(ch: Channel): void {
  const was = ch.readyState;
  ch.readyState = 3;
  open.delete(ch);
  if (was !== 3) ch.onclose?.({});
}

export function channelsStart(joined: string): void {
  room.joined = joined;
  open.forEach(start);
}
export function channelsHear(data: string): void {
  for (const ch of [...open]) if (ch.readyState === 1) ch.onmessage?.({ data });
}
export function channelsClose(): void {
  room.joined = null;
  for (const ch of [...open]) drop(ch);
}
