/* Watch party overlay: stickers over the movie (drag an emote onto the picture), message pop-ups and the sticker tray.
 * A part of chat-overlay.js (its header says what the overlay is), which loads it beside itself
 * before it starts; they share window.__wpOverlayApp (O, overlay/app.ts). Its modules are in stickers/. */
import type { OverlayStickers } from './overlay/app.ts';
import { addSticker, clearStickers, refreshStickerFaces, removeSticker } from './stickers/board.ts';
import { dropLostDrag } from './stickers/drag.ts';
import { onStickerNo } from './stickers/drop.ts';
import { O } from './stickers/from-overlay.ts';
import { fxPref, placeFx } from './stickers/layer.ts';
import { dropToasts, maybeToast } from './stickers/toasts.ts';
import { placeTray, toggleTray, trayGifs } from './stickers/tray.ts';

const stickers: OverlayStickers = {
  addSticker,
  removeSticker,
  clearStickers,
  onStickerNo,
  refreshStickerFaces,
  placeFx,
  fxPref,
  maybeToast,
  dropToasts,
  toggleTray,
  placeTray,
  trayGifs,
  dropLostDrag
};
Object.assign(O, stickers);
O.ready('stk');
