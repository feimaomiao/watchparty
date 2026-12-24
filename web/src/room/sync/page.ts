// What every module of room-sync.js takes from the page: R, and the core's own functions, there once room.js is.
import { roomApp } from '../app.ts';

export const R = roomApp();
export const { jf, msg, sNow, send, status } = R;

export function el(id: string): HTMLElement {
  const e = R.$(id);
  if (!e) throw new Error('no #' + id + ' on this page');
  return e;
}
