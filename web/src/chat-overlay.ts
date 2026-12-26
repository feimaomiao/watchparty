import { checkTiles } from './callview/watchdog.ts';
import { callBridge } from './callview/bridge.ts';
import { reportDisplaySize } from './callview/display-size.ts';
import { joinCall } from './callview/join.ts';
import { setPureCall } from './callview/pure-call.ts';
import { relayout } from './callview/render.ts';
import { mountShotsOnFirstShot } from './callview/shots-view.tsx';
import { V } from './callview/state.ts';
import { closePop, popTheme } from './callview/video-tab.ts';
import { setDoers } from './overlay/page/asks.ts';
import { overlayView } from './overlay/page/badge.ts';
import { refreshNowPlaying } from './overlay/page/compose.ts';
import { BASE, state } from './overlay/page/core.ts';
import { renderDockLook } from './overlay/page/dock-hide.ts';
import { buildDock } from './overlay/page/dock.ts';
import { loadEmotes } from './overlay/page/emote-map.ts';
import { wheelRange } from './overlay/page/float.ts';
import { applyLayout, oncePerFrame } from './overlay/page/layout.ts';
import { say } from './overlay/page/lines.ts';
import { mountNotices } from './overlay/page/notice-list.tsx';
import { notice } from './overlay/page/notices.ts';
import { buildPanel } from './overlay/page/panel.tsx';
import { loadRecent } from './overlay/page/recent.ts';
import { addMessage, redrawEmotes } from './overlay/page/rows.ts';
import { connect } from './overlay/page/socket.ts';
import { watchErrors } from './overlay/page/telemetry.ts';
import { toggle } from './overlay/page/toggle.ts';
import { host } from './room/host.ts';
import { movieVideo } from './shared/movie-video.ts';
import { addSticker } from './stickers/board.ts';
import { placeFx } from './stickers/layer.ts';
import { hearToasts } from './stickers/toasts-view.tsx';
import { placeTray, toggleTray } from './stickers/tray.tsx';

const POLL_MS = 4000;

function tick(): void {
  state.user = host().user() || null;
  callBridge();
  refreshNowPlaying();
}

function addUnderViewsSheet(sheet: HTMLLinkElement): void {
  const views = document.querySelector('link[href$="/ui-base.css"]');
  if (views) views.before(sheet);
  else (document.head || document.documentElement).appendChild(sheet);
}

function ensureStyles(onload: () => void): void {
  if (document.querySelector('link[data-wp-style]')) return;
  const l = document.createElement('link');
  l.addEventListener('load', onload);
  l.rel = 'stylesheet';
  l.setAttribute('data-wp-style', '1');
  l.href = BASE + '/chat-overlay.css';
  addUnderViewsSheet(l);
}

function loadCall(): void {
  const s = document.createElement('script');
  s.src = BASE + '/call.js';
  document.head.appendChild(s);
}

function onView(): void {
  state.viewSig = null;
  applyLayout();
  reportDisplaySize();
  placeFx();
  placeTray();
}

let started = false;
function start(): void {
  if (started) return;
  started = true;
  watchErrors();
  state.recentEmotes = loadRecent();
  loadCall();
  window.addEventListener('wp-call-ready', () => callBridge());
  loadEmotes();
  setInterval(tick, POLL_MS);
  setInterval(checkTiles, POLL_MS);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) tick();
  });
  const onResize = oncePerFrame(onView);
  window.addEventListener('resize', onResize);
  document.addEventListener('fullscreenchange', onResize);
  ensureStyles(onView);
  window.addEventListener('wp-callslot', relayout);
  window.addEventListener('wp-theme', popTheme);
  window.addEventListener('wp-infoview', function () {
    renderDockLook();
    placeFx();
  });
  buildPanel();
  buildDock();
  tick();
  connect();
}

window.__wpBase = BASE;
window.__wpNotice = { show: notice };
mountNotices();
window.__wpOverlay = {
  view: overlayView,
  chat: () => void (state.dock && toggle()),
  call: cam => (state.dock ? joinCall(!!cam) : Promise.resolve(false)),
  stickers: () => void (state.dock && toggleTray(true))
};
const forTests = {
  state,
  call: V,
  addMessage,
  addSystemLine: say,
  addSticker,
  checkTiles,
  setPureCall,
  toggleTray,
  wheelRange,
  movieVideo
};
export type ChatForTests = typeof forTests;
Object.assign((window.__WATCHPARTY_TEST__ ??= {}), forTests);

setDoers({ relayout, redrawNames: redrawEmotes });
mountShotsOnFirstShot();
hearToasts();
window.addEventListener('pagehide', closePop);

window.addEventListener('DOMContentLoaded', start);
if (document.readyState !== 'loading') start();
