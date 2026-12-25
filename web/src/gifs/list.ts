// A set's GIFs, as Settings lists them.
import type { OwnGif } from '../shared/protocol.gen.ts';
import { createStore, keepRows, type Readable } from '../ui/store.ts';
import { whyNot, type GifSet } from './sets.ts';

export interface GifRow {
  readonly key: string; // its id
  readonly name: string;
  readonly src: string;
  readonly under: string;
  readonly may: boolean; // this viewer may remove it
}
export interface ListShown {
  readonly rows: readonly GifRow[];
  readonly removing: readonly string[]; // asked of the server
  readonly note: string; // why it didn't
  readonly adding: boolean; // the form is there
}
export interface GifList<G extends OwnGif> {
  readonly store: Readable<ListShown>;
  /** The list as it is now; with none, as it was: who may remove one can change on its own. */
  draw: (now?: readonly G[]) => void;
  remove: (id: string) => void;
  adding: () => void;
  /** The form is gone; gif: what it added. */
  added: (gif: G | null) => void;
}

export function createList<G extends OwnGif>(set: GifSet<G>, sure: (text: string) => boolean): GifList<G> {
  const store = createStore<ListShown>({ rows: [], removing: [], note: '', adding: false });
  let gifs: readonly G[] = [];

  function draw(now = gifs): void {
    gifs = now;
    const rows = gifs.map(g => ({ key: g.id, name: g.name, src: set.src(g), under: set.under(g), may: set.may(g) }));
    store.set({ rows: keepRows(store.get().rows, rows) });
  }
  const without = (id: string): G[] => gifs.filter(g => g.id !== id);
  const settled = (id: string, note: string): void =>
    store.set({ removing: store.get().removing.filter(x => x !== id), note });
  return {
    store,
    draw,
    remove(id) {
      const g = gifs.find(x => x.id === id);
      if (!g || store.get().removing.includes(id) || !sure(set.sure(g))) return;
      store.set({ removing: [...store.get().removing, id], note: '' });
      // (an answer is drawn at once: the socket, where there is one, says the same)
      set.remove(g).then(
        () => {
          settled(id, store.get().note);
          draw(without(id));
        },
        async e => settled(id, await whyNot(e))
      );
    },
    adding: () => store.set({ adding: true }),
    added(gif) {
      store.set({ adding: false });
      if (gif) draw([...without(gif.id), gif]);
    }
  };
}
