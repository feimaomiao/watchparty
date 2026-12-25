import { replyTo } from '../messages.ts';
import type { MessageRow } from '../rows.ts';
import { chat, show } from './chat.ts';
import { focusBox } from './input.ts';

export function startReply({ msg, meta }: MessageRow): void {
  show({ reply: replyTo(msg, meta.name) });
  focusBox();
}
export function cancelReply(): void {
  if (chat.get().reply) show({ reply: null });
}
