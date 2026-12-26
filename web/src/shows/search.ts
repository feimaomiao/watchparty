import type { Item } from '../shared/jellyfin.ts';
import { createStore, type Readable } from '../ui/store.ts';
import type { Library } from './library.ts';

export interface SearchState {
  readonly term: string;
  readonly found: readonly Item[];
  readonly none: boolean;
}
export interface Search {
  readonly store: Readable<SearchState>;
  readonly type: (term: string) => void;
  readonly clear: () => void;
}

const WAIT_MS = 250;
const EMPTY_OR_ONE_ASCII = /^[\x00-\x7f]?$/;

export function createSearch({ find }: Pick<Library, 'find'>): Search {
  const store = createStore<SearchState>({ term: '', found: [], none: false });
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function look(term: string) {
    try {
      const found = await find(term);
      if (store.get().term.trim() === term) store.set({ found, none: !found.length });
    } catch {}
  }
  function type(term: string) {
    clearTimeout(timer);
    const wanted = term.trim();
    if (EMPTY_OR_ONE_ASCII.test(wanted)) return store.set({ term, found: [], none: false });
    store.set({ term });
    timer = setTimeout(() => void look(wanted), WAIT_MS);
  }
  return { store, type, clear: () => type('') };
}
