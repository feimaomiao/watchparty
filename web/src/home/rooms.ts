// The homepage's rooms: asked for every 15 s, what Jellyfin knows of what is on them, and the one featured. With none,
// what a first one could begin with.
import { infoArt } from '../room/info.ts';
import { codeOf } from '../shared/errors.ts';
import { readItems, type Item } from '../shared/jellyfin.ts';
import type { Theme } from '../shared/protocol.gen.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { readRooms, type Api, type Card } from './api.ts';

export interface Suggestions {
  readonly items: readonly Item[];
  readonly heading: string;
}
export interface LobbyState {
  /** 'wait': nothing to show yet. */
  readonly kind: 'wait' | 'failed' | 'rooms' | 'invite';
  /** The page's first picture: it settles in, and a later one doesn't. */
  readonly first: boolean;
  readonly rooms: readonly Card[];
  /** What Jellyfin has said of what is on them. */
  readonly items: ReadonlyMap<string, Item>;
  /** When the rooms were last heard of, s: "used 3 min ago" counts from here. */
  readonly now: number;
  readonly suggest: Suggestions | null;
  /** The room featured, or with none the suggestion pointed at, by its id. */
  readonly featured: string | null;
}
export interface Lobby {
  readonly store: Readable<LobbyState>;
  /** A mouse rests on one for a moment; null: it left. */
  readonly hover: (id: string | null) => void;
  /** The keyboard is on one. */
  readonly feature: (id: string) => void;
  /** Rows or cards slid under a resting mouse: it points at nothing for a moment. */
  readonly slid: () => void;
}

const POLL_MS = 15000;
const HOVER_MS = 160;
const SLID_MS = 450;
const PICKS = 12;

/** The backdrop of what a room is at: the item on, else its first show. */
export const artOf = (card: Card, items: LobbyState['items']) => {
  const [show] = card.shows ?? [];
  return infoArt(items.get(card.item ?? '') ?? items.get(show?.series || show?.movie || '')).backdrop;
};

export function createLobby({
  api,
  jf,
  user,
  admin,
  paint,
  signedOut
}: {
  api: Api;
  jf: (path: string) => Promise<unknown>;
  /** This viewer's id in Jellyfin. */
  user: () => string | undefined;
  admin: (on: boolean) => void;
  paint: (theme: Theme | null) => void;
  signedOut: () => void;
}): Lobby & { readonly load: () => Promise<void>; readonly start: () => void } {
  const store = createStore<LobbyState>({
    kind: 'wait',
    first: true,
    rooms: [],
    items: new Map(),
    now: 0,
    suggest: null,
    featured: null
  });
  let asked = 0,
    seen = 0, // the look whose answer is up: a slower older one never paints over it
    suggesting = false,
    drawn: string | undefined, // the colors the page is in
    hovering: ReturnType<typeof setTimeout> | undefined,
    slidAt = -Infinity;
  const jellyfin = async (path: string): Promise<readonly Item[]> => readItems(await jf(path))?.Items ?? [];

  function show(change: Partial<LobbyState>) {
    const was = store.get(),
      now = { ...was, ...change };
    if (now.kind !== was.kind) change = { ...change, first: was.kind === 'wait' && was.first };
    if (now.kind === 'rooms' && !now.rooms.some(c => c.id === now.featured))
      change = { ...change, featured: now.rooms[0]?.id ?? null };
    store.set(change);
    dress();
  }
  /** The page in the featured room's colors. */
  function dress() {
    const { kind, rooms, featured } = store.get();
    if (kind !== 'rooms' && kind !== 'invite') return;
    const theme = rooms.find(c => c.id === featured)?.theme ?? null,
      as = JSON.stringify(theme);
    if (as === drawn) return;
    drawn = as;
    paint(theme);
  }
  /** What is on the rooms and not known yet, by its id. */
  async function learn(rooms: readonly Card[]): Promise<LobbyState['items']> {
    const { items } = store.get(),
      on = rooms.flatMap(c => [c.item, ...(c.shows ?? []).map(x => x.series || x.movie)]),
      need = [...new Set(on.filter(id => !!id && !items.has(id)))];
    if (!need.length) return items;
    const got = await jellyfin(`/Items?userId=${user()}&Ids=${need.join(',')}`).catch(() => []);
    return got.length ? new Map([...store.get().items, ...got.map(it => [it.Id, it] as const)]) : store.get().items;
  }
  async function suggest() {
    if (suggesting) return;
    suggesting = true;
    let found: Suggestions = { items: [], heading: '' };
    try {
      const next = await jellyfin(`/Shows/NextUp?userId=${user()}&Limit=${PICKS}`);
      found = next.length
        ? { items: next, heading: 'Start one from your Next Up' }
        : {
            items: await jellyfin(
              `/Items?userId=${user()}&SortBy=DateCreated&SortOrder=Descending` +
                `&IncludeItemTypes=Series,Movie&Recursive=true&Limit=${PICKS}`
            ),
            heading: 'Start one with something new in Jellyfin'
          };
    } catch {} // (the invitation has none then)
    show({ suggest: { ...found, items: found.items.slice(0, PICKS) } });
    void load();
  }
  async function load() {
    const my = ++asked;
    let rooms: readonly Card[];
    try {
      const got = readRooms(await api('GET', '/rooms.json'));
      if (my < seen) return;
      admin(got?.admin === true);
      rooms = got?.rooms ?? [];
    } catch (e) {
      if (my < seen) return;
      seen = my;
      if (codeOf(e) === 'auth') return signedOut();
      return show({ kind: 'failed' });
    }
    const items = await learn(rooms);
    if (my < seen) return; // (not "a later one is asked": Jellyfin may take longer than the next look)
    seen = my;
    const invited = !rooms.length && !store.get().suggest; // (it is drawn once its picks are in)
    show({ kind: rooms.length ? 'rooms' : invited ? 'wait' : 'invite', rooms, items, now: Date.now() / 1000 });
    if (invited) void suggest();
  }
  function feature(id: string) {
    if (id !== store.get().featured) show({ featured: id });
  }
  return {
    store,
    load,
    feature,
    hover(id) {
      clearTimeout(hovering);
      if (id !== null && Date.now() - slidAt > SLID_MS) hovering = setTimeout(() => feature(id), HOVER_MS);
    },
    slid() {
      slidAt = Date.now();
    },
    start() {
      void load();
      // (not while the tab is hidden: it catches up the moment it shows again)
      const look = () => {
        if (!document.hidden) void load();
      };
      setInterval(look, POLL_MS);
      document.addEventListener('visibilitychange', look);
    }
  };
}
