// A search of Jellyfin for a show or a movie to add.
import type { Item } from '../shared/jellyfin.ts';
import { createStore, type Readable } from '../ui/store.ts';
import type { Library } from './library.ts';

export interface SearchState {
  readonly term: string;
  readonly found: readonly Item[];
  /** Jellyfin has nothing by that name. */
  readonly none: boolean;
}
export interface Search {
  readonly store: Readable<SearchState>;
  readonly type: (term: string) => void;
  /** Ready for the next one: a result was picked. */
  readonly clear: () => void;
}

const WAIT_MS = 250; // after the last letter
const TOO_SHORT = /^[\x00-\x7f]?$/; // (one letter; one of another script may be a whole title: 龍)

export function createSearch({ find }: Pick<Library, 'find'>): Search {
  const store = createStore<SearchState>({ term: '', found: [], none: false });
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function look(term: string) {
    try {
      const found = await find(term);
      // (a slower older answer never paints over a newer one)
      if (store.get().term.trim() === term) store.set({ found, none: !found.length });
    } catch {} // (what it found before stays)
  }
  function type(term: string) {
    clearTimeout(timer);
    const wanted = term.trim();
    if (TOO_SHORT.test(wanted)) return store.set({ term, found: [], none: false });
    store.set({ term });
    timer = setTimeout(() => void look(wanted), WAIT_MS);
  }
  return { store, type, clear: () => type('') };
}
