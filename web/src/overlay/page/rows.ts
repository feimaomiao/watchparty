// The chat's messages: what comes in, and what of them changes.
import type { JoinedOut, PresentOut } from '../../shared/protocol.gen.ts';
import type { ChatMessage } from '../messages.ts';
import type { Look } from '../rows.ts';
import { hasDivider, messageOf, redrawn, withMessage, withPics, withReaction } from '../rows.ts';
import { renderBadge } from './badge.ts';
import { chat, draw, show } from './chat.ts';
import { wakeChat } from './chat-box.ts';
import { BASE, O, state } from './core.ts';
import { wakeDock } from './dock-hide.ts';
import { myNames } from './draw.ts';
import { following } from './follow.ts';
import { chatVisible } from './prefs.ts';

const look = (): Look => ({
  user: state.user,
  names: myNames(),
  emotes: state.emoteMap,
  gone: state.goneGifs,
  pics: state.pics,
  base: BASE
});

/** The room's list, in place of the one there is. */
export function showHistory(history: ChatMessage[]): void {
  const from = look();
  show({ rows: history.reduce<ReturnType<typeof withMessage>>((rows, m) => withMessage(rows, m, from), []) });
}
/** replay: from the history, which isn't new to anyone. */
export function addMessage(m: ChatMessage, replay?: boolean): void {
  draw(() => {
    const { rows, fresh } = chat.get(),
      // the first unread one while the chat is closed
      first = !replay && !state.open && !hasDivider(rows);
    chat.set({
      rows: withMessage(rows, m, look(), first),
      fresh: !replay && state.open && !following() ? fresh + 1 : fresh
    });
  });
  if (!replay) unseen();
  O.maybeToast(m, replay);
}
/** A live message is in: one more that nobody has seen, unless the chat is on screen. */
function unseen(): void {
  if (chatVisible()) return wakeChat(true);
  state.unread++;
  renderBadge();
  wakeDock();
}
export const setReaction = (id: string, emoji: string, users: string[]): void =>
  show({ rows: withReaction(chat.get().rows, id, emoji, users, state.user) });

// An attached GIF's picture is gone (its owner removed it: the server says so, or it doesn't load): its name
// is drawn, here and on the movie. Until the next `joined`, in case only the connection was. key: gifKey's.
export function gifGone(key: string): void {
  if (state.goneGifs.has(key)) return;
  state.goneGifs.add(key);
  redrawEmotes();
}
// The `joined` frame (and its history) usually lands before /emotes.json does, so those
// rows were tokenized against an empty map and show emote names as plain words. Each time
// the map arrives or changes, what is there is read again.
export function redrawEmotes(): void {
  show({ rows: redrawn(chat.get().rows, look()) });
  O.refreshStickerFaces();
}
// ---- account pictures (Settings > You, home/you.tsx) ----
// user -> picture ids from `joined` (the history's authors) and `who` (joined, present: everyone here,
// '' when they have none). What's on screen follows: the chat's rows here, the call's name cards at
// their next drawing (overlay-call.js).
export function notePics(m: Partial<Pick<JoinedOut, 'pics'>> & Pick<PresentOut, 'who'>): void {
  Object.assign(state.pics, m.pics);
  for (const p of m.who ?? []) state.pics[p.user] = p.pic || '';
  show({ rows: withPics(chat.get().rows, look()) });
}

let flash: number | undefined;
/** The message a reply answers, in the middle of the list and lit up. One that is gone from it: nothing. */
export function jumpTo(id: string): void {
  const row = messageOf(chat.get().rows, id),
    at = [...(state.panel?.querySelectorAll<HTMLElement>('.wp-msg') ?? [])].filter(el => el.dataset.wpId === id).at(-1);
  if (!row || !at) return;
  at.scrollIntoView({ block: 'center' });
  clearTimeout(flash); // (the last one's would cut this one short)
  show({ flash: null });
  void at.offsetWidth; // (it starts again on the row that has it)
  show({ flash: row.key });
  flash = setTimeout(() => show({ flash: null }), 1200);
}
