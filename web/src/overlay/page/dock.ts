import { renderDock } from '../../callview/dock.ts';
import { mountDock, mountSettings } from '../../callview/mount.tsx';
import { relayout } from './asks.ts';
import { renderBadge } from './badge.ts';
import { state } from './core.ts';
import { placeDock, wireDockHide } from './dock-hide.ts';
import { within } from './find.ts';
import { NO_DRAG, contain, dragBox, savePos, wholeView } from './float.ts';
import { prefSet, sidePref } from './prefs.ts';

// ---- chat button: always on screen, draggable; where it sits picks the sidebar's side ----
// ---- the pill: chat button + settings + call controls in one draggable dock ----
// The chat button is the pill's first button (unread badge on it); the pill is dragged by
// its grip or background, and the half of the screen it's left on picks the sidebar's side.
// Everything you'd reach for is there whatever is showing (chat hidden, cameras only, no call); what is in it is
// callview/dock-view.tsx's.
export function buildDock(): void {
  const d = document.createElement('div');
  d.className = 'wp-dock wp-dark';
  d.setAttribute('role', 'toolbar');
  d.setAttribute('aria-label', 'Watch Party controls');
  contain(d);
  d.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || within(e, NO_DRAG)) return;
    dragBox(e, d, { view: wholeView }, function (q) {
      // the sidebar docks on the half of the screen the pill was left on
      const side = q.left + q.width / 2 < window.innerWidth / 2 ? 'left' : 'right';
      const changed = side !== sidePref();
      if (changed) prefSet('wp_side', side);
      savePos('wp_dock_pos', d);
      if (changed) relayout();
      placeDock();
    });
  });
  document.body.appendChild(d);
  state.dock = d;
  mountDock(d);
  state.btn = d.querySelector<HTMLElement>('.wp-btn');
  mountSettings();
  wireDockHide(d);
  renderDock(state.callSnap);
  placeDock();
  renderBadge();
}
