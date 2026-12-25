import type { OverlayView } from '../app.ts';
import { callButtonView } from '../call.ts';
import { unreadBadge } from '../messages.ts';
import { state } from './core.ts';
import { chatVisible } from './prefs.ts';

export function renderBadge(): void {
  const btn = state.btn,
    b = btn?.querySelector<HTMLElement>('.wp-badge');
  if (!btn || !b) return;
  const seen = chatVisible(),
    n = seen ? '' : unreadBadge(state.unread);
  btn.classList.toggle('wp-btn--open', seen);
  btn.setAttribute('aria-pressed', seen ? 'true' : 'false');
  btn.classList.toggle('wp-btn--alert', !!n);
  if (n) b.textContent = n;
  b.style.display = n ? '' : 'none';
  announce();
}
// 'wp-overlay' on window says the view changed (from renderBadge, which every
// layout change, message and call snapshot passes through).
export function overlayView(): OverlayView {
  const snap = state.callSnap,
    cv = callButtonView(snap),
    names = new Set<string>();
  for (const m of snap?.members ?? []) {
    const n = m && (m.nick || m.user);
    if (n) names.add(n);
  }
  return {
    chat: chatVisible(),
    unread: state.unread || 0,
    inCall: !!snap?.inCall,
    members: [...names],
    canCall: cv.state !== 'hidden' && !cv.disabled
  };
}
let announced = '';
function announce(): void {
  const s = JSON.stringify(overlayView());
  if (s === announced) return;
  announced = s;
  try {
    window.dispatchEvent(new Event('wp-overlay'));
  } catch {}
}
