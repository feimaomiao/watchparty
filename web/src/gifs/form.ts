// Adding a GIF: a file, what it looks like, its name.
import type { OwnGif } from '../shared/protocol.gen.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { GIF_MAX, gifName } from './names.ts';
import { whyNot } from '../home/api.ts';
import type { GifSet } from './sets.ts';

export interface FormShown {
  readonly file: File | null; // the one to send
  readonly url: string; // its preview's, '' for none
  readonly name: string;
  readonly note: string; // what is wrong with it
  readonly saving: boolean;
}
export interface Form {
  readonly store: Readable<FormShown>;
  pick: (file: File) => void;
  /** The browser can't draw `file`. */
  broken: (file: File) => void;
  rename: (name: string) => void;
  send: () => void;
  giveUp: () => void;
}
export const canSave = (f: FormShown): boolean => !f.saving && !!f.file && !!f.name.trim();

/** done(gif) once it's saved, done(null) when it's given up. */
export function createForm<G extends OwnGif>(
  set: Pick<GifSet<G>, 'add'>,
  pictures: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>,
  done: (gif: G | null) => void
): Form {
  const store = createStore<FormShown>({ file: null, url: '', name: '', note: '', saving: false });
  let typed = false; // the name is the viewer's own: another file leaves it

  /** With no file, and what is wrong with the one there was. */
  function drop(note: string): void {
    const { url } = store.get();
    if (url) pictures.revokeObjectURL(url);
    store.set({ file: null, url: '', note });
  }
  function close(gif: G | null): void {
    drop('');
    done(gif);
  }
  return {
    store,
    pick(file) {
      drop(file.size > GIF_MAX ? 'That file is over 8 MB.' : '');
      if (file.size > GIF_MAX) return;
      const name = typed ? store.get().name : gifName(file.name);
      store.set({ file, url: pictures.createObjectURL(file), name });
    },
    broken(file) {
      if (store.get().file === file) drop('That file is not a GIF or a WebP picture.');
    },
    rename(name) {
      typed = !!name;
      store.set({ name });
    },
    send() {
      const now = store.get();
      if (!now.file || !canSave(now)) return;
      store.set({ saving: true, note: '' });
      set.add(now.name.trim(), now.file).then(close, async e => {
        const note = await whyNot(e);
        store.set({ saving: false, note });
      });
    },
    giveUp() {
      if (!store.get().saving) close(null);
    }
  };
}
