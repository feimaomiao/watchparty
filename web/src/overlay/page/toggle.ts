import { relayout } from './asks.ts';
import { renderBadge } from './badge.ts';
import { wakeChat } from './chat-box.ts';
import { state } from './core.ts';
import { wakeDock } from './dock-hide.ts';
import { focusBox } from './input.ts';
import { applyLayout } from './layout.ts';
import { clearDivider, clearNewbar } from './lines.ts';
import { currentLayout, prefSet } from './prefs.ts';

export function toggle(): void {
  state.open = !state.open;
  applyLayout();
  if (state.open) {
    state.unread = 0;
    renderBadge();
    wakeChat(true);
    focusBox();
  } else {
    clearNewbar();
    clearDivider();
  }
}
export function chatButtonClick(): void {
  if (currentLayout().chat) toggle();
  else switchChatOn();
}
export function focusChatButton(): void {
  wakeDock();
  state.dock?.querySelector<HTMLElement>('.wp-btn')?.focus();
}
function switchChatOn(): void {
  prefSet('wp_chat', '1');
  state.unread = 0;
  if (!state.open) toggle();
  relayout();
  wakeChat(true);
}
