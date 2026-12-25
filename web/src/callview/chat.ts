// The chat, opened, closed and switched off by its button.
import { O, state } from './from-overlay.ts';
import { named } from './page.ts';

export function toggle(): void {
  state.open = !state.open;
  O.applyLayout();
  if (state.open) {
    state.unread = 0;
    O.renderBadge();
    O.wakeChat(true);
    state.panel?.querySelector<HTMLElement>(named('input'))?.focus();
  } else {
    O.clearNewbar(state.panel);
    O.clearDivider(); // you've seen them; the next batch away gets a fresh marker
  }
}
// The chat button opens the chat; with the chat switched off (in a call) it switches it back on.
export function chatButtonClick(): void {
  if (O.currentLayout().chat) toggle();
  else switchChatOn();
}
function switchChatOn(): void {
  O.prefSet('wp_chat', '1');
  state.unread = 0;
  if (!state.open) toggle();
  O.relayout();
  O.wakeChat(true);
}
