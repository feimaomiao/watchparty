// ---- call UI (renders call.js snapshots into the dock, the column and the windows) ----
import type { Snapshot } from '../call/view.ts';
import { renderDock, renderMoreChips } from './dock.ts';
import { O, state } from './from-overlay.ts';
import { camPlace, flyFrom, flyTo, noteBoxes } from './glide.ts';
import { placeTiles } from './homes.ts';
import { maybeRejoin } from './join.ts';
import { camsOn, renderTiles } from './look.ts';
import { stopMicMeter } from './mic.ts';
import { callPart } from './page.ts';
import { noteMicGone, notePureSwitch, noteRoster, noteSoundFallback } from './said.ts';
import { slotEl } from './stage.ts';
import { V } from './state.ts';
import { dropAllTiles } from './tiles.ts';
import { closePop, popWin } from './video-tab.ts';
import { reportTileHeal, syncPip } from './watchdog.ts';

// Re-render after a settings change: renderCall when there is a snapshot (it re-applies the
// layout first), else just the layout.
export function relayout(): void {
  if (state.callSnap) renderCall(state.callSnap);
  else O.applyLayout();
}
export function renderCall(snap: Snapshot): void {
  state.callSnap = snap;
  notePureSwitch(snap);
  noteRoster(snap);
  noteMicGone(snap);
  noteSoundFallback(snap);
  maybeRejoin(snap);
  const p = state.panel;
  if (!p) return;
  const fly = flyFrom(snap.inCall ? camPlace() : '');
  O.applyLayout(); // moves the call area first, so everything below renders in place
  renderDock(snap);
  p.classList.toggle('wp-in-call', snap.inCall);
  const area = callPart('call');
  if (!snap.inCall) {
    clearCall(snap, area);
    return;
  }
  const eff = O.currentLayout(),
    prefs = O.layoutPrefs(),
    floatMode = eff.videoMode === 'float';
  const now = Date.now();
  // in the video tab (popOut): every picture goes to its stage, and this page's stays hidden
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
  const n = placeTiles(snap, homes, callPart('callgrid'));
  area.classList.toggle('wp-has-video', !floatMode && n > 0);
  flyTo(fly);
  noteBoxes();
  renderMoreChips(snap);
  O.renderBadge();
  O.renderSettings();
  O.reportDisplaySize();
}
function clearCall(snap: Snapshot, area: HTMLElement): void {
  closePop();
  document.body.classList.remove('wp-callpop');
  dropAllTiles();
  V.camRot = null;
  state.camSpot = null;
  V.camExtra = [];
  V.camMoreOpen = false;
  renderMoreChips(snap);
  area.classList.remove('wp-has-video');
  stopMicMeter();
}
