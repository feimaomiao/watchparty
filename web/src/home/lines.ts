// What the homepage says of a room: who is in it, and what is on.
import { ago, itemTitle } from '../room/words.ts';
import type { Item } from '../shared/jellyfin.ts';
import type { Card } from './api.ts';

/** What Jellyfin has said of the items on it, by id. */
type Items = Pick<ReadonlyMap<string, Item>, 'get'>;

// what a room holds, by name: the item on, else its shows ('' while Jellyfin's names are still coming)
function roomOn(card: Card, items: Items): string {
  const on = itemTitle(items.get(card.item ?? ''));
  if (on) return on;
  const names = (card.shows ?? []).map(x => items.get(x.series || x.movie || '')?.Name).filter(Boolean);
  return names.length > 2 ? names.slice(0, 2).join(', ') + ' and ' + (names.length - 2) + ' more' : names.join(', ');
}
// the homepage list's line under a room's name: who's in it and what's on, or what it holds and when
// it was last used
export function cardLine(card: Card, items: Items, nowS: number): string {
  const on = itemTitle(items.get(card.item ?? ''));
  if (card.people.length)
    return card.people.join(', ') + ' here' + (on ? (card.phase === 'playing' ? ' · watching ' : ' · on ') + on : '');
  const holds = roomOn(card, items) || (card.shows?.length ? '' : 'Nothing on yet');
  return (holds ? holds + ' · ' : '') + 'used ' + ago(nowS - card.active);
}
const HERO_DOING: ReadonlyMap<string, string> = new Map([
  ['playing', 'Watching '],
  ['paused', 'Paused on '],
  ['loading', 'Starting '],
  ['starting', 'Starting '],
  ['waiting', 'Starting ']
]);
// the homepage's featured room (home/homepage.tsx Hero), in sentences: what's on (the line under its
// name), and who's in it or when it was last used
export function heroLines(card: Card, items: Items, nowS: number): { live: boolean; who: string; on: string } {
  const on = itemTitle(items.get(card.item ?? '')),
    ppl = card.people,
    live = ppl.length > 0;
  const names = ppl.length > 1 ? ppl.slice(0, -1).join(', ') + ' and ' + ppl[ppl.length - 1] : ppl[0];
  return {
    live,
    who: live
      ? names + (ppl.length > 1 ? ' are here' : ' is here')
      : 'No one here · last used ' + ago(nowS - card.active),
    on: on
      ? (!live ? 'Left off at ' : (HERO_DOING.get(card.phase ?? '') ?? 'On ')) + on
      : roomOn(card, items) || (card.shows?.length ? '' : 'Nothing on yet')
  };
}
