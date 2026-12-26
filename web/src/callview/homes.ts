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
  tiles: Tile[];
  speaker: boolean;
  floatMode: boolean;
  pure: boolean;
  popW: Window | null;
  slot: HTMLElement | null;
  noCams: boolean;
}
export function placeTiles(snap: Snapshot, h: Homes, grid: HTMLElement): number {
  const staged = h.pure || !!h.popW || !!h.slot,
    spk = h.speaker && h.tiles.length > 0 && !staged;
  if (!(spk && h.floatMode)) dropBox(SPK);
  for (const t of h.tiles) t.el.classList.toggle('wp-tile--pip', t.pip);
  let stg: HTMLElement | null = null;
  if (staged) {
    stg = (h.popW ? V.popStage : null) ?? (h.slot ? ensureSlotStage(h.slot) : ensureStage());
    onStage(stg, snap, h);
  } else {
    for (const t of Object.values(V.callTiles)) unstage(t);
    renderStagePeople(V.stage, snap, false);
  }
  if (V.slotStage && stg !== V.slotStage) renderStagePeople(V.slotStage, snap, false);
  const n = staged ? 0 : spk ? inOneGrid(h, grid) : aPlaceEach(h, grid);
  if (spk && !h.floatMode) grid.classList.remove('wp-call-grid--scroll');
  else {
    const lay = gridLayout(n);
    grid.style.gridTemplateColumns = lay.cols ? 'repeat(' + lay.cols + ', minmax(0, 1fr))' : '';
    grid.classList.remove('wp-call-grid--speaker');
    grid.classList.toggle('wp-call-grid--scroll', lay.scroll);
  }
  return n;
}
function onStage(stg: HTMLElement, snap: Snapshot, { tiles, popW, speaker, noCams }: Homes): void {
  for (const t of tiles) dropBox(t.key);
  const vis = tiles.filter(t => t.key !== SELF && !t.pip);
  const rects = stageRects(
    vis.length,
    popW ? popW.innerWidth : stg.clientWidth,
    popW ? popW.innerHeight : stg.clientHeight,
    speaker && vis.length > 1
  );
  let moved = false;
  vis.forEach(function (t, i) {
    homeTile(t, stg);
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
const nextIn = (home: HTMLElement, tiles: Tile[], i: number): HTMLElement | null =>
  tiles.slice(i + 1).find(t => t.el.parentNode === home)?.el ?? null;
function inOneGrid({ tiles, floatMode }: Homes, grid: HTMLElement): number {
  const sb = floatMode ? speakerBox() : null,
    home = sb ? sb.inner : grid;
  tiles.forEach(function (t, i) {
    dropBox(t.key);
    homeTile(t, home, nextIn(home, tiles, i));
  });
  const n = tiles.filter(t => !t.pip).length;
  home.style.gridTemplateColumns = 'repeat(' + speakerCols(n) + ', minmax(0, 1fr))';
  home.classList.add('wp-call-grid--speaker');
  if (sb?.fresh) {
    sb.fresh = false;
    sb.place();
  }
  return floatMode ? 0 : n;
}
function aPlaceEach({ tiles, floatMode }: Homes, grid: HTMLElement): number {
  tiles.forEach(function (t, i) {
    if (floatMode) {
      const bx = tileBox(t, i);
      bx.el.classList.toggle('wp-box--hidden', t.pip);
      const fresh = t.el.parentNode !== bx.el;
      homeTile(t, bx.el, bx.grip);
      if (fresh && !t.pip) bx.place();
    } else {
      dropBox(t.key);
      homeTile(t, grid, nextIn(grid, tiles, i));
    }
  });
  return floatMode ? 0 : tiles.filter(t => !t.pip).length;
}
