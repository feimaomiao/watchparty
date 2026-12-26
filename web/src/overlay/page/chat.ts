import { flushSync } from 'react-dom';
import { draw } from '../../ui/draw.ts';
import { createStore } from '../../ui/store.ts';
import type { Emoticon, NamedEmote } from '../app.ts';
import type { ReplyTo } from '../messages.ts';
import type { Rows } from '../rows.ts';

interface Chat {
  title: string;
  status: { text: string; tip: string; live: boolean };
  rows: Rows;
  fresh: number;
  flash: number | null;
  typing: string;
  reply: ReplyTo | null;
  suggested: { items: readonly (Emoticon | NamedEmote)[]; at: number };
  picker: boolean;
}
export const chat = createStore<Chat>({
  title: 'Watch Party',
  status: { text: '', tip: '', live: true },
  rows: [],
  fresh: 0,
  flash: null,
  typing: '',
  reply: null,
  suggested: { items: [], at: -1 },
  picker: false
});

let frame = false;
export function show(change: Partial<Chat>): void {
  if (frame) chat.set(change);
  else draw(chat, change);
}
export function together(does: () => void): void {
  if (frame) return does();
  frame = true;
  try {
    flushSync(does);
  } finally {
    frame = false;
  }
}
