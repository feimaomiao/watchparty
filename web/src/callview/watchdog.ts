import type { PeerView, Snapshot } from '../call/view.ts';
import { tileTrouble } from '../overlay/cams.ts';
import { relayout } from '../overlay/page/asks.ts';
import { state } from '../overlay/page/core.ts';
import { currentLayout, layoutPrefs } from '../overlay/page/prefs.ts';
import { dict } from '../shared/dict.ts';
import { boxOf } from './boxes.ts';
import { reattach } from './page.ts';
import { renderStageNote } from './stage.ts';
import { V } from './state.ts';
import { armFrames } from './tiles.ts';
import { SELF } from './types.ts';
import type { Tile } from './types.ts';
import { popWin } from './video-tab.ts';
import { isLive, judged, sayAgain, videoArriving } from './watch.ts';
import type { FrameCount, TileTrouble } from '../overlay/app.ts';

const freshSnapshot = (): Snapshot | null => (state.callSnap && window.__wpCall?.snapshot?.()) ?? state.callSnap;

export function checkTiles(): void {
  const snap = freshSnapshot();
  const hadPop = !!V.pop,
    popW = popWin();
  if (hadPop && !popW) relayout();
  if (!snap?.inCall || (popW ? popW.document : document).hidden) {
    V.tileBad = dict();
    return;
  }
  const stale = syncPip();
  if (stale.length) {
    for (const k of stale) reportTileHeal(k, ['pip-stale'], Date.now());
    relayout();
  }
  const lay = currentLayout(),
    nowMs = Date.now(),
    floatMode = lay.videoMode === 'float' || lay.pure || !!popW;
  renderStageNote();
  if (lay.pure && !popW) checkStage(nowMs);
  const heal: string[] = [],
    seen = new Set<string>();
  for (const [id, pr] of Object.entries(snap.peers)) {
    if (!pr.remoteCam && videoArriving(pr)) reportTileHeal(id, ['roster-cam'], nowMs);
    const t = V.callTiles[id];
    if (!isLive(pr) || !t) continue;
    if (t.pip) continue;
    if (!floatMode && !(t.el.isConnected && t.el.getClientRects().length)) continue;
    seen.add(id);
    const prev = V.tileBad[id] ?? { frames: 'uncounted', n: 0 },
      flags = troubleOf(t, pr, prev.frames),
      now = judged(prev, t.frames, flags);
    V.tileBad[id] = now.look;
    if (now.heal) {
      heal.push(id);
      reportTileHeal(id, flags, nowMs);
    }
    if (!t.rvfc) armFrames(t);
  }
  for (const k of Object.keys(V.tileBad)) if (!seen.has(k)) delete V.tileBad[k];
  if (!heal.length) return;
  relayout();
  for (const id of heal) {
    const t = V.callTiles[id];
    if (!t) continue;
    boxOf(id)?.place();
    reattach(t.video);
    armFrames(t);
  }
}
function checkStage(nowMs: number): void {
  for (const t of Object.values(V.callTiles)) {
    if (t.key === SELF || t.pip) continue;
    const p = t.el.parentElement;
    if (p && p === V.stage) continue;
    reportTileHeal(t.key, ['off-stage:' + (!p ? 'none' : p.getAttribute('data-wp') || p.className || '?')], nowMs);
    relayout();
    break;
  }
}
function troubleOf(t: Tile, pr: PeerView, lastFrames: FrameCount): TileTrouble[] {
  const { width, height, left, top, right, bottom } = t.el.getBoundingClientRect(),
    win = t.el.ownerDocument.defaultView ?? window;
  return tileTrouble({
    connected: t.el.isConnected,
    hidden: !!boxOf(t.key)?.el.classList.contains('wp-box--hidden') || !t.el.getClientRects().length,
    w: width,
    h: height,
    left,
    top,
    right,
    bottom,
    vw: win.innerWidth,
    vh: win.innerHeight,
    srcOk: t.video.srcObject === pr.stream,
    paused: t.video.paused,
    frames: t.frames,
    lastFrames
  });
}
// A leavepictureinpicture event can be missed, so document.pictureInPictureElement is the truth.
export function syncPip(): string[] {
  const real = document.pictureInPictureElement ?? null,
    fixed: string[] = [];
  for (const [k, t] of Object.entries(V.callTiles)) {
    const is = !!real && t.video === real;
    if (t.pip !== is) {
      t.pip = is;
      fixed.push(k);
    }
  }
  return fixed;
}
export function reportTileHeal(id: string, flags: string[], nowMs: number): void {
  const why = flags.join(','),
    key = id + ':' + why;
  if (!sayAgain(V.tileHealAt[key], nowMs)) return;
  V.tileHealAt[key] = nowMs;
  const vis = document.fullscreenElement ? ' fs=' + document.fullscreenElement.tagName.toLowerCase() : '';
  window.__wpCall?.reportEvent?.({
    ev: 'tile-heal',
    detail: why + vis + ' view=' + layoutPrefs().view + '/' + currentLayout().videoMode
  });
}
