import { dockStore } from '../../callview/dock-store.ts';
import { host } from '../../room/host.ts';
import { floatPlace } from '../places.ts';
import { state } from './core.ts';
import { within } from './find.ts';
import { floatView, savedPos } from './float.ts';
import { dockIdleMs, sidePref } from './prefs.ts';

const DOCK_SHOW_GUARD_MS = 600;
export function placeDock(): void {
  const d = state.dock;
  if (!d || d.classList.contains('wp-box--drag')) return;
  const v = floatView(),
    pos = savedPos('wp_dock_pos') || [sidePref() === 'left' ? 0 : 1, 0.5];
  // Measure at the left edge: a fixed box shrinks to the room right of it.
  d.style.left = '0px';
  const at = floatPlace(pos[0], pos[1], d.offsetWidth, d.offsetHeight, v.w, v.h, v.x0);
  d.style.left = at.left + 'px';
  d.style.top = at.top + 'px';
  state.dockW = d.offsetWidth;
}
function dockHideMs(): number {
  return host().infoUp() ? 0 : dockIdleMs();
}
function dockBusy(): boolean {
  const d = state.dock,
    { callMenuOpen, settings, stickerTrayOpen } = dockStore.get();
  if (state.stkDrag || stickerTrayOpen) return true;
  const at = document.activeElement;
  let focused = !!d && !!at && d.contains(at);
  try {
    focused &&= !!at?.matches(':focus-visible');
  } catch {}
  return (
    !!d &&
    (d.classList.contains('wp-box--drag') || focused || settings || callMenuOpen || !!state.callSnap?.audioBlocked)
  );
}
export function renderDockLook(): void {
  const d = state.dock;
  if (!d) return;
  const shown = !dockHideMs() || dockBusy() || state.dockHover || state.dockAwake;
  if (shown && !state.dockAwake) wakeDock();
  if (shown && d.classList.contains('wp-dock--gone')) state.dockShownAt = Date.now();
  d.classList.toggle('wp-dock--gone', !shown);
  if (d.offsetWidth !== state.dockW) placeDock();
}
export function wakeDock(): void {
  const now = Date.now();
  if (state.dockAwake && now - state.dockWokeAt < 250) return;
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
  d.addEventListener('focusin', renderDockLook);
  d.addEventListener('focusout', function () {
    setTimeout(renderDockLook, 0);
  });
  // (detail 0: a click by keyboard or script)
  const tooSoon = function (e: MouseEvent): void {
    if (e.detail > 0 && Date.now() - state.dockShownAt < DOCK_SHOW_GUARD_MS && !within(e, '.wp-btn')) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  d.addEventListener('mousedown', tooSoon, true);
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
