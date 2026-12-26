import type { Token } from '../overlay/app.ts';
import { createStore } from '../ui/store.ts';

export interface Point {
  x: number;
  y: number;
}
interface Kept {
  fxTimer: number | null;
  stkDrops: number[];
  stkCoolUntil: number;
  stkLastAt: Point | null;
}
export const K: Kept = { fxTimer: null, stkDrops: [], stkCoolUntil: 0, stkLastAt: null };

export interface Toast {
  readonly key: string;
  readonly out: boolean;
  readonly who: string;
  readonly color: string;
  readonly pic: string;
  readonly replyTo: string;
  readonly mention: boolean;
  readonly tokens: Token[];
  readonly names: string[];
}
export const toasts = createStore<{ readonly toasts: readonly Toast[] }>({ toasts: [] });
