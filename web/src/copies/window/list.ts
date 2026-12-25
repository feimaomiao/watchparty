// The window of the copies here: open or not, what it lists, and what its buttons do. While it is open it follows the
// copies' engine, which changes its own objects in place and says that it did.
import { createStore, keepRows, type Readable } from '../../ui/store.ts';
import { valuesOf } from '../../shared/dict.ts';
import type { CopiesApp } from '../app.ts';
import { copyRows, rollRows, totalText, type RollRow, type Row } from './rows.ts';

const CONFIRM_MS = 4000, // a season or a series goes at a second click within this
  LOOK_MS = 5000; // how long a watched copy still has goes by with nothing said

export interface CopiesShown {
  readonly open: boolean;
  readonly note: string; // what the engine says of the last download
  /** The copies folder wants its access given again. */
  readonly locked: boolean;
  /** Why there are none; '' when there are. */
  readonly none: string;
  readonly rows: readonly Row[];
  readonly total: string;
  readonly rolls: readonly RollRow[];
  /** The group whose Delete was clicked once. */
  readonly sure: string | null;
}

export interface CopiesList {
  readonly store: Readable<CopiesShown>;
  readonly open: () => void;
  readonly close: () => void;
  readonly remove: (id: string) => void;
  readonly removeRoll: (id: string) => void;
  readonly mark: (id: string, watched: boolean) => void;
  /** Asks to be told again, then deletes them. */
  readonly removeGroup: (key: string, ids: readonly string[], seriesId: string | null) => void;
  readonly allowFolder: () => void;
}

export function createList(LC: CopiesApp): CopiesList {
  const { st } = LC;
  const store = createStore<CopiesShown>({
    open: false,
    note: '',
    locked: false,
    none: '',
    rows: [],
    total: '',
    rolls: [],
    sure: null
  });
  let stop: (() => void) | null = null, // following the engine
    unsure: number | undefined;

  function whyNone(): string {
    if (!st.idx) return st.idxErr ? "Can't read the copies: " + LC.explain({ code: st.idxErr }) : 'Loading…';
    return LC.streamOnly()
      ? 'None.'
      : "None yet. What the room's list holds downloads by itself; Download now (Settings, Shows) starts the next one at once.";
  }
  function look(): void {
    const at = Date.now(),
      was = store.get(),
      copies = valuesOf(st.idx?.copies),
      rolls = valuesOf(st.idx?.rolls);
    const rows = copyRows(copies, {
      at: at,
      downloading: st.job?.itemId ?? null,
      onScreen: id => LC.onScreen(id, at),
      episodeMs: LC.cleanOn() ? LC.GRACE_MS : 0,
      movieMs: LC.movieMs()
    });
    store.set({
      note: st.note,
      locked: st.idxErr === 'permission',
      none: copies.length ? '' : whyNone(),
      rows: keepRows(was.rows, rows),
      total: copies.length ? totalText(copies.length, rolls, LC.usedBytes(), LC.budget()) : '',
      rolls: keepRows(was.rolls, rollRows(rolls))
    });
  }
  const ask = (key: string | null) => {
    clearTimeout(unsure);
    store.set({ sure: key });
    if (key !== null) unsure = setTimeout(() => ask(null), CONFIRM_MS);
  };

  return {
    store: store,
    open() {
      if (!st.idx && st.idxErr !== 'unsupported') void LC.loadIndex(false);
      if (stop) return;
      const off = LC.onChange(look),
        again = setInterval(look, LOOK_MS);
      stop = () => {
        off();
        clearInterval(again);
      };
      look();
      store.set({ open: true });
    },
    close() {
      stop?.();
      stop = null;
      ask(null);
      store.set({ open: false });
    },
    remove: id => void LC.remove(id),
    removeRoll: id => void LC.removeRoll(id).then(LC.emit, LC.emit),
    mark: LC.markWatched,
    removeGroup(key, ids, seriesId) {
      if (store.get().sure !== key) return ask(key);
      ask(null);
      void LC.removeMany([...ids], seriesId);
    },
    allowFolder: () => void LC.loadIndex(true)
  };
}
