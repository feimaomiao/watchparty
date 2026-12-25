// What the dock shows, kept: dock.ts draws it (drawDock), and what else goes by it reads it here.
import { createStore } from '../ui/store.ts';
import { NOTHING, type DockShown } from './dock-shown.ts';

export const dockStore = createStore<DockShown>(NOTHING);
