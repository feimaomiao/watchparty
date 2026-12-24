// What every module of room-player.js takes from room.js through the page: R, and the core's own functions.
import { roomApp } from '../app.ts';

export const R = roomApp();
export const { BASE, abs, authHeader, deviceId, jf, loadScriptOnce, msg, playerFailed, pref, send, setPref, withKey } =
  R;
