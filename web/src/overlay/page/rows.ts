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

export function showHistory(history: ChatMessage[]): void {
  const from = look();
  show({ rows: history.reduce<ReturnType<typeof withMessage>>((rows, m) => withMessage(rows, m, from), []) });
}
export function addMessage(m: ChatMessage, replay?: boolean): void {
  const { rows, fresh } = chat.get(),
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
function unseen(): void {
  if (chatVisible()) return wakeChat(true);
  state.unread++;
  renderBadge();
  wakeDock();
}
export const setReaction = (id: string, emoji: string, users: string[]): void =>
  show({ rows: withReaction(chat.get().rows, id, emoji, users, state.user) });

export function redrawEmotes(): void {
  show({ rows: redrawn(chat.get().rows, look()) });
  refreshStickerFaces();
}
export function notePics(m: Partial<Pick<JoinedOut, 'pics'>> & Pick<PresentOut, 'who'>): void {
  Object.assign(state.pics, m.pics);
  for (const p of m.who ?? []) state.pics[p.user] = p.pic || '';
  show({ rows: withPics(chat.get().rows, look()) });
}

let flash: number | undefined;
export function jumpTo(id: string): void {
  const row = messageOf(chat.get().rows, id),
    at = [...(state.panel?.querySelectorAll<HTMLElement>('.wp-msg') ?? [])].filter(el => el.dataset.wpId === id).at(-1);
  if (!row || !at) return;
  at.scrollIntoView({ block: 'center' });
  clearTimeout(flash);
  show({ flash: null });
  void at.offsetWidth;
  show({ flash: row.key });
  flash = setTimeout(() => show({ flash: null }), 1200);
}
