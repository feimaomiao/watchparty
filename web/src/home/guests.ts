import { createStore, type Readable } from '../ui/store.ts';

export interface Access {
  readonly access: 'anyone' | 'list';
  readonly allowed: readonly string[];
}
export interface GuestsState {
  readonly only: boolean;
  readonly ticked: ReadonlySet<string>;
  readonly names: readonly string[];
  readonly dirty: boolean;
  readonly saved: boolean;
}
export interface Guests {
  readonly store: Readable<GuestsState>;
  readonly get: () => Access;
  readonly pickOnly: (only: boolean) => void;
  readonly tick: (name: string, on: boolean) => void;
  readonly add: (typed: string) => void;
  readonly look: () => void;
  readonly follow: (room: { access?: string; allowed?: readonly string[] }) => void;
  readonly keep: () => void;
}

export function createGuests({ me, accounts }: { me: string; accounts: () => Promise<readonly string[]> }): Guests {
  const store = createStore<GuestsState>({
    only: false,
    ticked: new Set(),
    names: [],
    dirty: false,
    saved: false
  });
  let looked = false,
    had = '';

  const accessOf = ({ only, ticked }: Pick<GuestsState, 'only' | 'ticked'>): Access =>
    only ? { access: 'list', allowed: [...ticked].filter(n => n !== me).sort() } : { access: 'anyone', allowed: [] };
  const withNames = (more: Iterable<string>) => [
    ...new Set([...store.get().names, ...[...more].filter(n => n !== me)])
  ];
  function change(to: Partial<Pick<GuestsState, 'only' | 'ticked'>>, saved = false) {
    const now = { ...store.get(), ...to };
    store.set({
      ...to,
      names: looked ? withNames(now.ticked) : now.names,
      dirty: JSON.stringify(accessOf(now)) !== had,
      saved
    });
  }
  function take({ access, allowed = [] }: { access?: string; allowed?: readonly string[] }, saved: boolean) {
    const now = { only: access === 'list', ticked: new Set(allowed) },
      was = had;
    had = JSON.stringify(accessOf(now));
    change(now, saved && (had === was || store.get().dirty));
  }
  async function look() {
    const all = await accounts().catch(() => []);
    looked = true;
    store.set({ names: withNames([...[...all].sort(), ...store.get().ticked]) });
  }
  const get = () => accessOf(store.get());
  take({}, false);
  return {
    store,
    get,
    pickOnly: only => change({ only }),
    tick(name, on) {
      const ticked = new Set(store.get().ticked);
      if (on) ticked.add(name);
      else ticked.delete(name);
      change({ ticked });
    },
    add(typed) {
      const name = typed.trim();
      if (name) change({ ticked: new Set(store.get().ticked).add(name) });
    },
    look() {
      store.set({ saved: false });
      void look();
    },
    follow(room) {
      const { dirty, saved } = store.get();
      if (!dirty) take(room, saved);
    },
    keep: () => take(get(), true)
  };
}
