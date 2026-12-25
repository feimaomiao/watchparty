// The homepage: one screen, never scrolled. The featured room over its show's picture, and beside it every room as a line
// of a listing; with no rooms, an invitation to make one, and a row of what it could begin with.
import { cn } from 'cn';
import { memo, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cardLine, heroLines, whoOf } from '../room/home.ts';
import { imageUrl, infoArt } from '../room/info.ts';
import type { Item } from '../shared/jellyfin.ts';
import { Icon } from '../ui/icon.tsx';
import { useStore } from '../ui/use-store.ts';
import type { Card } from './api.ts';
import { Face } from './face.tsx';
import { stepTo } from './rail.ts';
import { Rail } from './rail-view.tsx';
import { artOf, type Lobby, type LobbyState } from './rooms.ts';
import type { Profile } from './profile.ts';
import type { Sheets } from './sheets.ts';

/** Where this server and Jellyfin are. */
export interface Places {
  readonly base: string;
  readonly jellyfin: string;
}
const picture = (url: string | null) => (url ? { backgroundImage: `url("${url}")` } : undefined);

/** The picture behind it all. A new one fades in over the one before, which then goes. */
function Backdrop({ url, first }: { url: string | null; first: boolean }) {
  const [layers, setLayers] = useState([{ url, n: 0 }]),
    top = layers.at(-1);
  if (top && top.url !== url) setLayers([top, { url, n: top.n + 1 }]);
  return layers.map(l => (
    <div
      key={l.n}
      className={cn('wp-hero-art', !l.url && 'wp-noart', l.n === 0 && (first ? 'wp-art-first' : 'wp-art-still'))}
      style={picture(l.url)}
      onAnimationEnd={() => setLayers(all => (l === all.at(-1) ? [l] : all))}
    />
  ));
}
function Hero({
  url,
  first,
  className,
  body,
  children
}: {
  url: string | null;
  first: boolean;
  className?: string;
  body: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={cn('wp-hero', first && 'wp-enter', className)}>
      <Backdrop url={url} first={first} />
      <div className="wp-hero-scrim" />
      <div className="wp-hero-body">{body}</div>
      {children}
    </div>
  );
}

function RoomName({ card }: { card: Card }) {
  return (
    <>
      {card.access === 'list' && (
        <span className="material-icons" role="img" aria-label="Invite-only">
          lock
        </span>
      )}
      <span className="wp-name-t">{card.name || 'Unnamed room'}</span>
    </>
  );
}
const invited = ({ access, by, allowed = [] }: Card) =>
  access === 'list' ? 'Invite-only: ' + [by, ...allowed].join(', ') : undefined;
const roomTitle = ({ name }: Card) => 'Go into ' + (name || 'this room');

/** Who is in a room, +n past `max`. The words beside it say it to a screen reader. */
function Faces({ card, max, base }: { card: Card; max: number; base: string }) {
  const people = whoOf(card.who, card.people),
    more = people.length - max;
  return (
    <span className="wp-faces" aria-hidden="true">
      {people.slice(0, max).map(p => (
        <Face key={p.user} person={p} className="wp-card-face" base={base} />
      ))}
      {more > 0 && <span className="wp-card-n">+{more}</span>}
    </span>
  );
}

function Featured({
  card,
  items,
  now,
  me,
  base
}: { card: Card; me: string; base: string } & Pick<LobbyState, 'items' | 'now'>) {
  const { live, who, on } = heroLines(card, items, now);
  return (
    <>
      <h2 className="wp-hero-title" title={invited(card)}>
        <RoomName card={card} />
      </h2>
      {on && <p className="wp-hero-on">{on}</p>}
      <p className="wp-hero-who">
        {live && (
          <>
            <span className="wp-hero-dot" />
            <Faces card={card} max={4} base={base} />
          </>
        )}
        <span>{who}</span>
      </p>
      <a className="wp-primary wp-hero-go" href={`${base}/room/${card.id}`} title={roomTitle(card)}>
        <Icon name="login" />
        {card.people.some(p => p !== me) ? 'Join them' : 'Join'}
      </a>
    </>
  );
}

/** A room as a line of the listing: a link into it. Pointing at it features it. */
const RoomRow = memo(function RoomRow({
  card,
  line,
  on,
  lobby,
  base
}: {
  card: Card;
  line: string;
  /** It is the one featured. */
  on: boolean;
  lobby: Lobby;
  base: string;
}) {
  const live = card.people.length > 0;
  return (
    <a
      className={cn('wp-card wp-prog-row', on && 'wp-card-on')}
      href={`${base}/room/${card.id}`}
      title={roomTitle(card)}
      aria-current={on || undefined}
      {...pointing(lobby, card.id)}
    >
      <span className="wp-prog-txt">
        <b className="wp-card-name" title={invited(card)}>
          <RoomName card={card} />
        </b>
        <span className={cn('wp-card-line', live && 'wp-live')}>{line}</span>
      </span>
      {live && (
        <span className="wp-card-live">
          <span className="wp-hero-dot" />
          <Faces card={card} max={3} base={base} />
        </span>
      )}
    </a>
  );
});
/** Pointing at a card: a moment's mouse (a touch goes straight in, and is no hover), or the keyboard. */
const pointing = (lobby: Lobby, id: string) => ({
  onPointerEnter: (e: { pointerType: string }) => {
    if (e.pointerType === 'mouse') lobby.hover(id);
  },
  onPointerLeave: () => lobby.hover(null),
  onFocus: () => lobby.feature(id)
});

function Listing({ lobby, base }: { lobby: Lobby; base: string }) {
  const { rooms, items, now, featured } = useStore(lobby.store, s => s);
  function walk(e: KeyboardEvent<HTMLElement>) {
    const all = [...e.currentTarget.querySelectorAll('a')],
      to = stepTo(
        e.key,
        all.findIndex(a => a === e.target),
        all.length
      );
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    all[to]?.focus();
  }
  return (
    <section className="wp-prog" aria-label="Rooms">
      <h2 className="wp-prog-h">
        Rooms<span className="wp-rail-n">{rooms.length}</span>
      </h2>
      <ul className="wp-prog-list" onKeyDown={walk} onScroll={lobby.slid}>
        {rooms.map(card => (
          <li key={card.id} className="wp-prog-item">
            <RoomRow
              card={card}
              line={cardLine(card, items, now)}
              on={card.id === featured}
              lobby={lobby}
              base={base}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Something a first room could begin with: a link to a new room with it on. */
function Pick({ item, lobby, at }: { item: Item; lobby: Lobby; at: Places }) {
  const { Id, Name = '', SeriesName = '', ParentIndexNumber, IndexNumber, ProductionYear } = item,
    episode = item.Type === 'Episode',
    { thumb } = infoArt(item),
    url = imageUrl(at.jellyfin, thumb, 640);
  return (
    <a
      className="wp-card"
      href={`${at.base}/room?item=${encodeURIComponent(Id)}`}
      title={'Start a room with ' + (episode ? `${SeriesName}, ${Name}` : Name)}
      {...pointing(lobby, Id)}
    >
      <span className={cn('wp-card-pic', !url && 'wp-noart')} style={picture(url)} />
      <b className="wp-card-name">{episode ? SeriesName : Name}</b>
      <span className="wp-card-line">
        {episode ? `S${ParentIndexNumber || 0}E${IndexNumber || 0} ${Name}` : ProductionYear}
      </span>
    </a>
  );
}

function Rooms({
  lobby,
  profile,
  at,
  newRoom
}: {
  lobby: Lobby;
  profile: Profile;
  at: Places;
  newRoom: (from: HTMLElement) => void;
}) {
  const { kind, first, rooms, items, now, suggest, featured } = useStore(lobby.store, s => s),
    me = useStore(profile.store, s => s.user);
  const picks = suggest?.items,
    cards = useMemo(
      () => (picks ?? []).map(item => ({ key: item.Id, card: <Pick item={item} lobby={lobby} at={at} /> })),
      [picks, lobby, at]
    );
  switch (kind) {
    case 'wait':
      return <div className="wp-hero wp-hero-wait" />;
    case 'failed':
      return (
        <Hero
          key={kind}
          url={null}
          first={first}
          body={<p className="wp-hero-lede">Can&apos;t load the rooms right now. Trying again…</p>}
        />
      );
    case 'rooms': {
      const card = rooms.find(c => c.id === featured);
      if (!card) return null;
      return (
        <Hero
          key={kind}
          url={imageUrl(at.jellyfin, artOf(card, items), 1920)}
          first={first}
          className={cn(rooms.length > 1 && 'wp-hero-prog', card.people.length > 0 && 'wp-hero-live')}
          body={<Featured card={card} items={items} now={now} me={me} base={at.base} />}
        >
          {rooms.length > 1 && <Listing lobby={lobby} base={at.base} />}
        </Hero>
      );
    }
    case 'invite': {
      const item = picks?.find(it => it.Id === featured) ?? picks?.[0];
      return (
        <Hero
          key={kind}
          url={imageUrl(at.jellyfin, infoArt(item).backdrop, 1920)}
          first={first}
          className="wp-hero-invite"
          body={
            <>
              <h2 className="wp-hero-title">Start a room</h2>
              <p className="wp-hero-lede">
                Everyone in a room sees the same moment of the same show, with chat and a call beside the picture. Send
                its link to whoever you&apos;re watching with.
              </p>
              <button type="button" className="wp-primary wp-hero-go" onClick={e => newRoom(e.currentTarget)}>
                <Icon name="add" />
                Set up a room
              </button>
            </>
          }
        >
          {cards.length > 0 && <Rail heading={suggest?.heading ?? ''} cards={cards} slid={lobby.slid} />}
        </Hero>
      );
    }
  }
}

export function Homepage({
  title,
  gone,
  sheets,
  newRoom,
  ...rest
}: {
  title: string;
  /** Who deleted the room this viewer was in ('': not known); null: nobody did. */
  gone: string | null;
  sheets: Sheets;
  lobby: Lobby;
  profile: Profile;
  at: Places;
  newRoom: (from: HTMLElement) => void;
}) {
  const nav = useStore(sheets.store, s => s.nav);
  return (
    <>
      <header className="wp-home-top">
        <button
          id="wp-navbtn"
          className="wp-icon"
          type="button"
          aria-controls="wp-nav"
          aria-expanded={nav}
          title="Menu: rooms, settings, sign out"
          aria-label="Menu"
          onClick={() => sheets.nav()}
        >
          <Icon name="menu" />
        </button>
        <h1 id="wp-home-title">{title}</h1>
        <span className="wp-sp" />
        <button
          id="wp-newroom"
          type="button"
          aria-haspopup="dialog"
          title="Start a room: a name, and what you'll watch"
          onClick={e => newRoom(e.currentTarget)}
        >
          <Icon name="add" />
          New room
        </button>
        <a
          className="wp-icon wp-helplink"
          data-wp-help
          href={rest.at.base + '/help.html'}
          target="_blank"
          rel="noopener"
          title="Help: how Watch Party works"
          aria-label="Help"
        >
          <Icon name="help_outline" />
        </a>
      </header>
      <main className="wp-home-main">
        {gone !== null && (
          <p className="wp-dim wp-home-gone">The room you were in was deleted{gone && ' by ' + gone}.</p>
        )}
        <section id="wp-roomlist" aria-label="Rooms">
          <Rooms newRoom={newRoom} {...rest} />
        </section>
      </main>
    </>
  );
}
