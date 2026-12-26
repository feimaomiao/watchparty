import { createStore, type Readable } from '../ui/store.ts';

export interface Part {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly group: string;
}
export interface SheetsState {
  readonly inRoom: boolean;
  readonly nav: boolean;
  readonly settings: boolean;
  readonly parts: readonly Part[];
  readonly part: string | null;
  readonly phone: boolean;
  readonly admin: boolean;
  readonly downloads: boolean;
}
export type Place = 'menu button' | 'panel' | 'panel, Settings' | 'Close' | 'Back' | { readonly part: string };

export interface SheetsPage {
  readonly draw: (now: SheetsState) => void;
  readonly parts: () => readonly Part[];
  readonly downloads: () => boolean;
  readonly focus: (to: Place) => void;
  readonly has: (what: 'panel' | 'Settings') => boolean;
  readonly leaveField: () => void;
  readonly remember: () => void;
  readonly goBack: (part: string | null) => void;
  readonly tell: (open: boolean, part: string) => void;
}
export interface Address {
  readonly atSettings: () => boolean;
  readonly added: () => boolean;
  readonly disown: () => void;
  readonly add: () => void;
  readonly clear: () => void;
  readonly back: () => void;
}
export interface Sheets {
  readonly store: Readable<SheetsState>;
  readonly start: (inRoom: boolean) => void;
  readonly nav: (open?: boolean) => void;
  readonly open: (part?: string) => void;
  readonly close: () => void;
  readonly pick: (part: string) => void;
  readonly back: () => void;
  readonly escape: () => boolean;
  readonly moved: () => void;
  readonly phone: (on: boolean) => void;
  readonly admin: (on: boolean) => void;
  readonly changed: () => void;
}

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
  let want: string | null = null,
    stepping = false;

  function set(change: Partial<SheetsState>) {
    store.set(change);
    page.draw(store.get());
  }
  const tell = () => {
    const { settings, part } = store.get();
    page.tell(settings, part ?? '');
  };
  function look() {
    if (store.get().inRoom) set({ downloads: page.downloads() });
    set({ parts: page.parts() });
  }
  const there = (id: string) => store.get().parts.some(p => p.id === id);

  function show(part: string | null) {
    if (part !== store.get().part) page.leaveField();
    if (part === 'downloads') page.downloads();
    set({ part });
    tell();
  }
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
      if (store.get().phone) page.focus('Back');
    },
    back() {
      const now = store.get();
      if (hasList(now) && now.part !== null) {
        show(null);
        return page.focus({ part: now.part });
      }
      close();
      nav(true);
      page.focus('panel, Settings');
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
        if (store.get().settings) address.add();
      } else nav(false);
      follow();
    },
    phone(on) {
      set({ phone: on });
      if (store.get().settings && !on && store.get().part === null) openAt();
    },
    admin: on => set({ admin: on }),
    changed() {
      if (!store.get().settings) return;
      look();
      const { part } = store.get();
      if (want !== null ? there(want) : part !== null && !there(part)) openAt();
    }
  };
}
