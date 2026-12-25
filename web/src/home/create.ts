// New room: what its form holds, and what it sends. While it is up the page is drawn in the new room's colors.
import { createBlock, type Block } from '../colors/block.ts';
import { keptColors, leastUsedAccent, themeWith } from '../colors/math.ts';
import type { Item } from '../shared/jellyfin.ts';
import type { Theme } from '../shared/protocol.gen.ts';
import { createEpisodePicker, type EpisodePicker } from '../shows/episode-picker.ts';
import type { Library } from '../shows/library.ts';
import { createSearch, type Search } from '../shows/search.ts';
import { wholeText } from '../shows/words.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { makeRoom, type Api } from './api.ts';
import type { Guests } from './guests.ts';
import { watchingOf, type Watching } from './this-room.ts';

interface Listed {
  readonly id: string;
  readonly name: string;
}
export interface ShowRow extends Listed {
  readonly kind: 'show';
  readonly next: string | null;
  readonly picker: EpisodePicker;
}
export interface MovieRow extends Listed {
  readonly kind: 'movie';
  /** This browser downloads the whole of it: this viewer's own, never sent. */
  readonly whole: boolean;
  readonly wholeText: string;
}
export type FormRow = ShowRow | MovieRow;
export interface FormState {
  readonly name: string;
  readonly rows: readonly FormRow[];
  readonly watching: Watching;
  /** On its way to the server, and then until the room's own page is here. */
  readonly saving: boolean;
  /** Why it wasn't made. */
  readonly note: string;
}
export interface Form {
  readonly store: Readable<FormState>;
  readonly colors: Block;
  readonly guests: Guests;
  readonly search: Search;
  readonly rename: (name: string) => void;
  readonly watch: (what: Partial<Watching>) => void;
  readonly add: (item: Item) => void;
  readonly moveUp: (id: string) => void;
  readonly takeOff: (id: string) => void;
  readonly pickWhole: (id: string, whole: boolean) => void;
  readonly save: () => Promise<void>;
}
export interface NewRoom {
  readonly store: Readable<{ readonly form: Form | null }>;
  readonly open: () => void;
  readonly close: () => void;
}

export function createNewRoom({
  api,
  library,
  where,
  guests,
  rooms,
  preview,
  made
}: {
  api: Api;
  library: Library;
  /** What to say after an episode's name. */
  where: (episode: Item) => string;
  guests: () => Guests;
  /** The rooms there are: a new one takes the color fewest have. */
  rooms: () => Parameters<typeof leastUsedAccent>[0];
  /** undefined: no longer. */
  preview: (theme: Theme | null | undefined) => void;
  /** There it is, with what this browser keeps for it: [key, value]. */
  made: (id: string, prefs: readonly (readonly [string, string | null])[]) => void;
}): NewRoom {
  const store = createStore<{ form: Form | null }>({ form: null });

  function createForm(): Form {
    const its = createStore<FormState>({ name: '', rows: [], watching: watchingOf(null), saving: false, note: '' }),
      colors: Block = createBlock(
        themeWith(null, 'accent', leastUsedAccent(rooms())),
        theme => preview(theme === undefined ? colors.store.get().theme : theme),
        theme => {
          preview(theme);
          return true;
        }
      ),
      who = guests();
    who.look();

    const has = (id: string) => its.get().rows.some(r => r.id === id);
    const put = (row: FormRow) => its.set({ rows: [...its.get().rows, row] });
    const change = (id: string, to: (row: FormRow) => FormRow) =>
      its.set({ rows: its.get().rows.map(r => (r.id === id ? to(r) : r)) });
    async function addShow(id: string, name: string) {
      const next = await library.nextUp(id).catch(() => null);
      if (has(id)) return;
      const picker: EpisodePicker = createEpisodePicker({
        series: id,
        library,
        where,
        first: true,
        onPick(at) {
          change(id, r => (r.kind === 'show' ? { ...r, next: at } : r));
          picker.follow(at); // (what the lists go back to)
          return true;
        }
      });
      put({ kind: 'show', id, name, next, picker });
      picker.follow(next);
    }
    async function save() {
      if (its.get().saving) return;
      const { name, rows, watching } = its.get(),
        { theme } = colors.store.get(),
        { access, allowed } = who.get(),
        { dropPause, duck, emoteSets } = watching,
        shows = rows.map(r => (r.kind === 'movie' ? { movie: r.id } : { series: r.id, next: r.next }));
      its.set({ saving: true, note: '' });
      try {
        const room = { name: name.trim(), shows, dropPause, duck, emoteSets, theme, access, allowed },
          id = await makeRoom(api, room);
        made(id, [
          ['wp_room_theme', keptColors(theme)], // (it opens in them)
          ...rows.flatMap(r => (r.kind === 'movie' && r.whole ? [['wp_lc_whole:' + r.id, 'on'] as const] : []))
        ]);
      } catch (e) {
        its.set({ saving: false, note: "Couldn't save: " + (e instanceof Error ? e.message : String(e)) });
      }
    }
    return {
      store: its,
      colors,
      guests: who,
      search: createSearch(library),
      rename: name => its.set({ name }),
      watch: what => its.set({ watching: { ...its.get().watching, ...what } }),
      add(item) {
        const { Id: id, Name: name = '' } = item;
        if (has(id)) return;
        if (item.Type === 'Movie') put({ kind: 'movie', id, name, whole: false, wholeText: wholeText(item) });
        else void addShow(id, name);
      },
      moveUp(id) {
        const rows = [...its.get().rows],
          at = rows.findIndex(r => r.id === id);
        if (at < 1) return;
        rows.splice(at - 1, 0, ...rows.splice(at, 1));
        its.set({ rows });
      },
      takeOff: id => its.set({ rows: its.get().rows.filter(r => r.id !== id) }),
      pickWhole: (id, whole) => change(id, r => (r.kind === 'movie' ? { ...r, whole } : r)),
      save
    };
  }
  return {
    store,
    open() {
      if (store.get().form) return;
      const form = createForm();
      preview(form.colors.store.get().theme);
      store.set({ form });
    },
    close() {
      const { form } = store.get();
      if (!form) return;
      form.colors.end();
      store.set({ form: null });
      preview(undefined);
    }
  };
}
