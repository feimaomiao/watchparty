// Where each tile goes: the stage, one grid (Speaker view), or a place each.
import type { Snapshot } from '../call/view.ts';
import { gridLayout, speakerCols } from '../overlay/cams.ts';
import { stageRects } from '../overlay/stage.ts';
import { dropBox, speakerBox, tileBox } from './boxes.ts';
import { named } from './page.ts';
import { ensureSlotStage, ensureStage, renderStageNote, renderStagePeople, stagePlace, unstage } from './stage.ts';
import { V } from './state.ts';
import { homeTile } from './tiles.ts';
import { SELF, SPK } from './types.ts';
import type { Tile } from './types.ts';

export interface Homes {
  tiles: Tile[]; // in their order
  speaker: boolean; // Speaker view
  floatMode: boolean; // Floating video
  pure: boolean;
  popW: Window | null; // the video tab
  slot: HTMLElement | null; // the room's place for the call
  noCams: boolean; // nobody's camera is on
}
/** Puts them there; how many are in the column's grid now. */
export function placeTiles(snap: Snapshot, h: Homes, grid: HTMLElement): number {
  const staged = h.pure || !!h.popW || !!h.slot,
    spk = h.speaker && h.tiles.length > 0 && !staged;
  if (!(spk && h.floatMode)) dropBox(SPK);
  let stg: HTMLElement | null = null; // (the stage they are on, where they are on one)
  if (staged) {
    stg = (h.popW ? V.popStage : null) ?? (h.slot ? ensureSlotStage(h.slot) : ensureStage());
    onStage(stg, snap, h);
  } else {
    for (const t of Object.values(V.callTiles)) unstage(t);
    renderStagePeople(V.stage, snap, false);
  }
  if (V.slotStage && stg !== V.slotStage) renderStagePeople(V.slotStage, snap, false);
  const n = staged ? 0 : spk ? inOneGrid(h, grid) : aPlaceEach(h, grid);
  // Sidebar: each section is its 16:9 picture (you smaller, see the CSS); two across from 4
  if (spk && !h.floatMode) grid.classList.remove('wp-call-grid--scroll');
  else {
    const lay = gridLayout(n);
    grid.style.gridTemplateColumns = lay.cols ? 'repeat(' + lay.cols + ', minmax(0, 1fr))' : '';
    grid.classList.remove('wp-call-grid--speaker');
    grid.classList.toggle('wp-call-grid--scroll', lay.scroll);
  }
  grid.style.gridTemplateRows = '';
  return n;
}
// the stage (this page's, the video tab's, or the room's slot): every camera in it (rects from
// stageRects), you as a corner inset
function onStage(stg: HTMLElement, snap: Snapshot, { tiles, popW, speaker, noCams }: Homes): void {
  for (const t of tiles) {
    dropBox(t.key);
    t.el.classList.toggle('wp-tile--pip', t.pip);
  }
  const vis = tiles.filter(t => t.key !== SELF && !t.pip);
  const rects = stageRects(
    vis.length,
    popW ? popW.innerWidth : stg.clientWidth,
    popW ? popW.innerHeight : stg.clientHeight,
    speaker && vis.length > 1
  );
  let moved = false;
  vis.forEach(function (t, i) {
    homeTile(t, stg); // positioned absolutely: DOM order doesn't matter
    t.el.classList.add('wp-tile--staged');
    if (stagePlace(t, rects[i], popW)) moved = true;
  });
  const self = V.callTiles[SELF];
  if (self) {
    homeTile(self, stg);
    if (!popW) unstage(self);
    else if (stagePlace(self, null, popW)) moved = true;
  }
  const arr = popW && stg.querySelector<HTMLElement>(named('poparrange'));
  if (arr) arr.hidden = !moved;
  renderStagePeople(stg, snap, noCams);
  if (!popW) renderStageNote();
}
/** The next one after tiles[i] that is in `home` already: what keeps the order without moving those in place. */
const nextIn = (home: HTMLElement, tiles: Tile[], i: number): HTMLElement | null =>
  tiles.slice(i + 1).find(t => t.el.parentNode === home)?.el ?? null;
// homes: Speaker view = one grid (the column, or one window when Floating)
function inOneGrid({ tiles, floatMode }: Homes, grid: HTMLElement): number {
  const sb = floatMode ? speakerBox() : null,
    home = sb ? sb.inner : grid;
  tiles.forEach(function (t, i) {
    dropBox(t.key);
    t.el.classList.toggle('wp-tile--pip', t.pip);
    homeTile(t, home, nextIn(home, tiles, i));
  });
  const n = tiles.filter(t => !t.pip).length;
  home.style.gridTemplateColumns = 'repeat(' + speakerCols(n) + ', minmax(0, 1fr))';
  home.classList.add('wp-call-grid--speaker');
  if (sb?.fresh) {
    sb.fresh = false;
    sb.place();
  }
  return floatMode ? 0 : n; // (0: nothing in the column)
}
// Everyone = a window each (Floating) or a section each in the column (Sidebar)
function aPlaceEach({ tiles, floatMode }: Homes, grid: HTMLElement): number {
  tiles.forEach(function (t, i) {
    if (floatMode) {
      const bx = tileBox(t, i);
      bx.el.classList.toggle('wp-box--hidden', t.pip);
      // the stage or the column set this while it was popped out; left on, the tile came back
      // into its window invisible until it was rebuilt (2026-10-10, pop-out across pure call)
      t.el.classList.toggle('wp-tile--pip', t.pip);
      const fresh = t.el.parentNode !== bx.el;
      homeTile(t, bx.el, bx.grip);
      if (fresh && !t.pip) bx.place();
    } else {
      dropBox(t.key);
      t.el.classList.toggle('wp-tile--pip', t.pip);
      homeTile(t, grid, nextIn(grid, tiles, i));
    }
  });
  return floatMode ? 0 : tiles.filter(t => !t.pip).length;
}
