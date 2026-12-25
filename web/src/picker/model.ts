// What a picker shows, for the page's life: one in the chat, one in the sticker tray (each a bundle of its own).
import type { EmoteMap } from '../overlay/app.ts';
import type { SearchShown } from '../gif-search/search.ts';
import { createStore, keepRows, type Readable } from '../ui/store.ts';
import { allCells, fewCells, firstFound, gifCells, type Cell, type Few, type ToPick, type What } from './sections.ts';

const SEARCH_MS = 80; // typing in the search: one drawing once it pauses, not one a key

export interface PickerShown extends Few {
  readonly opened: boolean; // once: until then there is nothing to draw
  readonly typed: string; // in the search box
  readonly q: string; // searched for
  readonly room: readonly Cell[]; // the room's GIFs
  readonly mine: readonly Cell[];
  readonly all: readonly Cell[]; // every emote
  readonly searching: boolean; // the GIF search has the place of the rest
  readonly words: string; // in its box
  readonly adding: boolean; // the form that adds a GIF has it
}
export interface PickerModel {
  readonly store: Readable<PickerShown>;
  /** It opens: nothing is searched for. A GIF search is still there, and so is a GIF being added. */
  open: () => void;
  /** What there is to pick changed. */
  look: () => void;
  type: (text: string) => void;
  /** What Enter takes, for what is typed. */
  first: () => What | null;
  /** The GIF search, there or not. */
  search: (on: boolean) => void;
  setWords: (words: string) => void;
  add: (on: boolean) => void;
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
    searching: false,
    words: '',
    adding: false
  });
  let recent: readonly string[] | null = null, // as it opened: no cell moves under the pointer; null: not opened yet
    map: EmoteMap | null = null, // what `all` was made of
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
      // (a search that was turned off while nobody looked is just not there any more)
      show('', { opened: true, typed: '', searching: store.get().searching && gifs.get().on });
    },
    look: () => show(store.get().q),
    type(typed) {
      store.set({ typed });
      clearTimeout(timer);
      timer = setTimeout(() => show(typed), SEARCH_MS);
    },
    first: () => firstFound(from(), store.get().typed),
    search(on) {
      const { typed, searching } = store.get();
      // (what the list here didn't have, or what was searched for last)
      store.set(on && !searching ? { searching: true, words: typed || gifs.get().q } : { searching: on });
    },
    setWords: words => store.set({ words }),
    add: adding => store.set({ adding })
  };
}
