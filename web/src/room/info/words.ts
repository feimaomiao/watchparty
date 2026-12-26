import type { OverlayView } from '../../overlay/app.ts';
import type { Item } from '../../shared/jellyfin.ts';
import { colorForUser, picPath } from '../../shared/person.ts';
import type { ShowWire } from '../../shared/protocol.gen.ts';
import type { Timeline } from '../app.ts';
import { callLine, episodePlace, hereLine, imageUrl, infoArt, infoMeta } from '../info.ts';
import { epWhere, keyOf } from '../shows.ts';
import { epLabel } from '../words.ts';
import { R } from '../page/core.ts';
import type { Items } from './items.ts';

export interface Act {
  readonly k: 'play' | 'next' | 'again' | 'back' | 'find' | 'shows' | 'rooms';
  readonly label: string;
  readonly icon: string;
  readonly primary: boolean;
  readonly start?: { readonly id: string; readonly resume: boolean };
}
export interface FaceSays {
  readonly user: string;
  readonly name: string;
  readonly color: string;
  readonly pic: string;
}
export interface Here {
  readonly faces: readonly FaceSays[];
  readonly more: number;
  readonly text: string;
  readonly live: boolean;
}
export interface Together extends OverlayView {
  readonly who: string;
}
export interface Tile {
  readonly id: string;
  readonly name: string;
  readonly next: string;
  readonly title: string;
  readonly pic: string | null;
}
export interface Strip {
  readonly tiles: readonly Tile[];
  readonly at: string | null;
}
export interface Says {
  readonly title: { readonly name: string; readonly logo: string | null };
  readonly episode: { readonly name: string; readonly where: string } | null;
  readonly meta: readonly { readonly k: string; readonly t: string }[];
  readonly over: string;
  readonly allWatched: boolean;
  readonly acts: readonly Act[];
  readonly doing: 'beside' | 'alone' | null;
  readonly here: Here | null;
  readonly together: Together | null;
  readonly strip: Strip | null;
}
export interface Drawn {
  readonly says: Says | null;
  readonly art?: string | null;
}

const NOTHING: Omit<Says, 'title'> = {
  episode: null,
  meta: [],
  over: '',
  allWatched: false,
  acts: [],
  doing: null,
  here: null,
  together: null,
  strip: null
};
let artW = 0;
const artWidth = (): number =>
  (artW ||= Math.min(1920, Math.ceil((window.innerWidth * (window.devicePixelRatio || 1)) / 480) * 480));
const LOGO_W = 800;
const TILE_W = 480;
const FACES = 4;

const backdrop = (it: Item) => imageUrl(R.JF, infoArt(it).backdrop, artWidth());
const titleOf = (it: Item, name = it.Name ?? '') => ({ name, logo: imageUrl(R.JF, infoArt(it).logo, LOGO_W) });
const where = (it: Item) => epWhere(it, R.TL, R.sNow());

export function showOn(items: Items): string | null {
  const on = R.TL?.item,
    series = items.get(on)?.SeriesId;
  const x = on && R.SHOWS.find(y => y.movie === on || y.next === on || (!!y.series && y.series === series));
  return x ? keyOf(x) : null;
}
function episodeOf(ep: Item, upNext: boolean): Says['episode'] {
  const place = episodePlace(ep),
    next = upNext && place ? 'Up next: ' + place.charAt(0).toLowerCase() + place.slice(1) + where(ep) : place;
  return { name: ep.Name ?? '', where: next };
}
function hereNow(): Here {
  const { who, present, myName } = R;
  return {
    faces: who.slice(0, FACES).map(p => {
      const pic = picPath(p.pic);
      return { user: p.user, name: p.name, color: colorForUser(p.user), pic: pic && R.BASE + pic };
    }),
    more: Math.max(0, present.length - FACES),
    text: hereLine(present, myName),
    live: present.some(n => n !== myName)
  };
}
function togetherNow(): Together | null {
  const view = window.__wpOverlay?.view();
  return view ? { ...view, who: view.inCall ? '' : callLine(view.members) } : null;
}
const people = () => ({ here: hereNow(), together: togetherNow() });

function tileOf(x: ShowWire, items: Items, on: string | null): Tile {
  const id = keyOf(x),
    it = items.get(id),
    ep = items.get(x.next),
    isOn = id === on;
  const what = x.movie
    ? 'Movie' + (it?.ProductionYear ? ` · ${it.ProductionYear}` : '')
    : !x.next
      ? 'All watched'
      : ep
        ? epLabel(ep) + (isOn ? '' : where(ep))
        : '…';
  const next = (isOn ? 'On now · ' : '') + what;
  return {
    id,
    name: it ? (it.Name ?? '') : '…',
    next,
    title: (it ? `${it.Name} — ` : '') + next,
    pic: it && imageUrl(R.JF, infoArt(it).thumb, TILE_W)
  };
}
const stripOf = (items: Items, at: string | null, on: string | null): Strip => ({
  at,
  tiles: R.SHOWS.map(x => tileOf(x, items, on))
});

const onName = (items: Items): string => {
  const it = items.get(R.TL?.item);
  return it?.SeriesName || it?.Name || "what's on";
};
const back = (items: Items, primary: boolean): Act => ({
  k: 'back',
  label: 'Back to ' + onName(items),
  icon: 'undo',
  primary
});

export function showSays(items: Items, x: ShowWire, beside: boolean): Drawn {
  const show = items.get(keyOf(x)),
    on = beside ? showOn(items) : null,
    isOn = on === keyOf(x);
  const ep = (isOn && !x.movie && items.get(R.TL?.item)) || items.get(x.next);
  const art = show ? backdrop(show) : undefined;
  if (!show || (x.next && !ep)) return { says: null, art };
  const id = x.movie ?? x.next,
    acts: Act[] = [];
  if (!isOn)
    acts.push(
      id
        ? {
            k: 'play',
            label: beside ? 'Switch the room to this' : 'Play for the room',
            icon: beside ? 'swap_horiz' : 'play_arrow',
            primary: true,
            start: { id, resume: !x.movie || beside }
          }
        : { k: 'shows', label: 'Choose an episode', icon: 'playlist_play', primary: !beside }
    );
  if (beside) acts.push(back(items, isOn));
  return {
    art,
    says: {
      ...NOTHING,
      title: titleOf(show),
      episode: ep && !x.movie ? episodeOf(ep, !isOn) : null,
      meta: infoMeta(x.movie ? show : (ep ?? show)),
      over: ep?.Overview || show.Overview || '',
      allWatched: !isOn && !id,
      acts,
      ...people(),
      strip: R.SHOWS.length > 1 || beside ? stripOf(items, keyOf(x), on) : null
    }
  };
}

export function emptySays(items: Items, beside: boolean): Drawn {
  const name = R.roomMeta.name,
    fresh = R.fresh && !name && !beside,
    how = fresh
      ? 'No room has this link, so it opened an empty one. If friends are waiting for you, ask them for their link again.'
      : "Search for something to watch together, or choose the room's shows so everyone's next episodes download ahead of time.";
  return {
    art: null,
    says: {
      ...NOTHING,
      title: { name: name || (beside ? 'This room' : fresh ? 'A new room' : 'Nothing on yet'), logo: null },
      over: name && !beside ? 'Nothing on yet. ' + how : how,
      acts: [
        ...(beside ? [back(items, true)] : []),
        { k: 'find', label: 'Find something to play', icon: 'search', primary: !beside },
        { k: 'shows', label: 'Choose shows', icon: '', primary: false }
      ],
      ...people()
    }
  };
}

export function shutSays({ name, by }: NonNullable<typeof R.shut>): Drawn {
  return {
    art: null,
    says: {
      ...NOTHING,
      title: { name: (name ? `“${name}”` : 'This room') + ' is invite-only', logo: null },
      over: `Ask ${by || 'whoever sent you the link'} to add you, then open the link again.`,
      acts: [{ k: 'rooms', label: 'All rooms', icon: 'arrow_back', primary: true }]
    }
  };
}

function cardActs(tl: Timeline): Act[] {
  if (tl.phase !== 'paused') return [];
  if (tl.why === 'ended' && tl.queue?.length)
    return [
      { k: 'next', label: 'Play next', icon: 'skip_next', primary: true },
      { k: 'again', label: 'Play again', icon: 'replay', primary: false }
    ];
  const label = tl.why === 'ended' ? 'Play again' : tl.pos < 1 ? 'Play for the room' : 'Resume for the room';
  return [{ k: 'play', label, icon: 'play_arrow', primary: true }];
}
export function doingNow(tl: Timeline): string {
  if (tl.phase === 'paused' && tl.pos < 1 && tl.why !== 'ended') return "Press play when everyone's here.";
  return R.statusText() || 'Starting…';
}
export function cardSays(items: Items, tl: Timeline, short: boolean): Drawn {
  const it = items.get(tl.item);
  if (!it) return { says: null };
  const title = titleOf(it, it.SeriesName || it.Name || ''),
    episode = it.Type === 'Episode' ? episodeOf(it, false) : null,
    art = backdrop(it);
  if (short) return { art, says: { ...NOTHING, title, episode, doing: 'alone' } };
  const on = showOn(items),
    others = tl.phase === 'paused' && R.SHOWS.length > (on === null ? 0 : 1);
  return {
    art,
    says: {
      ...NOTHING,
      title,
      episode,
      meta: infoMeta(it),
      over: it.Overview ?? '',
      acts: cardActs(tl),
      doing: 'beside',
      ...people(),
      strip: others ? stripOf(items, on, on) : null
    }
  };
}
