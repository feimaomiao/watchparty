import type { EmoteMap } from '../overlay/app.ts';
import type { SearchShown } from '../gif-search/search.ts';
import { createStore, keepRows, type Readable } from '../ui/store.ts';
import { allCells, fewCells, firstFound, gifCells, type Cell, type Few, type ToPick, type What } from './sections.ts';

const SEARCH_MS = 80;

export type View = 'list' | 'search' | 'form';
export interface PickerShown extends Few {
  readonly opened: boolean;
  readonly typed: string;
  readonly q: string;
  readonly room: readonly Cell[];
  readonly mine: readonly Cell[];
  readonly all: readonly Cell[];
  readonly view: View;
  readonly words: string;
}
export interface PickerModel {
  readonly store: Readable<PickerShown>;
  open: () => void;
  look: () => void;
  type: (text: string) => void;
  first: () => What | null;
  go: (view: View) => void;
  setWords: (words: string) => void;
}

export function createPicker(from: () => ToPick, gifs: Pick<Readable<SearchShown>, 'get'>, once: boolean): PickerModel {
  const store = createStore<PickerShown>({
    opened: false,
    typed: '',
    q: '',
    room: [],
    mine: [],
    recent: [],
    reactions: [],
    emoticons: [],
    all: [],
    view: 'list',
    words: ''
  });
  let recent: readonly string[] | null = null,
    map: EmoteMap | null = null,
    timer: number | undefined;

  function show(q: string, more?: Partial<PickerShown>): void {
    if (!recent) return;
    const now = { ...from(), recent },
      was = store.get(),
      few = fewCells(now, q, once);
    const all = now.map === map ? was.all : keepRows(was.all, allCells(now.map));
    map = now.map;
    store.set({
      ...more,
      q,
      all,
      room: keepRows(was.room, gifCells(now.gifs, now.base)),
      mine: keepRows(was.mine, gifCells(now.mine, now.base)),
      recent: keepRows(was.recent, few.recent),
      reactions: keepRows(was.reactions, few.reactions),
      emoticons: keepRows(was.emoticons, few.emoticons)
    });
  }
  return {
    store,
    open() {
      clearTimeout(timer);
      ({ recent } = from());
      const { view } = store.get();
      show('', { opened: true, typed: '', view: view === 'search' && !gifs.get().on ? 'list' : view });
    },
    look: () => show(store.get().q),
    type(typed) {
      store.set({ typed });
      clearTimeout(timer);
      timer = setTimeout(() => show(typed), SEARCH_MS);
    },
    first: () => firstFound(store.get(), store.get().typed),
    go(view) {
      const { typed, view: was } = store.get();
      store.set(view === 'search' && was !== view ? { view, words: typed || gifs.get().q } : { view });
    },
    setWords: words => store.set({ words })
  };
}
