import type { Channel } from '../host.ts';
import { sendText } from './wire.ts';

const open = new Set<Channel>(),
  room: { joinedFrame: string | null } = { joinedFrame: null };
const isHello = (frame: string): boolean => /^\{"type":\s*"hello"/.test(frame);

export function openChannel(): Channel {
  const ch: Channel = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data) {
      if (ch.readyState !== 1) return;
      if (isHello(data)) answerHello(ch);
      else sendText(data);
    },
    close: () => drop(ch)
  };
  open.add(ch);
  if (room.joinedFrame !== null) setTimeout(() => start(ch), 0);
  return ch;
}
function answerHello(ch: Channel): void {
  setTimeout(() => {
    if (ch.readyState === 1) ch.onmessage?.({ data: room.joinedFrame });
  }, 0);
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

export function channelsStart(joinedFrame: string): void {
  room.joinedFrame = joinedFrame;
  open.forEach(start);
}
export function channelsHear(data: string): void {
  for (const ch of [...open]) if (ch.readyState === 1) ch.onmessage?.({ data });
}
export function channelsClose(): void {
  room.joinedFrame = null;
  for (const ch of [...open]) drop(ch);
}
