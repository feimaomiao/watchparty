// What every module of overlay-stickers.js takes from the page: O (overlay/app.ts), and what never changes on it.
import { overlayApp } from '../overlay/app.ts';

export const O = overlayApp();
export const { state } = O;
