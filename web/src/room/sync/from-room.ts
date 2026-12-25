// What every module of room-sync.js takes from room.js through the page: R, and the core's own functions.
import { roomApp } from '../app.ts';

export const R = roomApp();
export const { jf, msg, playerBack, sNow, send, status } = R;
