import type { OwnGif } from '../shared/protocol.gen.ts';
import type { Ask } from '../ui/ask.ts';
import { createStore, keepRows, type Readable } from '../ui/store.ts';
import { createForm, type Form } from './form.ts';
import { whyNot } from '../home/api.ts';
import type { GifSet } from './sets.ts';

export interface GifRow {
  readonly key: string;
  readonly name: string;
  readonly src: string;
  readonly under: string;
  readonly may: boolean;
}
export interface ListShown {
  readonly rows: readonly GifRow[];
  readonly removing: readonly string[];
  readonly note: string;
  readonly form: Form | null;
}
export interface GifList<G extends OwnGif> {
  readonly store: Readable<ListShown>;
  draw: (now?: readonly G[]) => void;
  remove: (id: string) => Promise<void>;
  add: () => void;
}

export function createList<G extends OwnGif>(set: GifSet<G>, sure: Ask['sure']): GifList<G> {
  const store = createStore<ListShown>({ rows: [], removing: [], note: '', form: null });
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
    async remove(id) {
      const g = gifs.find(x => x.id === id);
      if (!g || store.get().removing.includes(id) || !(await sure(set.sure(g)))) return;
      if (!gifs.some(x => x.id === id)) return;
      store.set({ removing: [...store.get().removing, id], note: '' });
      try {
        await set.remove(g);
        settled(id, store.get().note);
        draw(without(id));
      } catch (e) {
        settled(id, await whyNot(e));
      }
    },
    add() {
      const form = createForm(set, URL, gif => {
        store.set({ form: null });
        if (gif) draw([...without(gif.id), gif]);
      });
      store.set({ form });
    }
  };
}
