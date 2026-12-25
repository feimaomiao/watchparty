import { state } from './core.ts';
import { within } from './find.ts';
import { dragBox, floatView, savePos, savedPos } from './float.ts';
import { prefGet, prefSet, sidePref } from './prefs.ts';
import type { At } from '../app.ts';
import { FLOAT_MARGIN, chatHeight, chatWidth, floatPlace } from '../places.ts';

function stopIdle(): void {
  if (state.chatIdleTimer) clearTimeout(state.chatIdleTimer);
  state.chatIdleTimer = null;
}
// hovered, or typed in
const inUse = (): boolean => state.chatHover || !!state.panel?.contains(document.activeElement);

// Floating chat: goes half see-through 8 s after the last activity unless hovered or typing
// in it (wp-chat-idle), and solid again on activity.
// armChatIdle is the passive path (layout re-applied on every call snapshot): it starts the
// countdown if none is running but never restarts one — otherwise talking keeps it awake.
export function armChatIdle(): void {
  const b = document.body;
  if (!b.classList.contains('wp-chat-float')) {
    stopIdle();
    b.classList.remove('wp-chat-idle');
    return;
  }
  if (state.chatIdleTimer || b.classList.contains('wp-chat-idle')) return;
  wakeChat();
}
// Activity (hover, focus, a new message, opening it): restart the countdown.
export function wakeChat(fresh?: boolean): void {
  const b = document.body;
  stopIdle();
  if (!b.classList.contains('wp-chat-float')) {
    b.classList.remove('wp-chat-idle');
    return;
  }
  const busy = inUse();
  if (fresh || busy) b.classList.remove('wp-chat-idle');
  if (busy) return;
  state.chatIdleTimer = setTimeout(function () {
    state.chatIdleTimer = null;
    if (inUse()) return;
    document.body.classList.add('wp-chat-idle');
  }, 8000);
}

// ---- floating chat (the panel itself, dragged by its header) ----
export function chatPointerDown(e: PointerEvent, resize: boolean): void {
  const p = state.panel;
  if (!p || e.button !== 0 || !document.body.classList.contains('wp-chat-float')) return;
  if (!resize && within(e, 'button, a, input, select, textarea')) return;
  dragBox(
    e,
    p,
    { resize: resize, left: p.classList.contains('wp-chat--grip-left'), width: chatWidth, height: chatHeight },
    function (q) {
      savePos('wp_chat_pos', p);
      if (resize) prefSet('wp_chat_size', Math.round(q.width) + ',' + Math.round(q.height));
      placeChat();
    }
  );
}
// Default: bottom-right of the movie, above the room's control bar.
export function placeChat(): void {
  const p = state.panel;
  if (!p || p.classList.contains('wp-box--drag')) return;
  const v = floatView(),
    M = FLOAT_MARGIN;
  const sz = prefGet('wp_chat_size', '').split(',');
  const w = chatWidth(sz[0] || 340, v.w),
    h = chatHeight(sz[1] || Math.min(v.h * 0.52, 520), v.h - 2 * M);
  p.style.width = w + 'px';
  p.style.height = h + 'px';
  const pos = savedPos('wp_chat_pos');
  let at: At;
  if (pos) at = floatPlace(pos[0], pos[1], w, h, v.w, v.h, v.x0);
  // default: bottom corner on the chat button's side, leaving the button's lane (64 px) free
  else if (sidePref() === 'left') at = { left: v.x0 + 72, top: Math.max(M, v.h - h - 104) };
  else at = { left: Math.max(v.x0 + M, v.x0 + v.w - w - 72), top: Math.max(M, v.h - h - 104) };
  p.style.left = at.left + 'px';
  p.style.top = at.top + 'px';
  p.classList.toggle('wp-chat--grip-left', at.left + w / 2 > v.x0 + v.w / 2);
}
export function unplaceChat(): void {
  const p = state.panel;
  if (!p) return;
  p.style.left = p.style.top = p.style.width = p.style.height = '';
  p.classList.remove('wp-chat--grip-left');
}
