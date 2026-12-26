import type { MsgAction } from './app.ts';
import { NO_TRACKS, type Tracks } from './bar-view.ts';
import { SUB_STYLE, type Look } from './settings.ts';
import { createStore, type Store } from '../ui/store.ts';
import type { NextView } from './up-next.ts';

export interface Stage {
  readonly said: { readonly text: string; readonly action: MsgAction | null } | null;
  readonly status: string;
  readonly dropped: string | null;
  readonly skip: string | null;
  readonly next: Omit<NextView, 'auto'> | null;
}

export interface Clock {
  readonly pos: number;
  readonly duration: number;
  readonly at: number;
  readonly held: number | null;
}

export interface Bar {
  readonly going: boolean;
  readonly ends: string;
  readonly next: { readonly on: boolean; readonly title: string };
  readonly copy: { readonly text: string; readonly title: string } | null;
  readonly volume: number;
  readonly tracks: Tracks;
  readonly offset: number;
  readonly check: {
    readonly text: string;
    readonly act: 'apply' | 'undo' | null;
    readonly chip: string | null;
    readonly dot: boolean;
  } | null;
  readonly look: Look;
  readonly quality: {
    readonly choices: readonly { readonly value: string; readonly text: string }[];
    readonly value: string;
    readonly title: string;
  };
  readonly open: boolean;
  readonly full: boolean;
}

export interface Shown {
  readonly stage: Store<Stage>;
  readonly clock: Store<Clock>;
  readonly bar: Store<Bar>;
}
export const createShown = (): Shown => ({
  stage: createStore<Stage>({ said: null, status: '', dropped: null, skip: null, next: null }),
  clock: createStore<Clock>({ pos: 0, duration: 0, at: 0, held: null }),
  bar: createStore<Bar>({
    going: false,
    ends: '',
    next: { on: false, title: 'Next episode' },
    copy: null,
    volume: 60,
    tracks: NO_TRACKS,
    offset: 0,
    check: null,
    look: SUB_STYLE,
    quality: { choices: [], value: '0', title: '' },
    open: false,
    full: false
  })
});

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const all: [string, unknown][] = Object.entries(a);
  return all.length === Object.keys(b).length && all.every(([k, v]) => k in b && same(v, Reflect.get(b, k)));
}
export function say<T extends object>(store: Store<T>, now: Partial<T>): void {
  const was = store.get(),
    change = { ...now };
  let any = false;
  for (const k in change)
    if (same(was[k], change[k])) delete change[k];
    else any = true;
  if (any) store.set(change);
}
