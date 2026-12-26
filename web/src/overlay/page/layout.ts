import { callReattach } from '../../callview/page.ts';
import { renderSettings } from '../../callview/settings-draw.ts';
import { ensureCamCol, ensureStage, placeStage, slotEl } from '../../callview/stage.ts';
import { valuesOf } from '../../shared/dict.ts';
import { dropToasts } from '../../stickers/toasts.ts';
import { renderBadge } from './badge.ts';
import { armChatIdle, placeChat, unplaceChat } from './chat-box.ts';
import { state } from './core.ts';
import { placeDock } from './dock-hide.ts';
import { find } from './find.ts';
import { columnWidth } from './float.ts';
import { applyChatAlpha, chatVisible, currentLayout, sidePref } from './prefs.ts';

export function seatCameras(panel: HTMLElement, call: HTMLElement): void {
  const messages = find(panel, 'msgs');
  if (!messages || messages.previousSibling === call) return;
  panel.insertBefore(call, messages);
  callReattach(call);
}

export function applyLayout(): void {
  const p = state.panel,
    b = document.body;
  if (!p) return;
  const eff = currentLayout(),
    inCall = !!state.callSnap?.inCall;
  const panelDocked = eff.chat && !eff.chatFloat && state.open;
  const slot = !!slotEl();
  const camColumn = inCall && eff.videoMode === 'sidebar' && !panelDocked && !eff.pure && !slot;
  const left = sidePref() === 'left';
  if (b.classList.contains('wp-side-left') !== left) {
    b.classList.add('wp-side-switch');
    b.classList.toggle('wp-side-left', left);
    void b.offsetWidth; // apply the jump before transitions come back
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        b.classList.remove('wp-side-switch');
      });
    });
  }
  b.classList.toggle('wp-chat-off', !eff.chat);
  b.classList.toggle('wp-chatfloat', eff.chatFloat);
  p.classList.toggle('wp-dark', eff.chatFloat);
  // (the stage is hidden by this class, never removed: detaching a picture-in-picture video ends it)
  b.classList.toggle('wp-pure', eff.pure);
  if (eff.pure) ensureStage();
  b.classList.toggle('wp-callslot', slot);
  const C = window.__wpCall;
  if (C?.setPure && state.pureSent !== eff.pure) {
    state.pureSent = eff.pure;
    C.setPure(eff.pure);
  }
  const call = state.callRoot;
  if (call) {
    const home = camColumn ? ensureCamCol() : p;
    if (home === p) seatCameras(p, call);
    else if (call.parentNode !== home) {
      home.appendChild(call);
      callReattach(call); // a moved <video> pauses: re-attach + play
    }
  }
  state.camcol?.classList.toggle('wp-in-call', camColumn);
  b.classList.toggle('wp-open', panelDocked || camColumn);
  b.classList.toggle('wp-chat-docked', panelDocked);
  b.classList.toggle('wp-chat-float', eff.chatFloat && state.open);
  const sig = [
    sidePref(),
    window.innerWidth,
    window.innerHeight,
    columnWidth(),
    b.classList.contains('wp-chat-float'),
    eff.pure,
    slot
  ].join();
  if (sig !== state.viewSig) {
    state.viewSig = sig;
    placeAll();
  }
  applyChatAlpha();
  armChatIdle();
  renderSettings();
  renderBadge();
  if (chatVisible()) dropToasts();
}
function placeAll(): void {
  if (document.body.classList.contains('wp-chat-float')) placeChat();
  else unplaceChat();
  for (const box of valuesOf(state.boxes)) box.place();
  placeStage();
  placeDock();
}
export function oncePerFrame(fn: () => void): () => void {
  let pending = false,
    again = false,
    at = 0;
  return function () {
    // (a background tab gets no animation frame)
    if (pending && Date.now() - at < 250) {
      again = true;
      return;
    }
    pending = true;
    again = false;
    at = Date.now();
    requestAnimationFrame(function () {
      pending = false;
      if (!again) return;
      again = false;
      fn();
    });
    fn();
  };
}
