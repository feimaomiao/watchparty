import type { Snapshot } from '../call/view.ts';
import { renderBadge } from '../overlay/page/badge.ts';
import { state } from '../overlay/page/core.ts';
import { applyLayout } from '../overlay/page/layout.ts';
import { currentLayout, layoutPrefs } from '../overlay/page/prefs.ts';
import { reportDisplaySize } from './display-size.ts';
import { renderDock, renderMoreChips } from './dock.ts';
import { camPlace, flyFrom, flyTo, noteBoxes } from './glide.ts';
import { placeTiles } from './homes.ts';
import { maybeRejoin } from './join.ts';
import { camsOn, renderTiles } from './look.ts';
import { at } from './page.ts';
import { noteMicGone, notePureSwitch, noteRoster, noteSoundFallback } from './said.ts';
import { slotEl } from './stage.ts';
import { V } from './state.ts';
import { dropAllTiles } from './tiles.ts';
import { closePop, popWin } from './video-tab.ts';
import { reportTileHeal, syncPip } from './watchdog.ts';

export function relayout(): void {
  if (state.callSnap) renderCall(state.callSnap);
  else applyLayout();
}
export function renderCall(snap: Snapshot): void {
  state.callSnap = snap;
  notePureSwitch(snap);
  noteRoster(snap);
  noteMicGone(snap);
  noteSoundFallback(snap);
  maybeRejoin(snap);
  const p = state.panel,
    area = state.callRoot;
  if (!p || !area) return;
  const fly = flyFrom(snap.inCall ? camPlace() : '');
  applyLayout();
  renderDock(snap);
  p.classList.toggle('wp-in-call', snap.inCall);
  if (!snap.inCall) {
    clearCall(snap, area);
    return;
  }
  const eff = currentLayout(),
    prefs = layoutPrefs(),
    floatMode = eff.videoMode === 'float';
  const now = Date.now();
  const popW = popWin();
  document.body.classList.toggle('wp-callpop', !!popW);
  for (const k of syncPip()) reportTileHeal(k, ['pip-stale'], now);
  const cams = camsOn(snap),
    order = renderTiles(snap, cams, prefs, now);
  const homes = {
    tiles: order.flatMap(k => V.callTiles[k] ?? []),
    speaker: prefs.view === 'speaker',
    floatMode,
    pure: eff.pure,
    popW,
    slot: slotEl(),
    noCams: !cams.length
  };
  const n = placeTiles(snap, homes, at(area, 'callgrid'));
  area.classList.toggle('wp-has-video', !floatMode && n > 0);
  flyTo(fly);
  noteBoxes();
  renderMoreChips(snap);
  renderBadge();
  reportDisplaySize();
}
function clearCall(snap: Snapshot, area: HTMLElement): void {
  closePop();
  document.body.classList.remove('wp-callpop');
  dropAllTiles();
  V.camRot = null;
  state.camSpot = null;
  V.camExtra = [];
  renderMoreChips(snap);
  area.classList.remove('wp-has-video');
}
