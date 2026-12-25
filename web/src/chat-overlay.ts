/* Watch Party chat overlay: the chat, the dock, stickers and the call's UI over the party room page
 * (room.js loads it once it has set window.__wpHost).
 *
 * One script: the chat and the dock (overlay/), the call as it is seen (callview/; the call itself is call.js), stickers
 * (stickers/), the emote picker (picker/) and its GIF search (gif-search/). Their modules import one another, in one
 * direction (test_web_lint.py); what one asks of those that stand on it goes through overlay/page/asks.ts. A module does
 * nothing as it loads but make what is its own. The rest is called from here, in the order it is written in. */
import { checkTiles } from './callview/watchdog.ts';
import { callBridge } from './callview/bridge.ts';
import { reportDisplaySize } from './callview/display-size.ts';
import { joinCall } from './callview/join.ts';
import { setPureCall } from './callview/pure-call.ts';
import { relayout } from './callview/render.ts';
import { hearShots } from './callview/shots-view.tsx';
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
  state.user = host().user() || null; // (another account can sign in, when this one's sign-in ends)
  callBridge(); // subscribes the call UI once call.js has loaded
  refreshNowPlaying();
}

// onload: the styles are in (a browser's first visit: well after the dock is up)
function ensureStyles(onload: () => void): void {
  if (document.querySelector('link[data-wp-style]')) return;
  const l = document.createElement('link');
  l.addEventListener('load', onload);
  l.rel = 'stylesheet';
  l.setAttribute('data-wp-style', '1');
  l.href = BASE + '/chat-overlay.css';
  // (before the React views' own, which has to be the last: room.html)
  const views = document.querySelector('link[href$="/ui-base.css"]');
  if (views) views.before(l);
  else (document.head || document.documentElement).appendChild(l);
}

// Voice/video call: loaded with the chat, inert until someone clicks Join — see call.js.
function loadCall(): void {
  const s = document.createElement('script');
  s.src = BASE + '/call.js';
  document.head.appendChild(s);
}

// Everything floating keeps its corner through window resizes and fullscreen (which resizes
// too): a changed view re-places it all.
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
  }); // back in front: check now
  const onResize = oncePerFrame(onView);
  window.addEventListener('resize', onResize);
  document.addEventListener('fullscreenchange', onResize);
  // Placed by its size, so again once it has its styles: without them the dock is as wide as the window,
  // and it stayed at the left edge, over the room's words, until a resize (2026-12-19).
  ensureStyles(onView);
  window.addEventListener('wp-callslot', relayout); // the room's place for the call came or went
  window.addEventListener('wp-theme', popTheme); // the room's colors changed: the video tab's too
  window.addEventListener('wp-infoview', function () {
    renderDockLook();
    placeFx();
  }); // its info view came or went
  state.groupId = host().group(); // the page's one room, for its life
  buildPanel();
  buildDock();
  tick();
  connect();
}

// 1. what the other scripts of the page have of it, from the moment it is loaded
window.__wpBase = BASE; // call.js loads the voice-isolation worklet/wasm from here
window.__wpNotice = { show: notice };
mountNotices();
// (the room's page has buttons for these: before the dock is there they do nothing)
window.__wpOverlay = {
  view: overlayView,
  chat: () => void (state.dock && toggle()),
  call: cam => (state.dock ? joinCall(!!cam) : Promise.resolve(false)), // (in the click: the mic prompt)
  stickers: () => void (state.dock && toggleTray(true))
};
// for the tests: nothing of ours reads it. (notices.ts writes down in it what popped up)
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

// 2. who does what is asked for from below, and draws what comes only now and then
setDoers({ relayout, redrawNames: redrawEmotes });
hearShots();
hearToasts();
window.addEventListener('pagehide', closePop);

// 3. the page starts: the panel, the dock, the call's script, the socket
window.addEventListener('DOMContentLoaded', start);
if (document.readyState !== 'loading') start();
