import { replyTo } from '../messages.ts';
import type { MessageRow } from '../rows.ts';
import { chat, show } from './chat.ts';
import { state } from './core.ts';
import { typed } from './find.ts';

export function startReply({ msg, meta }: MessageRow): void {
  show({ reply: replyTo(msg, meta.name) });
  if (state.panel) typed(state.panel).focus();
}
export function cancelReply(): void {
  if (chat.get().reply) show({ reply: null });
}
