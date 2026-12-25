import { dockStore } from '../../callview/dock-store.ts';
import { host } from '../../room/host.ts';
import { floatPlace } from '../places.ts';
import { state } from './core.ts';
import { within } from './find.ts';
import { floatView, savedPos } from './float.ts';
import { dockIdleMs, sidePref } from './prefs.ts';

// The dock keeps out of the movie: gone dockIdleMs() after the mouse stops, back when it moves or
// a message arrives. One size whenever it shows (no small pill that grows on hover: at the right
// and bottom edges the growth had to go left/up and pulled the pill out from under the mouse).
// The delay (or never) is the viewer's pick in Settings > Hide these controls.
// Held up while it's in use (hovered, settings / Call menu open, keyboard focus in it, dragging,
// or the browser wants a click to enable call audio).
const DOCK_SHOW_GUARD_MS = 600; // clicks the dock ignores right after reappearing (renderDockLook)
// Kept in the area over the movie. Default: the screen edge on the sidebar's side, middle —
// where the chat button always was.
export function placeDock(): void {
  const d = state.dock;
  if (!d || d.classList.contains('wp-box--drag')) return;
  const v = floatView(),
    pos = savedPos('wp_dock_pos') || [sidePref() === 'left' ? 0 : 1, 0.5];
  // Measure at the left edge: a fixed box shrinks to the room right of it, so measured where it
  // sat near the right edge, the dock wrapped into rows and was placed that way.
  d.style.left = '0px';
  const at = floatPlace(pos[0], pos[1], d.offsetWidth, d.offsetHeight, v.w, v.h, v.x0);
  d.style.left = at.left + 'px';
  d.style.top = at.top + 'px';
  state.dockW = d.offsetWidth;
}
// ...and stays while the page has no movie to keep out of (the party room's info view: __wpHost.infoUp())
function dockHideMs(): number {
  return host().infoUp() ? 0 : dockIdleMs();
}
function dockBusy(): boolean {
  const d = state.dock,
    { menu, settings, tray } = dockStore.get();
  if (state.stkDrag || tray) return true;
  // keyboard focus only: a clicked button keeps focus too, and must not pin the dock open
  const at = document.activeElement;
  let focused = !!d && !!at && d.contains(at);
  try {
    focused &&= !!at?.matches(':focus-visible');
  } catch {}
  return !!d && (d.classList.contains('wp-box--drag') || focused || settings || menu || !!state.callSnap?.audioBlocked);
}
export function renderDockLook(): void {
  const d = state.dock;
  if (!d) return;
  const shown = !dockHideMs() || dockBusy() || state.dockHover || state.dockAwake;
  if (shown && !state.dockAwake) wakeDock(); // busy: count down again once it's done
  // Reappearing under a still-moving mouse: the click aimed at the room page beneath it
  // must not land on Leave, so for a moment only the chat button takes a click.
  if (shown && d.classList.contains('wp-dock--gone')) state.dockShownAt = Date.now();
  d.classList.toggle('wp-dock--gone', !shown);
  if (d.offsetWidth !== state.dockW) placeDock();
}
export function wakeDock(): void {
  const now = Date.now();
  if (state.dockAwake && now - state.dockWokeAt < 250) return; // mousemove fires a lot
  state.dockWokeAt = now;
  if (state.dockIdleTimer) clearTimeout(state.dockIdleTimer);
  state.dockIdleTimer = null;
  if (dockHideMs())
    state.dockIdleTimer = setTimeout(function () {
      state.dockIdleTimer = null;
      state.dockAwake = false;
      renderDockLook();
    }, dockHideMs());
  if (!state.dockAwake) {
    state.dockAwake = true;
    renderDockLook();
  }
}
export function wireDockHide(d: HTMLElement): void {
  d.addEventListener('mouseenter', function () {
    state.dockHover = true;
    renderDockLook();
  });
  d.addEventListener('mouseleave', function () {
    state.dockHover = false;
    wakeDock();
    renderDockLook();
  });
  d.addEventListener('focusin', renderDockLook); // (hidden from a finger, it still takes the focus of a keyboard)
  d.addEventListener('focusout', function () {
    setTimeout(renderDockLook, 0);
  });
  // just reappeared (renderDockLook): anything but the chat button waits until it can be seen
  // (mouse clicks only: detail 0 = keyboard or script, which aim at a control they can see)
  const tooSoon = function (e: MouseEvent): void {
    if (e.detail > 0 && Date.now() - state.dockShownAt < DOCK_SHOW_GUARD_MS && !within(e, '.wp-btn')) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  d.addEventListener('mousedown', tooSoon, true); // (the Call menu opens at this one)
  d.addEventListener('click', tooSoon, true);
  // A finger has no way to bring it back but a tap, and one on the movie would pause it for everyone: that tap is
  // the dock's alone. (asked at the press: Safari says 'mouse' of a finger's click)
  let forDock = false;
  document.addEventListener(
    'pointerdown',
    e => (forDock = e.pointerType === 'touch' && d.classList.contains('wp-dock--gone')),
    { capture: true, passive: true }
  );
  document.addEventListener('click', e => forDock && within(e, '#wp-video') && e.stopPropagation(), true);
  for (const t of ['mousemove', 'pointerdown', 'touchstart', 'wheel'])
    document.addEventListener(t, wakeDock, { capture: true, passive: true });
  state.dockAwake = false;
  wakeDock();
}
