// The cards of the photos that were just taken: the last three, each for a while.
import { draw } from '../ui/draw.ts';
import { createStore } from '../ui/store.ts';

export interface Shot {
  readonly key: number;
  readonly url: string;
  readonly text: string;
  readonly size: string;
}
const SHOWN = 3,
  FOR_MS = 8000;

export const shotsStore = createStore<{ shots: readonly Shot[] }>({ shots: [] });
let made = 0;

export function dropShot(key: number): void {
  draw(shotsStore, { shots: shotsStore.get().shots.filter(s => s.key !== key) });
}
export function addShot(url: string, text: string, size: string): void {
  const shot = { key: ++made, url, text, size };
  draw(shotsStore, { shots: [...shotsStore.get().shots, shot].slice(-SHOWN) });
  setTimeout(() => dropShot(shot.key), FOR_MS);
}
