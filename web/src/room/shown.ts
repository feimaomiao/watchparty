// What the room's views show of the player and the page (bar/ draws it). It is there from the start (page/core.ts), and
// on R: each part says there what it knows, and calls nothing of the views.
import type { MsgAction } from './app.ts';
import { NO_TRACKS, type Tracks } from './bar-view.ts';
import { SUB_STYLE, type Look } from './settings.ts';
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

/** What moves with the film, 4 times a second: only the seek bar and the time may read this. */
export interface Clock {
  readonly pos: number; // s
  readonly duration: number; // s; 0 while it isn't known
  /** The place on the seek bar, in thousandths: it stays where it was while the length isn't known. */
  readonly at: number;
  /** Where a hand has the seek bar, null when it is let go of. */
  readonly held: number | null;
}

export interface Bar {
  /** The room plays, or is about to. */
  readonly going: boolean;
  readonly ends: string;
  readonly next: { readonly on: boolean; readonly title: string };
  /** This browser's party copy downloading now. */
  readonly copy: { readonly text: string; readonly title: string } | null;
  readonly volume: number; // %
  readonly tracks: Tracks;
  /** Seconds the subtitles are shown earlier, for everyone. */
  readonly offset: number;
  /** What the check against the sound says. `chip`: worth a line in the bar; `dot`: only worth pointing at. */
  readonly check: {
    readonly text: string;
    readonly act: 'apply' | 'undo' | null;
    readonly chip: string | null;
    readonly dot: boolean;
  } | null;
  /** How text subtitles look; under a hand, as that has it. */
  readonly look: Look;
  readonly quality: {
    readonly choices: readonly { readonly value: string; readonly text: string }[];
    readonly value: string;
    readonly title: string;
  };
  /** Sound, subtitles and quality is open. */
  readonly open: boolean;
  readonly full: boolean; // screen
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
