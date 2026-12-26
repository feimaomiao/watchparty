import { createStore } from '../ui/store.ts';
import { NOTHING, type DockShown } from './dock-shown.ts';

export const dockStore = createStore<DockShown>(NOTHING);
