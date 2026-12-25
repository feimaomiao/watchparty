/* Watch party overlay: the call's UI: the camera column, the stage, the video windows and tiles, the dock's call
 * controls, photos, devices, the camera watchdog and the bridge to call.js (the call itself).
 * A part of chat-overlay.js (its header says what the overlay is), which loads it beside itself
 * before it starts; they share window.__wpOverlayApp (O, overlay/app.ts).
 *
 * The modules are in callview/. render.ts draws a snapshot of the call, from the modules around it; a module those
 * stand on asks for that through O (O.relayout). Pure: words.ts, chips.ts, flight.ts, spots.ts, watch.ts. */
import type { CallFrame } from './call/app.ts';
import type { OverlayCall } from './overlay/app.ts';
import { callBridge, toCall } from './callview/bridge.ts';
import { chatButtonClick, toggle } from './callview/chat.ts';
import { chatButton, renderDock, toggleCallMenu } from './callview/dock.ts';
import { O } from './callview/from-overlay.ts';
import { joinCall } from './callview/join.ts';
import { mountDock, mountSettings } from './callview/mount.tsx';
import { callReattach } from './callview/page.ts';
import { setPureCall } from './callview/pure-call.ts';
import { relayout } from './callview/render.ts';
import { renderSettings } from './callview/settings-draw.ts';
import { ensureCamCol, ensureStage, placeStage, slotEl } from './callview/stage.ts';
import { reportDisplaySize } from './callview/tiles.ts';
import { closePop, popTheme } from './callview/video-tab.ts';
import { checkTiles } from './callview/watchdog.ts';

window.addEventListener('pagehide', closePop);

const call: OverlayCall = {
  callBridge,
  toCall,
  joinCall,
  setPureCall,
  toggle,
  chatButtonClick,
  relayout,
  callReattach,
  checkTiles,
  ensureCamCol,
  ensureStage,
  placeStage,
  slotEl,
  popTheme,
  reportDisplaySize,
  mountDock,
  chatButton,
  renderDock,
  toggleCallMenu,
  mountSettings,
  renderSettings
};
// What only a chat-overlay.js from before the TypeScript one reads here: the frames it hands to toCall. A browser may
// still have one of those when this file is new; it goes at the deploy after the one that brings theirs.
const frames: Record<Exclude<CallFrame['type'], 'joined'>, 1> = {
  'call-state': 1,
  'call-ok': 1,
  'call-error': 1,
  rtc: 1,
  'call-photo-req': 1,
  'call-photo-part': 1,
  'call-photo-end': 1,
  'call-photo-no': 1
};
Object.assign(O, call, { CALL_FRAMES: frames });
O.ready('call');
