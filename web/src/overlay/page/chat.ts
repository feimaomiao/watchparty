// What the chat shows (list.tsx, form.tsx, panel.tsx draw it).
import { flushSync } from 'react-dom';
import { createStore } from '../../ui/store.ts';
import type { Emoticon, NamedEmote } from '../app.ts';
import type { ReplyTo } from '../messages.ts';
import type { Rows } from '../rows.ts';

interface Chat {
  title: string;
  status: { text: string; tip: string; live: boolean }; // not live: no light
  rows: Rows;
  fresh: number; // new messages below what the viewer reads
  flash: number | null; // the key of the message a reply jumped to
  typing: string;
  reply: ReplyTo | null; // the message being answered
  suggested: { items: readonly (Emoticon | NamedEmote)[]; at: number }; // for the word being typed; none: no list
  picker: boolean; // the emote picker is open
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

let batches = 0;
/** What `does` changes is on the page when this returns, in one drawing: one in another is part of it. */
export function draw(does: () => void): void {
  if (batches) return does();
  batches++;
  try {
    flushSync(does);
  } finally {
    batches--;
  }
}
export const show = (change: Partial<Chat>): void => draw(() => chat.set(change));
