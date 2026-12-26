import { state } from '../overlay/page/core.ts';
import { host } from '../room/host.ts';
import { toggleTray } from '../stickers/tray.tsx';
import { dockStore } from './dock-store.ts';
import { toggleCallMenu } from './dock.ts';

export function openSettings(): void {
  toggleCallMenu(false);
  if (dockStore.get().stickerTrayOpen) toggleTray(false);
  try {
    host().openSettings(state.callSnap?.inCall ? 'call' : 'chat');
  } catch {}
}
