// Light or dark: this viewer's, in this browser only (wp_mode; none: dark). room.html's first script shows it.
import type { Host } from '../room/host.ts';
import { createStore, type Readable } from '../ui/store.ts';

export const MODES = [
  ['dark', 'Dark'],
  ['light', 'Light'],
  ['auto', 'Match my device']
] as const;
export type ModeName = (typeof MODES)[number][0];
export interface ModePick {
  readonly store: Readable<{ readonly mode: ModeName }>;
  readonly pick: (mode: ModeName) => void;
  /** Looks again: another tab may have picked. */
  readonly read: () => void;
}
export function createMode({ pref, setPref }: Pick<Host, 'pref' | 'setPref'>, said: () => void): ModePick {
  const kept = () => {
    const mode = pref('wp_mode', 'dark');
    return MODES.find(([m]) => m === mode)?.[0] ?? 'dark';
  };
  const store = createStore({ mode: kept() });
  return {
    store,
    pick(mode) {
      setPref('wp_mode', mode === 'dark' ? null : mode);
      said();
      store.set({ mode });
    },
    read: () => store.set({ mode: kept() })
  };
}
