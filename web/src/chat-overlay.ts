/* Watch Party chat overlay: the chat, the dock, stickers and the call's UI over the party room page
 * (room.js loads it once it has set window.__wpHost). */
import { callButtonView, callRoster, moviePlaying, photoFileName, rosterStep } from './overlay/call.ts';
import { gridLayout, linkNote, rotateCams, speakerCols, tileTrouble } from './overlay/cams.ts';
import { tokenizeEmotes } from './overlay/emotes.ts';
import { emoticonList } from './overlay/emoticons.ts';
import { gifAsk, gifKey, klipyUrl } from './overlay/gifs.ts';
import { overlayView, renderBadge } from './overlay/page/badge.ts';
import { wakeChat } from './overlay/page/chat-box.ts';
import { refreshNowPlaying } from './overlay/page/compose.ts';
import { BASE, O, accessToken, state } from './overlay/page/core.ts';
import { host } from './room/host.ts';
import { dict, own } from './shared/dict.ts';
import { movieVideo } from './shared/movie-video.ts';
import { colorForUser, displayName, validColor } from './shared/person.ts';
import type { OverlayCore, OverlayPure } from './overlay/app.ts';
import { placeDock, renderDockLook, wakeDock } from './overlay/page/dock-hide.ts';
import { buildButton } from './overlay/page/dock.ts';
import {
  appendEmoteRun,
  appendTokens,
  attachedTokens,
  facePic,
  mkEmoteImg,
  mkPic,
  myNames,
  picUrl
} from './overlay/page/draw.ts';
import { loadEmotes } from './overlay/page/emote-map.ts';
import { NO_DRAG, contain, dragBox, floatView, savePos, savedPos, wheelRange } from './overlay/page/float.ts';
import {
  SEARCH_DEBOUNCE_MS,
  allGrid,
  debounced,
  filterAll,
  gifSets,
  mkEmoteHead,
  pickedName
} from './overlay/page/grids.ts';
import { applyLayout, oncePerFrame } from './overlay/page/layout.ts';
import { addSystemLine, clearDivider, clearNewbar } from './overlay/page/lines.ts';
import { notice, noticeBox, setIcon } from './overlay/page/notices.ts';
import { buildPanel } from './overlay/page/panel.ts';
import { loadParts, ready } from './overlay/page/parts.ts';
import {
  applyChatAlpha,
  camPicks,
  camTurn,
  chatVisible,
  currentLayout,
  layoutPrefs,
  prefGet,
  prefSet,
  setCamPick,
  setCamTurn
} from './overlay/page/prefs.ts';
import { loadRecent, noteRecent, plainEmote } from './overlay/page/recent.ts';
import { addMessage, gifGone } from './overlay/page/rows.ts';
import { openSettings, renderSettings } from './overlay/page/settings.ts';
import { connect } from './overlay/page/socket.ts';
import { watchErrors } from './overlay/page/telemetry.ts';
import { FLOAT_MARGIN, floatFrac, floatPlace, floatWidth } from './overlay/places.ts';
import { flyBox, stageRects } from './overlay/stage.ts';
import {
  STICKER_BASE,
  STICKER_BUDGET,
  STICKER_S_STEP,
  contentRect,
  snapScale,
  stickerBox,
  stickerCost,
  stickerFrac,
  toastDurationMs,
  toastShouldShow
} from './overlay/stickers.ts';
import { mentionsMe } from './overlay/words.ts';

const POLL_MS = 4000;

window.__wpBase = BASE; // call.js loads the voice-isolation worklet/wasm from here
window.__wpNotice = { show: notice };

// Debug/test hook: lets the render harnesses drive the panel without a server or a
// WebSocket.
Object.assign((window.__WATCHPARTY_TEST__ ??= {}), {
  appendEmoteRun,
  addMessage,
  checkTiles: () => O.checkTiles(),
  addSystemLine: (text: string) => addSystemLine(state.panel, text),
  state,
  setPureCall: (on: boolean) => O.setPureCall(on)
});
window.__wpOverlay = {
  view: overlayView,
  chat: () => O.toggle(),
  call: cam => O.joinCall(!!cam), // (in the click: the mic prompt)
  stickers: () => O.toggleTray(true)
};

// ---- main poll loop ----
function tick(): void {
  state.user = host().user() || null; // (another account can sign in, when this one's sign-in ends)
  O.callBridge(); // subscribes the call UI once call.js has loaded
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

// what the parts use of the core: the page's
const core: OverlayCore = {
  accessToken,
  addSystemLine,
  allGrid,
  appendTokens,
  applyChatAlpha,
  applyLayout,
  attachedTokens,
  camPicks,
  camTurn,
  chatVisible,
  clearDivider,
  clearNewbar,
  contain,
  currentLayout,
  debounced,
  dragBox,
  facePic,
  filterAll,
  FLOAT_MARGIN,
  floatView,
  gifGone,
  gifSets,
  host,
  layoutPrefs,
  mkEmoteHead,
  mkEmoteImg,
  mkPic,
  myNames,
  NO_DRAG,
  noteRecent,
  notice,
  openSettings,
  pickedName,
  picUrl,
  placeDock,
  plainEmote,
  prefGet,
  prefSet,
  ready,
  renderBadge,
  renderDockLook,
  renderSettings,
  savedPos,
  savePos,
  SEARCH_DEBOUNCE_MS,
  setCamPick,
  setCamTurn,
  setIcon,
  state,
  wakeChat,
  wakeDock,
  wheelRange
};
// ...and what is pure, for those still in JavaScript
const pure: OverlayPure = {
  callButtonView,
  callRoster,
  colorForUser,
  contentRect,
  dict,
  displayName,
  emoticonList,
  floatFrac,
  floatPlace,
  floatWidth,
  flyBox,
  gifAsk,
  gifKey,
  gridLayout,
  klipyUrl,
  linkNote,
  mentionsMe,
  moviePlaying,
  movieVideo,
  own,
  photoFileName,
  rosterStep,
  rotateCams,
  snapScale,
  speakerCols,
  stageRects,
  STICKER_BASE,
  STICKER_BUDGET,
  STICKER_S_STEP,
  stickerBox,
  stickerCost,
  stickerFrac,
  tileTrouble,
  toastDurationMs,
  toastShouldShow,
  tokenizeEmotes,
  validColor
};
window.__wpOverlayApp = Object.assign(O, core, pure);

let started = false;
function start(): void {
  if (started) return;
  started = true;
  watchErrors();
  loadParts(startRest);
}
function startRest(): void {
  state.recentEmotes = loadRecent();
  noticeBox(); // mounted (and so a live region) before the first notice, which a reader then announces
  loadCall();
  window.addEventListener('wp-call-ready', () => O.callBridge());
  loadEmotes();
  setInterval(tick, POLL_MS);
  setInterval(() => O.checkTiles(), POLL_MS);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) tick();
  }); // back in front: check now
  // Everything floating keeps its corner through window resizes and fullscreen (which resizes
  // too): a changed view re-places it all.
  const onView = function (): void {
    state.viewSig = null;
    applyLayout();
    O.reportDisplaySize();
    O.placeFx();
    O.placeTray();
  };
  const onResize = oncePerFrame(onView);
  window.addEventListener('resize', onResize);
  document.addEventListener('fullscreenchange', onResize);
  // Placed by its size, so again once it has its styles: without them the dock is as wide as the window,
  // and it stayed at the left edge, over the room's words, until a resize (2026-12-19).
  ensureStyles(onView);
  window.addEventListener('wp-callslot', () => O.relayout()); // the room's place for the call came or went
  window.addEventListener('wp-theme', () => O.popTheme()); // the room's colors changed: the video tab's too
  window.addEventListener('wp-infoview', function () {
    renderDockLook();
    O.placeFx();
  }); // its info view came or went
  state.groupId = host().group(); // the page's one room, for its life
  buildPanel();
  buildButton();
  tick();
  connect();
}
window.addEventListener('DOMContentLoaded', start);
if (document.readyState !== 'loading') start();
