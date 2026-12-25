// The side panel, opened by the menu button on the homepage and in a room, as Jellyfin's is; and Settings, a sheet from
// the same edge: a list of its parts by whose they are, and beside it the one picked. On a phone the list comes first,
// and a part takes its place. Some parts are other scripts': their places here stay empty.
import { cn } from 'cn';
import { Fragment, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../ui/icon.tsx';
import { emptiesSearch, isIme } from '../ui/keys.ts';
import { useStore } from '../ui/use-store.ts';
import { Face } from './face.tsx';
import type { Profile } from './profile.ts';
import { stepTo } from './rail.ts';
import { RoomPart } from './room-part.tsx';
import { hasList, type Sheets } from './sheets.ts';
import type { ThisRoom } from './this-room.ts';
import { You, useMe, type Placer } from './you.tsx';

const ADMIN = "This server's own settings, for Jellyfin administrators";

function Panel({
  sheets,
  profile,
  base,
  signOut
}: {
  sheets: Sheets;
  profile: Profile;
  base: string;
  signOut: () => void;
}) {
  const { nav, settings, inRoom, admin } = useStore(sheets.store, s => s),
    { name, hue, person } = useMe(profile);
  const page = (up: boolean) => (up ? 'page' : undefined);
  return (
    <nav id="wp-nav" aria-label="Menu" inert={!nav} className={cn(nav && 'wp-nav-in')}>
      <button
        id="wp-me"
        className="wp-nav-item"
        type="button"
        title="Your name, picture and color"
        onClick={() => sheets.open('you')}
      >
        <span id="wp-meface" aria-hidden="true">
          <Face person={person} color={hue} className="wp-me-face" base={base} />
        </span>
        <b id="wp-mename" className="wp-named" style={{ '--wp-name': hue }}>
          {name || 'You'}
        </b>
      </button>
      <button
        id="wp-nav-rooms"
        className="wp-nav-item"
        type="button"
        aria-current={page(!inRoom && !settings)}
        onClick={() => {
          if (inRoom) location.href = base + '/';
          else sheets.close();
        }}
      >
        <Icon name="home" />
        Rooms
      </button>
      <button
        id="wp-nav-settings"
        className="wp-nav-item"
        type="button"
        aria-current={page(settings)}
        onClick={() => sheets.open()}
      >
        <Icon name="settings" />
        Settings
      </button>
      <a
        id="wp-nav-admin"
        className="wp-nav-item"
        href={base + '/admin'}
        title={ADMIN}
        hidden={!admin}
        onClick={() => sheets.nav(false)}
      >
        <Icon name="dns" />
        <span>Server settings</span>
      </a>
      <button
        id="wp-home-signout"
        className="wp-nav-item"
        type="button"
        title="Forget this browser's Jellyfin sign-in"
        onClick={signOut}
      >
        <Icon name="logout" />
        Sign out
      </button>
    </nav>
  );
}

function PartList({ sheets }: { sheets: Sheets }) {
  const { parts, part } = useStore(sheets.store, s => s);
  function walk(e: KeyboardEvent<HTMLElement>) {
    const all = [...e.currentTarget.querySelectorAll('button')],
      to = stepTo(
        e.key,
        all.findIndex(b => b === e.target),
        all.length
      );
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    all[to]?.focus();
  }
  return (
    <nav id="wp-set-jump" aria-label="Parts of Settings" hidden={parts.length < 2} onKeyDown={walk}>
      {parts.map(({ id, name, icon, group }, i) => (
        <Fragment key={id}>
          {group && group !== parts[i - 1]?.group && <div className="wp-set-whose">{group}</div>}
          <button
            type="button"
            className="wp-set-go"
            data-for={`wp-set-${id}`}
            aria-current={id === part || undefined}
            onClick={() => sheets.pick(id)}
          >
            <Icon name={icon} />
            <span>{name}</span>
          </button>
        </Fragment>
      ))}
    </nav>
  );
}

/** `name`, `icon` and `group` are for the list (sheets-page.ts reads them from here, as from the other scripts' parts). */
function Part({
  id,
  name,
  icon,
  group,
  lede,
  hidden,
  children
}: {
  id: string;
  name: string;
  icon: string;
  group?: string;
  lede?: string;
  hidden?: boolean;
  children: ReactNode;
}) {
  const at = `wp-set-${id}`;
  return (
    <section
      id={at}
      className="wp-set-part"
      data-jump={name}
      data-icon={icon}
      data-group={group}
      aria-labelledby={at + '-h'}
      hidden={hidden}
    >
      <h3 id={at + '-h'}>{name}</h3>
      {lede && <p className="wp-set-lede">{lede}</p>}
      {children}
    </section>
  );
}

export interface SideProps {
  sheets: Sheets;
  profile: Profile;
  placer: Placer;
  room: ThisRoom;
  /** Where this server is. */
  base: string;
  signOut: () => void;
  /** Deletes the room, once that is confirmed. */
  removeRoom: () => void;
}
function Settings({ sheets, profile, placer, room, base, removeRoom }: SideProps) {
  const now = useStore(sheets.store, s => s),
    list = hasList(now);
  // What is typed in here never reaches the room's own keys (Space, m, s). Escape closes it, unless it was for a field
  // (one that puts back what it had says so by preventDefault, and a search with text in it is emptied).
  function keys(e: KeyboardEvent) {
    if (e.key === 'Escape' && !isIme(e) && !e.defaultPrevented && !emptiesSearch(e.target)) {
      e.preventDefault();
      sheets.close();
    }
    e.stopPropagation();
  }
  return (
    <aside
      id="wp-settings"
      aria-labelledby="wp-settings-h"
      tabIndex={-1}
      hidden={!now.settings}
      className={cn(now.parts.length < 2 && 'wp-set-one', now.part === null && 'wp-set-list')}
      onKeyDown={keys}
    >
      <header className="wp-sheet-top">
        <button
          id="wp-settings-back"
          className="wp-icon"
          type="button"
          title={list ? 'All settings' : 'The menu'}
          aria-label={list ? 'Back to all settings' : 'Back to the menu'}
          onClick={sheets.back}
        >
          <Icon name="arrow_back" />
        </button>
        <h2 id="wp-settings-h">Settings</h2>
        <button
          id="wp-settings-close"
          className="wp-icon"
          type="button"
          title="Close (Esc)"
          aria-label="Close Settings"
          onClick={sheets.close}
        >
          <Icon name="close" />
        </button>
      </header>
      <div id="wp-set-side">
        <PartList sheets={sheets} />
        <div id="wp-set-server" hidden={!now.admin}>
          <a id="wp-set-admin" className="wp-set-go" href={base + '/admin'} title={ADMIN}>
            <Icon name="dns" />
            <span>Server settings</span>
          </a>
        </div>
      </div>
      <div id="wp-set-body">
        <Part id="you" name="You" icon="person">
          <You profile={profile} placer={placer} base={base} />
          <div id="wp-mygifs" />
        </Part>
        <Part
          id="shows"
          name="Shows"
          icon="video_library"
          group="Everyone here"
          lede="Everyone here shares this list. Each browser downloads what comes next on it."
          hidden={!now.inRoom}
        >
          <div id="wp-showsview" />
        </Part>
        <Part
          id="room"
          name="This room"
          icon="group"
          group="Everyone here"
          lede="Everyone here shares these."
          hidden={!now.inRoom}
        >
          <RoomPart room={room} remove={removeRoom} />
        </Part>
        <Part id="appearance" name="Appearance" icon="brightness_6" group="This browser">
          <div className="wp-set-item">
            <span className="wp-set-name">
              Light or dark<small>The video and what floats over it stay dark.</small>
            </span>
            <div id="wp-mode" />
          </div>
        </Part>
        <Part id="downloads" name="Downloads" icon="download" group="This browser" hidden={!now.downloads}>
          <div id="wp-dlsettings" />
        </Part>
        <div id="wp-set-overlay" />
      </div>
    </aside>
  );
}

export const Side = (props: SideProps) => (
  <>
    <div id="wp-navscrim" onClick={props.sheets.close} />
    <Panel {...props} />
    <Settings {...props} />
  </>
);
