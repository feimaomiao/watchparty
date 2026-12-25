// What the chat sends.
import type { PageMessage } from '../../shared/protocol.gen.ts';
import { state } from './core.ts';

// Returns false when the socket is down. Callers that owe the user a confirmation must
// check it: reconnect backoff climbs to 15s, and a command that silently does nothing
// for that long reads as a broken feature.
export function sendControl(m: PageMessage): boolean {
  if (state.ws?.readyState !== 1) return false;
  state.ws.send(JSON.stringify(m));
  return true;
}
function sendTyping(active: boolean): void {
  if (active) {
    const t = Date.now();
    if (state.typingActive && t - state.lastTypingSent < 2000) return; // throttle refreshes
    state.typingActive = true;
    state.lastTypingSent = t;
    sendControl({ type: 'typing', state: true });
  } else {
    if (!state.typingActive) return;
    state.typingActive = false;
    sendControl({ type: 'typing', state: false });
  }
}
export function stopTypingTimer(): void {
  if (state.typingTimer) clearTimeout(state.typingTimer);
  state.typingTimer = null;
}
/** What is in the box changed: typing, for 3 s more, unless there is nothing in it. */
export function typedNow(text: string): void {
  if (!text.trim()) return stopTyping();
  sendTyping(true);
  stopTypingTimer();
  state.typingTimer = setTimeout(() => sendTyping(false), 3000);
}
export function stopTyping(): void {
  stopTypingTimer();
  sendTyping(false);
}
export function sendReact(id: string, emoji: string): void {
  sendControl({ type: 'react', id, emoji });
}
