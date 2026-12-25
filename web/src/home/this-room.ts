// This room, in Settings: its name, and the settings anyone in it changes, each sent at once and alone (somebody else may
// have changed another since).
import { dropPauseOn, duckSetting, gifFilter, type Meta } from '../room/settings.ts';
import type { Duck, RoomMetaIn } from '../shared/protocol.gen.ts';
import type { Ask } from '../ui/ask.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { whyNot } from './api.ts';
import type { Guests } from './guests.ts';

/** What a room does while its people watch. */
export interface Watching {
  readonly dropPause: boolean;
  readonly duck: Duck;
  /** The room's own 7TV sets; none: the server's. */
  readonly emoteSets: readonly string[];
  readonly gifFilter: string;
}
export const watchingOf = (meta: Meta | null): Watching => ({
  dropPause: dropPauseOn(meta),
  duck: duckSetting(meta),
  emoteSets: meta?.emoteSets ?? [],
  gifFilter: gifFilter(meta)
});

export interface ThisRoomState {
  readonly name: string;
  readonly watching: Watching;
  /** The server has a GIF search. */
  readonly gifSearch: boolean;
  /** This viewer made it: theirs to say who can join, to take its name away, and to delete. */
  readonly mine: boolean;
  /** Who can join, once it turns out to be theirs. */
  readonly guests: Guests | null;
  /** Being deleted, and then until the homepage is here. */
  readonly deleting: boolean;
  /** Why it wasn't. */
  readonly note: string;
}
export interface ThisRoom {
  readonly store: Readable<ThisRoomState>;
  readonly rename: (typed: string) => void;
  readonly change: (what: Partial<Watching>) => void;
  /** Who can join has a Save: "Only these people" with nobody ticked yet would put out whoever is here. */
  readonly saveGuests: () => void;
  /** Deletes it, once that is confirmed. */
  readonly remove: () => Promise<void>;
}

export function createThisRoom({
  send,
  guests,
  sure,
  remove
}: {
  /** `false`: the room can't be reached, which was said. */
  send: (m: RoomMetaIn) => boolean;
  guests: () => Guests;
  sure: Ask['sure'];
  /** Asks the server, and leaves the page. */
  remove: () => Promise<void>;
}): ThisRoom & {
  /** What the room has now. `opened`: Settings is only just up. */
  readonly follow: (meta: Meta, me: string, gifSearch: boolean, opened?: boolean) => void;
} {
  const store = createStore<ThisRoomState>({
    name: '',
    watching: watchingOf(null),
    gifSearch: false,
    mine: false,
    guests: null,
    deleting: false,
    note: ''
  });
  return {
    store,
    follow(meta, me, gifSearch, opened) {
      const mine = !!meta.by && meta.by === me; // (no creator: the room hasn't answered)
      const had = store.get().guests,
        its = mine ? (had ?? guests()) : had;
      if (mine && its) {
        if (opened || !had) its.look();
        its.follow(meta);
      }
      store.set({ name: meta.name ?? '', watching: watchingOf(meta), gifSearch, mine, guests: its });
    },
    rename(typed) {
      const name = typed.trim(),
        now = store.get();
      if (name === now.name || !(name || now.mine)) return;
      if (send({ type: 'room-meta', name })) store.set({ name });
    },
    change(what) {
      if (!send({ type: 'room-meta', ...what, emoteSets: what.emoteSets && [...what.emoteSets] })) return;
      store.set({ watching: { ...store.get().watching, ...what } });
    },
    saveGuests() {
      const { guests: its } = store.get();
      if (!its) return;
      const { access, allowed } = its.get();
      if (send({ type: 'room-meta', access, allowed: [...allowed] })) its.keep();
    },
    async remove() {
      if (store.get().deleting) return;
      const really = await sure({
        title: 'Delete this room for everyone?',
        text: 'Its chat, shows, GIFs and place go too.',
        yes: 'Delete room'
      });
      if (!really) return;
      store.set({ deleting: true, note: '' });
      try {
        await remove();
      } catch (e) {
        store.set({ deleting: false, note: "Couldn't delete it. " + (await whyNot(e)) });
      }
    }
  };
}
