import { renderDock } from '../../callview/dock.ts';
import { mountDock, mountSettings } from '../../callview/mount.tsx';
import { relayout } from './asks.ts';
import { renderBadge } from './badge.ts';
import { state } from './core.ts';
import { placeDock, wireDockHide } from './dock-hide.ts';
import { within } from './find.ts';
import { NO_DRAG, contain, dragBox, savePos, wholeView } from './float.ts';
import { prefSet, sidePref } from './prefs.ts';

export function buildDock(): void {
  const d = document.createElement('div');
  d.className = 'wp-dock wp-dark';
  d.setAttribute('role', 'toolbar');
  d.setAttribute('aria-label', 'Watch Party controls');
  contain(d);
  d.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || within(e, NO_DRAG)) return;
    dragBox(e, d, { view: wholeView }, function (q) {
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
