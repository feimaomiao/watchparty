import { state } from '../overlay/page/core.ts';
import { host } from '../room/host.ts';
import { toggleTray } from '../stickers/tray.tsx';
import { dockStore } from './dock-store.ts';
import { toggleCallMenu } from './dock.ts';

/** The dock's button: the sheet, at the call's part in a call (its people, its quality), else at the chat's. */
export function openSettings(): void {
  toggleCallMenu(false);
  if (dockStore.get().tray) toggleTray(false);
  try {
    host().openSettings(state.callSnap?.inCall ? 'call' : 'chat');
  } catch {}
}
