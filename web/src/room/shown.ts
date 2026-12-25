// What the room's views show of the player and the page (room-bar.tsx draws it). room.js makes it and it is on R: each
// part says there what it knows, and calls nothing of the views.
import type { MsgAction } from './app.ts';
import { createStore, type Store } from '../ui/store.ts';
import type { NextView } from './up-next.ts';

/** What lies over the picture. */
export interface Stage {
  readonly said: { readonly text: string; readonly action: MsgAction | null } | null;
  /** The room's status line. */
  readonly status: string;
  /** Who dropped, while the room is held for them. */
  readonly dropped: string | null;
  /** What the skip button passes. */
  readonly skip: string | null;
  readonly next: Omit<NextView, 'auto'> | null;
}

export interface Shown {
  readonly stage: Store<Stage>;
}
export const createShown = (): Shown => ({
  stage: createStore<Stage>({ said: null, status: '', dropped: null, skip: null, next: null })
});

/** The same by what is in it: a value read, or a list or an object of them. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const all: [string, unknown][] = Object.entries(a);
  return all.length === Object.keys(b).length && all.every(([k, v]) => k in b && same(v, Reflect.get(b, k)));
}
/** What of a store changed. The player says all it knows several times a second: what is as it was stays the same object. */
export function say<T extends object>(store: Store<T>, now: Partial<T>): void {
  const was = store.get(),
    change = { ...now };
  let any = false;
  for (const k in change)
    if (same(was[k], change[k])) delete change[k];
    else any = true;
  if (any) store.set(change);
}
