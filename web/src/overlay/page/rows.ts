// The chat's messages: what comes in, and what of them changes.
import type { JoinedOut, PresentOut } from '../../shared/protocol.gen.ts';
import { refreshStickerFaces } from '../../stickers/board.ts';
import { maybeToast } from '../../stickers/toasts.ts';
import type { ChatMessage } from '../messages.ts';
import { hasDivider, messageOf, redrawn, withMessage, withPics, withReaction } from '../rows.ts';
import type { Look } from '../rows.ts';
import { renderBadge } from './badge.ts';
import { wakeChat } from './chat-box.ts';
import { chat, show } from './chat.ts';
import { BASE, state } from './core.ts';
import { wakeDock } from './dock-hide.ts';
import { myNames } from './draw.ts';
import { following, measure } from './follow.ts';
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
  const { rows, fresh } = chat.get(),
    // the first unread one while the chat is closed
    first = !replay && !state.open && !hasDivider(rows),
    seen = !replay && state.open;
  if (seen) measure();
  show({
    rows: withMessage(rows, m, look(), first),
    fresh: seen && !following() ? fresh + 1 : fresh
  });
  if (!replay) unseen();
  maybeToast(m, replay);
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

// The `joined` frame (and its history) usually lands before /emotes.json does, so those
// rows were tokenized against an empty map and show emote names as plain words. Each time
// the map arrives or changes, what is there is read again.
export function redrawEmotes(): void {
  show({ rows: redrawn(chat.get().rows, look()) });
  refreshStickerFaces();
}
// ---- account pictures (Settings > You, home/you.tsx) ----
// user -> picture ids from `joined` (the history's authors) and `who` (joined, present: everyone here,
// '' when they have none). What's on screen follows: the chat's rows here, the call's name cards at
// their next drawing (callview/stage.ts).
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
