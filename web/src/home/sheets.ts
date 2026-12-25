// The side panel and Settings, on the homepage and in a room: which is up, at which part. Settings is at #settings, so
// the browser's Back closes it and a reload keeps it. What of the page it needs is a SheetsPage (sheets-page.ts).
import { createStore, type Readable } from '../ui/store.ts';

/** A part of Settings, whoever draws it: its section has the id wp-set-<id>. */
export interface Part {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  /** Whose it is, the heading it goes under in the list. */
  readonly group: string;
}
export interface SheetsState {
  readonly inRoom: boolean;
  /** The side panel is open. */
  readonly nav: boolean;
  readonly settings: boolean;
  readonly parts: readonly Part[];
  /** The part shown; null: a phone's list of them. */
  readonly part: string | null;
  /** The list or a part, not both (room.css). */
  readonly phone: boolean;
  /** This viewer is a Jellyfin administrator. */
  readonly admin: boolean;
  /** This browser can keep downloads. */
  readonly downloads: boolean;
}
/** What can be given the focus; a part: its button in the list. */
export type Place = 'menu button' | 'panel' | 'panel, Settings' | 'Close' | 'Back' | { readonly part: string };

export interface SheetsPage {
  /** What the store says is on the page now, so that it can take the focus. */
  readonly draw: (now: SheetsState) => void;
  /** The parts there are now: other scripts add theirs, and hide them. */
  readonly parts: () => readonly Part[];
  /** Draws this browser's downloads in their part. -> whether there are any */
  readonly downloads: () => boolean;
  readonly focus: (to: Place) => void;
  readonly has: (what: 'panel' | 'Settings') => boolean;
  /** A field of Settings being typed in is left, which saves it. */
  readonly leaveField: () => void;
  /** What has the keyboard as Settings opens, and back to it: with that gone, to a button that leads to `part`. */
  readonly remember: () => void;
  readonly goBack: (part: string | null) => void;
  /** Tells the parts other scripts draw. */
  readonly tell: (open: boolean, part: string) => void;
}
export interface Address {
  readonly atSettings: () => boolean;
  /** The entry in the history is one Settings added. */
  readonly added: () => boolean;
  /** No longer: a reload keeps what is said of an entry. */
  readonly disown: () => void;
  readonly add: () => void;
  /** #settings off the address, in the same entry. */
  readonly clear: () => void;
  /** A step back, heard by `moved` a moment later. */
  readonly back: () => void;
}
export interface Sheets {
  readonly store: Readable<SheetsState>;
  readonly start: (inRoom: boolean) => void;
  readonly nav: (open?: boolean) => void;
  readonly open: (part?: string) => void;
  readonly close: () => void;
  readonly pick: (part: string) => void;
  /** Settings' own arrow: a phone's list, else the side panel. */
  readonly back: () => void;
  /** Escape, with the focus in neither. -> whether there was one to close */
  readonly escape: () => boolean;
  /** The browser went to another entry of its history. */
  readonly moved: () => void;
  readonly phone: (on: boolean) => void;
  readonly admin: (on: boolean) => void;
  /** A part came or went, or this browser's downloads did. */
  readonly changed: () => void;
}

/** On a phone, a part has the way back to the list. */
export const hasList = ({ phone, part, parts }: SheetsState): boolean => phone && !!part && parts.length > 1;

export function createSheets({
  page,
  address,
  phone,
  onOpen
}: {
  page: SheetsPage;
  address: Address;
  phone: boolean;
  /** Settings opens; `first`: with the page itself. */
  onOpen: (first: boolean) => void;
}): Sheets {
  const store = createStore<SheetsState>({
    inRoom: false,
    nav: false,
    settings: false,
    parts: [],
    part: null,
    phone,
    admin: false,
    downloads: false
  });
  let want: string | null = null, // the part asked for, until it is there
    stepping = false; // our own step back is under way

  function set(change: Partial<SheetsState>) {
    store.set(change);
    page.draw(store.get());
  }
  const tell = () => {
    const { settings, part } = store.get();
    page.tell(settings, part ?? '');
  };
  /** The parts as they are, downloads among them. */
  function look() {
    if (store.get().inRoom) set({ downloads: page.downloads() });
    set({ parts: page.parts() });
  }
  const there = (id: string) => store.get().parts.some(p => p.id === id);

  function show(part: string | null) {
    if (part !== store.get().part) page.leaveField();
    if (part === 'downloads') page.downloads(); // (not kept drawn out of sight)
    set({ part });
    tell();
  }
  /** At the part asked for, else the first (a phone: the list). One that isn't there yet is shown once it is. */
  function openAt() {
    const { parts, phone: list } = store.get(),
      to = want !== null && there(want) ? want : null;
    if (to !== null) want = null;
    show(to ?? (list && parts.length > 1 ? null : (parts[0]?.id ?? null)));
  }
  function nav(open = !store.get().nav) {
    if (open === store.get().nav) return;
    const had = page.has('panel');
    set({ nav: open });
    if (open) page.focus('panel');
    else if (had) page.focus('menu button');
  }
  /** As the address says. */
  function follow(first = false) {
    const up = address.atSettings();
    if (up === store.get().settings) return;
    if (up) {
      set({ settings: true });
      onOpen(first);
      look();
      openAt();
      page.focus('Close');
      return;
    }
    const had = page.has('Settings'),
      { part } = store.get();
    page.leaveField();
    set({ settings: false });
    if (had) page.goBack(part);
    tell();
  }
  function open(part?: string) {
    nav(false);
    want = part ?? null;
    if (store.get().settings) {
      look();
      if (part) openAt();
      if (!page.has('Settings')) page.focus('Close');
      return;
    }
    page.remember();
    address.add();
    follow();
  }
  // The address is put right at once, and then comes the step back over the entry Settings added: Back never opens it again.
  function close() {
    nav(false);
    want = null;
    if (address.atSettings()) {
      const ours = address.added();
      address.clear();
      if (ours) {
        stepping = true;
        address.back();
      }
    }
    follow();
  }
  return {
    store,
    nav,
    open,
    close,
    start(inRoom) {
      set({ inRoom });
      // The entry before a reload is the page as it was, not one to go back to: that would load the page again.
      if (address.added()) address.disown();
      follow(true);
    },
    pick(part) {
      want = null;
      show(part);
      if (store.get().phone) page.focus('Back'); // (the list it was in has gone)
    },
    back() {
      const now = store.get();
      if (hasList(now) && now.part !== null) {
        show(null);
        return page.focus({ part: now.part });
      }
      close();
      nav(true);
      page.focus('panel, Settings'); // (where it came from)
    },
    escape() {
      const { settings, nav: panel } = store.get();
      if (settings) close();
      else if (panel) nav(false);
      return settings || panel;
    },
    moved() {
      if (stepping) {
        stepping = false;
        if (store.get().settings) address.add(); // (opened again before the step was done, which has just left it)
      } else nav(false);
      follow();
    },
    phone(on) {
      set({ phone: on });
      if (store.get().settings && !on && store.get().part === null) openAt(); // (the list alone, made wide)
    },
    admin: on => set({ admin: on }),
    changed() {
      if (!store.get().settings) return;
      look();
      const { part } = store.get();
      if (want !== null ? there(want) : part !== null && !there(part)) openAt();
      else page.draw(store.get());
    }
  };
}
