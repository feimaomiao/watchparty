// What every module of overlay-call.js takes from the page: O (overlay/app.ts), and what never changes on it.
import { overlayApp } from '../overlay/app.ts';

export const O = overlayApp();
export const { FLOAT_MARGIN, NO_DRAG, state } = O;
