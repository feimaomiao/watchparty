// /admin whole: the drawer (a dialog over a narrow page), the bar, the Dashboard and the pages of settings.
import { cn } from 'cn';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { Button } from '../ui/button.tsx';
import { Dialog, DialogClose } from '../ui/dialog.tsx';
import { Icon } from '../ui/icon.tsx';
import { Boundary, toTop } from '../ui/page.tsx';
import type { Store } from '../ui/store.ts';
import { Tooltip } from '../ui/tooltip.tsx';
import { Brand } from './brand.tsx';
import { CallsView, type CallsState } from './calls-view.tsx';
import type { Admin } from './model.ts';
import { Sheets } from './pages.tsx';
import { AdminProvider, Heading, Notice, Sheet, useAdmin, useAdminState } from './parts.tsx';
import { isPage, type Page } from './settings.ts';

const NAV: Readonly<Record<Page, { title: string; icon: string }>> = {
  dashboard: { title: 'Dashboard', icon: 'dashboard' },
  general: { title: 'General', icon: 'settings' },
  jellyfin: { title: 'Jellyfin', icon: 'live_tv' },
  rooms: { title: 'Party rooms', icon: 'weekend' },
  chat: { title: 'Chat', icon: 'chat' },
  calls: { title: 'Calls', icon: 'call' },
  notify: { title: 'Notifications', icon: 'notifications' },
  advanced: { title: 'Advanced', icon: 'tune' }
};

function useWindowValue<T>(event: string, on: EventTarget, read: () => T): T {
  const [hear] = useState(() => (heard: () => void) => {
    on.addEventListener(event, heard);
    return () => on.removeEventListener(event, heard);
  });
  return useSyncExternalStore(hear, read);
}
/** The page the address names (#chat). */
function pageNow(): Page {
  const named = location.hash.slice(1);
  return isPage(named) ? named : 'dashboard';
}
const wide = matchMedia('(min-width: 841px)'); // (and min-[841px]: below)

const NAV_ITEM =
  'nav flex min-h-11.5 items-center gap-3 px-4 py-2.75 text-ink no-underline hover:bg-ink/8 aria-[current=page]:bg-accent/20';

function NavLink({ page, shown }: { page: Page; shown: Page }) {
  const admin = useAdmin();
  const changed = useAdminState(() => admin.unsaved().has(page));
  const { title, icon } = NAV[page];
  return (
    <a
      id={`nav-${page}`}
      href={`#${page}`}
      aria-current={page === shown ? 'page' : undefined}
      className={cn(NAV_ITEM, changed && 'changed')}
    >
      <Icon name={icon} />
      {title}
      {changed && (
        <span className="ml-auto size-2 rounded-full bg-warn">
          <span className="sr-only">, unsaved changes</span>
        </span>
      )}
    </a>
  );
}

const Group = ({ children }: { children: string }) => (
  <div className="px-4 text-sm/[48px] font-medium text-dim">{children}</div>
);

function Nav({ shown, name, className }: { shown: Page; name: string; className?: string }) {
  return (
    <nav
      id="drawer"
      aria-label="Server settings"
      className={cn('flex flex-col overflow-y-auto bg-elev pb-4', className)}
    >
      <Brand id="brandName" name={name} href="#dashboard" className="min-h-19 px-4 py-3.5" />
      <Group>Server</Group>
      <NavLink page="dashboard" shown={shown} />
      <NavLink page="general" shown={shown} />
      <NavLink page="jellyfin" shown={shown} />
      <NavLink page="rooms" shown={shown} />
      <NavLink page="chat" shown={shown} />
      <NavLink page="calls" shown={shown} />
      <NavLink page="notify" shown={shown} />
      <NavLink page="advanced" shown={shown} />
      <Group>Watch Party</Group>
      <a className={NAV_ITEM} href="./">
        <Icon name="home" />
        Home page
      </a>
      <Tooltip side="top" text="What the people watching see: rooms, downloads, chat, calls (a new tab)">
        <a className={NAV_ITEM} href="help.html" target="_blank" rel="noopener">
          <Icon name="help_outline" />
          Viewers' guide
          <Icon name="open_in_new" className="ml-auto text-[16px] text-dim" />
        </a>
      </Tooltip>
    </nav>
  );
}

/** The drawer over a narrow page, from the bar's menu button. */
function Drawer({
  open,
  close,
  from,
  shown,
  name
}: {
  open: boolean;
  close: () => void;
  from: RefObject<HTMLElement | null>;
  shown: Page;
  name: string;
}) {
  return (
    <Dialog
      open={open}
      onClose={close}
      from={from}
      first={() => document.getElementById(`nav-${shown}`)}
      label="Menu"
      className={cn(
        'inset-y-0 left-0 flex w-60 flex-col bg-elev transition-transform duration-200 ease-out',
        'data-ending-style:-translate-x-full data-starting-style:-translate-x-full motion-reduce:transition-none'
      )}
    >
      <Nav shown={shown} name={name} className="flex-1" />
      <DialogClose variant="ghost" className="sr-only focus-visible:not-sr-only focus-visible:m-2 focus-visible:p-2">
        Close the menu
      </DialogClose>
    </Dialog>
  );
}

function Summary({ status }: { status: { emotes: string; calls: string; jellyfin: string } }) {
  const saved = useAdminState(s => s.saved);
  const rows = [
    ['Server name', 'sumName', saved.instanceName],
    ['Jellyfin', 'sumJellyfin', status.jellyfin],
    [
      'Party rooms',
      'sumRooms',
      saved.jellyfinPublicUrl ? (
        `On, with Jellyfin at ${saved.jellyfinPublicUrl}`
      ) : (
        <>
          Off: no Jellyfin address is set. <a href="#jellyfin">Set it under Jellyfin</a>
        </>
      )
    ],
    ['Party copies', 'sumCopies', saved.partyCopies ? 'Allowed in party rooms' : 'Not allowed: everything streams'],
    ['Emotes', 'sumEmotes', status.emotes],
    ['Calls', 'sumCalls', status.calls]
  ] as const;
  return (
    <dl className="m-0 grid max-w-[54em] gap-x-4 gap-y-0.5 rounded-[4px] bg-elev p-4 min-[841px]:grid-cols-[minmax(7em,11em)_minmax(0,1fr)] min-[841px]:gap-y-2.5">
      {rows.map(([title, id, said]) => (
        <div key={id} className="contents">
          <dt className="font-bold text-ink/87">{title}</dt>
          <dd id={id} className="m-0 wrap-anywhere max-[840.9px]:mb-2.5">
            {said}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Dashboard({ shown, calls }: { shown: Page; calls: Pick<Store<CallsState>, 'get' | 'subscribe'> }) {
  const status = useAdminState(s => s.status),
    off = useAdminState(s => !s.saved.jellyfinPublicUrl);
  return (
    <Sheet page="dashboard" shown={shown} title="Dashboard">
      <Notice warn id="roomsOff" hidden={!off}>
        Party rooms are off: this server has no Jellyfin address yet. <a href="#jellyfin">Set it under Jellyfin.</a>
      </Notice>
      <Summary status={status} />
      <Heading>Calls</Heading>
      <div id="callsNow">
        <Boundary>
          <CallsView store={calls} />
        </Boundary>
      </div>
    </Sheet>
  );
}

function Toast() {
  const { text, on } = useAdminState(s => s.toast);
  return (
    <div
      id="toast"
      role="status"
      aria-live="polite"
      className={cn(
        'fixed bottom-4 left-4 z-50 rounded-[.15em] bg-elev-2 px-[1.5em] py-[1em] text-ink',
        'shadow-[0_4px_12px] shadow-scrim transition-[translate,visibility] duration-300 ease-out motion-reduce:transition-none',
        on ? 'on' : 'invisible translate-y-[200%]'
      )}
    >
      {text}
    </div>
  );
}

function Shell({ calls }: { calls: Pick<Store<CallsState>, 'get' | 'subscribe'> }) {
  const admin = useAdmin();
  const shown = useWindowValue('hashchange', window, pageNow),
    isWide = useWindowValue('change', wide, () => wide.matches),
    name = useAdminState(s => s.saved.instanceName),
    refused = useAdminState(s => s.refused),
    unsaved = useAdminState(() => admin.unsaved().size > 0);
  const [menuFor, setMenuFor] = useState<Page | null>(null); // the page the drawer was opened on: another one shuts it
  const menu = useRef<HTMLButtonElement>(null);
  const open = !isWide && menuFor === shown;
  if (menuFor && !open) setMenuFor(null); // shut is shut: back on that page, or narrow again, it isn't open by itself

  useEffect(() => {
    document.title = `${NAV[shown].title} · ${name} server`;
  }, [shown, name]);
  useLayoutEffect(() => {
    return toTop();
  }, [shown]);
  useEffect(() => {
    const field = refused && document.getElementById(refused.el);
    field?.closest('details')?.setAttribute('open', '');
    field?.focus();
  }, [refused]);

  return (
    <>
      <a
        href={`#${shown}`}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[4px] focus:bg-elev-2 focus:px-4 focus:py-2"
        onClick={e => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        Skip to the settings
      </a>
      {isWide && <Nav shown={shown} name={name} className="fixed inset-y-0 left-0 z-30 w-60" />}
      <header className="sticky top-0 z-20 flex h-12 items-center gap-1 bg-page px-3 min-[841px]:ml-60">
        {!isWide && (
          <Button
            ref={menu}
            id="menu"
            variant="ghost"
            size="icon"
            className="text-ink"
            aria-label="Menu"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => setMenuFor(shown)}
          >
            <Icon name="menu" />
          </Button>
        )}
        <Tooltip names text="Back to the home page">
          <a
            href="./"
            className="inline-flex size-10 items-center justify-center rounded-full text-ink no-underline hover:bg-ink/8"
          >
            <Icon name="arrow_back" />
          </a>
        </Tooltip>
        <span className="flex-1" />
        <span id="unsaved" role="status" hidden={!unsaved} className="px-2 text-sm text-warn">
          Unsaved changes
        </span>
      </header>
      <Drawer open={open} close={() => setMenuFor(null)} from={menu} shown={shown} name={name} />
      <main
        id="main"
        tabIndex={-1}
        className="px-4 pb-16 outline-0 min-[841px]:ml-60 min-[841px]:pr-6 min-[841px]:pl-[15px]"
      >
        <Dashboard shown={shown} calls={calls} />
        <form
          id="adminForm"
          noValidate
          autoComplete="off"
          onSubmit={e => {
            e.preventDefault();
            void admin.save();
          }}
        >
          <Sheets shown={shown} />
        </form>
      </main>
      <Toast />
    </>
  );
}

export const App = ({ admin, calls }: { admin: Admin; calls: Pick<Store<CallsState>, 'get' | 'subscribe'> }) => (
  <AdminProvider value={admin}>
    <Shell calls={calls} />
  </AdminProvider>
);
