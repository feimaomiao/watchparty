// ---- camera watchdog: a tile that should be showing a live picture, but isn't ----
// Every POLL_MS in a call: each remote tile with a live camera is checked on screen (attached,
// visible, inside the window, playing, frames advancing). Two bad checks in a row heal it
// (re-render, re-place its window, re-attach the stream) and report what was wrong, so the
// cause shows up in telemetry instead of as "toggle your camera".
import type { PeerView } from '../call/view.ts';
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

export function checkTiles(): void {
  // fresh: the cached snapshot only refreshes on an emit, and inbound stats (inTier) don't emit
  const snap = (state.callSnap && window.__wpCall?.snapshot?.()) ?? state.callSnap;
  // the video tab closed without a pagehide: the tiles come home
  const hadPop = !!V.pop,
    popW = popWin();
  if (hadPop && !popW) relayout();
  // the pictures are in the video tab while it's open: judged while THAT is in sight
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
    if (!isLive(pr) || !t) continue; // (no tile: outside this viewer's rotation, by choice)
    if (t.pip) continue;
    // in the sidebar a tile with no box on screen is tucked away on purpose (column closed);
    // a floating window is never hidden except for picture-in-picture
    if (!floatMode && !(t.el.isConnected && t.el.getClientRects().length)) continue;
    seen.add(id);
    const prev = V.tileBad[id] ?? { frames: null, n: 0 },
      flags = troubleOf(t, pr, prev.frames),
      now = judged(prev, t.frames, flags);
    V.tileBad[id] = now.look;
    if (now.heal) {
      heal.push(id);
      reportTileHeal(id, flags, nowMs);
    }
    if (!t.rvfc) armFrames(t); // it counted a frame since the last check: next one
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
// pure call and no video tab: every camera shown belongs on the stage. 2026-12-10, after a closed
// video tab, they were at the side instead (never reproduced): say where one is, and lay out again.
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
function troubleOf(t: Tile, pr: PeerView, lastFrames: number | null): string[] {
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
// The browser's own picture-in-picture element is the truth; t.pip only mirrors it from the
// enter/leave events. A missed leave left t.pip stuck true: the tile's window stayed hidden
// and never re-homed while its "size" read as full screen (top tier still sent) — "no cameras
// on screen" with healthy stats until the other person toggled their camera (2026-10-05 22:25,
// right after a pop-out). Returns the keys that were wrong.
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
