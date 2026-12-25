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

/** The cameras' place in the chat's panel: over the messages. (There are none while the panel is broken.) */
export function seatCameras(panel: HTMLElement, call: HTMLElement): void {
  const messages = find(panel, 'msgs');
  if (!messages || messages.previousSibling === call) return;
  panel.insertBefore(call, messages);
  callReattach(call);
}

// Runs on every call.js snapshot (~1/s while anyone talks): nothing here may restart timers
// or re-place boxes unless something actually changed.
export function applyLayout(): void {
  const p = state.panel,
    b = document.body;
  if (!p) return;
  const eff = currentLayout(),
    inCall = !!state.callSnap?.inCall;
  // The column: the chat panel when the chat is docked and open (cameras on top of it with
  // Sidebar video); otherwise, in a call with Sidebar video, a column for the cameras alone.
  const panelDocked = eff.chat && !eff.chatFloat && state.open;
  // the party room's info view can give the call half the page (callview/stage.ts slotEl): no column then
  const slot = !!slotEl();
  const camColumn = inCall && eff.videoMode === 'sidebar' && !panelDocked && !eff.pure && !slot;
  // Switching sides moves the HIDDEN panel from off-screen right to off-screen left (or back);
  // with its slide transition it would sweep across the screen. No animation for that jump.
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
  p.classList.toggle('wp-dark', eff.chatFloat); // (over the video: dark on a light page too)
  b.classList.toggle('wp-video-float', inCall && eff.videoMode === 'float' && !eff.pure);
  // pure call: the stage covers the area over the movie (shown/hidden by this class, never
  // removed: a picture-in-picture tile inside it must not be detached)
  b.classList.toggle('wp-pure', eff.pure);
  if (eff.pure) ensureStage();
  b.classList.toggle('wp-callslot', slot); // (room.css splits the info view on it)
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
  // Everything floating is placed relative to the area over the movie: re-place it all when
  // that area (or the floating chat's presence) changes, not on every snapshot.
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
  if (chatVisible()) dropToasts(); // (the chat has them now)
}
function placeAll(): void {
  if (document.body.classList.contains('wp-chat-float')) placeChat();
  else unplaceChat();
  for (const box of valuesOf(state.boxes)) box.place();
  placeStage();
  placeDock();
}
// A burst of events (a drag-resize, a fullscreen change) runs fn at once for the first, then at most
// once more, on the next animation frame, for any that came in between: one layout pass a frame,
// not one an event. (The leading call keeps a single event's effect synchronous.)
export function oncePerFrame(fn: () => void): () => void {
  let pending = false,
    again = false,
    at = 0;
  return function () {
    // (a frame that never comes, e.g. a background tab, can't swallow later events)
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
