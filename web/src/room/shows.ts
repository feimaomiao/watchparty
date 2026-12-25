// The room's shows and movies: where each stands, and what of them this browser downloads.
import type { CopyJob, RollStatus } from '../copies/app.ts';
import type { Item } from '../shared/jellyfin.ts';
import type { ShowWire } from '../shared/protocol.gen.ts';
import { sizeText } from '../shows/words.ts';
import type { Timeline } from './app.ts';
import { targetPos } from './timeline.ts';
import { fmtTime } from './words.ts';

/** A series or a movie of the room's list: its id. */
export const keyOf = (x: ShowWire): string => x.series ?? x.movie ?? '';

/** An episode the room left, of which show, how far in it was and how long it is, s. */
export interface Left {
  item: string;
  series: string;
  pos: number;
  dur: number;
}
type On = Pick<Timeline, 'item' | 'phase' | 'pos' | 'at'> | null | undefined;

// The room left an episode of a listed show for something else (another show, a movie, nothing)
// past the watched line: the show moves on past it, as an episode played to its end does
// (2026-11-10: Show B S2E19 left at 96% for Show A stayed the show's next, though Jellyfin marked it
// played). left: {item, series, pos, dur}; now: the item loaded next (its Jellyfin item; null:
// nothing on); show: the room's show for left.series. Only while the show is still at that episode
// (a rewatch of an older one leaves the show alone), and not when the next one is of the same show
// (that load moves the show to itself).
const WATCHED_PCT = 0.9; // Jellyfin's own "played" line (MaxResumePct, 90 by default)
export function leftShow(
  left: Left | null | undefined,
  now: Item | null | undefined,
  show: ShowWire | null | undefined
): boolean {
  if (
    !left ||
    !left.series ||
    !show ||
    show.next !== left.item ||
    !(left.dur > 0) ||
    !(left.pos >= left.dur * WATCHED_PCT)
  )
    return false;
  return !now || now.SeriesId !== left.series;
}
// A show's next that Jellyfin marked played after the room set it (show.nextAt, party.py next_at;
// none: set before 11-12) moves on: the room watched it some way leftShow didn't see (Show B S2E19,
// left at 96% on 11-10, before leftShow). One picked by hand after
// its last play (a rewatch) stays, and so does the episode the room is on now. eps: the show's
// episodes from its next on (Jellyfin's order, with UserData); onItem: the room's item. -> {id}: the
// first one not played since; {after}: all of eps were, so the one after the last; null: leave it.
export function playedSince(ep: Item | undefined, atMs: number | undefined): boolean {
  const u = ep && ep.UserData,
    t = u && u.Played && u.LastPlayedDate ? Date.parse(u.LastPlayedDate.replace(/(\.\d{3})\d+/, '$1')) : NaN;
  return isFinite(t) && t > (atMs || 0);
}
export function healNext(
  eps: readonly Item[] | null | undefined,
  show: ShowWire | null | undefined,
  onItem: string | null | undefined
): { id: string } | { after: string } | null {
  const last = eps?.at(-1);
  if (!show?.next || !eps || !last || eps[0]?.Id !== show.next || onItem === show.next) return null;
  let i = 0;
  while (i < eps.length && playedSince(eps[i], show.nextAt)) i++;
  if (!i) return null;
  const next = eps[i];
  return next ? { id: next.Id } : { after: last.Id };
}
// Where an episode was left (s; 0: not started): the room's place in it when it's the room's item,
// else this viewer's Jellyfin resume point (each page reports its place: player/session.ts report).
export function resumeAt(ep: Item | null | undefined, tl: On, now: number): number {
  if (!ep) return 0;
  const s =
    tl && tl.item === ep.Id
      ? targetPos(tl, now)
      : ep.UserData && !ep.UserData.Played
        ? (ep.UserData.PlaybackPositionTicks || 0) / 1e7
        : 0;
  return s >= 1 ? Math.floor(s) : 0;
}
export function resumeText(s: number): string {
  return s ? ' · at ' + fmtTime(s) : '';
}
// the same, said after an episode's name: the room playing it now says so (its place moves)
export function epWhere(ep: Item | null | undefined, tl: On, now: number): string {
  if (ep && tl && tl.item === ep.Id && tl.phase === 'playing') return ' · on now';
  return resumeText(resumeAt(ep, tl, now));
}

// The room's shows -> what this browser downloads: each show's next n episodes (lists, in the room's
// order, each starting at the show's next episode), one round per position, so every show's next
// episode comes before any show's second.
export function downloadPlan<T extends { Id: string }>(
  lists: readonly (readonly T[] | null | undefined)[],
  n: number
): T[] {
  const out = [],
    seen = new Set<string>();
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < lists.length; i++) {
      const e = lists[i]?.[k];
      if (e && e.Id && !seen.has(e.Id)) {
        seen.add(e.Id);
        out.push(e);
      }
    }
  }
  return out;
}
// What goes to local-copy.js as the room's list: its movies, then what plays next (the room's queue:
// the rest of a season, so only the first n: true episodes ahead, where a show's own list starts at
// the one on now), then the shows' episodes. Each item once.
export function copyFeed<T extends { Id: string }>(
  movies: (T | null)[],
  queue: (T | null)[],
  plan: (T | null)[],
  n: number
): T[] {
  const out: T[] = [],
    seen = new Set<string>();
  movies.concat(queue.slice(0, n), plan).forEach(function (x) {
    if (x && x.Id && !seen.has(x.Id)) {
      seen.add(x.Id);
      out.push(x);
    }
  });
  return out;
}
/** What this browser has of a whole copy (local-copy.js status). */
export interface CopyStatus {
  state: string;
  pct?: number | null;
}

// A listed movie's line in Settings, Shows. o: {want (all of it), how (local-copy.js movieHow), roll
// (rollStatus: what's here in pieces), copy (status: a whole copy), streamOnly}
export function movieLine(o: {
  want?: boolean;
  how?: string;
  roll?: (RollStatus & { nofit?: boolean; all?: boolean }) | null;
  copy?: CopyStatus | null;
  streamOnly?: boolean;
}): string {
  const c = o.copy,
    r = o.roll,
    held = r?.held ?? 0;
  if (c?.state === 'done') return 'The whole movie is downloaded here';
  if (c?.state === 'downloading' || c?.state === 'partial')
    return (
      'Whole movie · ' +
      (c.pct == null ? 'part of it' : c.pct + '%') +
      ' here' +
      (c.state === 'downloading' ? ' · downloading' : '')
    );
  if (o.streamOnly && !held) return 'Not downloaded here yet (Streaming only)';
  if (o.want && r && r.nofit)
    return (
      'Whole movie needs ' +
      sizeText(r.need) +
      ': more than Storage for copies leaves, so it comes in parts · ' +
      sizeText(held) +
      ' here'
    );
  if (o.want && r && held)
    return (
      'Whole movie · ' +
      sizeText(held) +
      (r.size ? ' of ' + sizeText(r.size) : '') +
      ' here' +
      (r.all ? ' · all of it' : r.fetching ? ' · downloading' : '')
    );
  if (o.how === 'original') return 'Plays as it is, so it downloads whole · not here yet';
  if (r && held)
    return (
      'In parts · ' +
      sizeText(held) +
      ' of it here' +
      (r.open && r.aheadS ? ', ' + fmtTime(r.aheadS) + ' ahead of the room' : '') +
      (r.fetching ? ' · downloading' : '')
    );
  return (o.want ? 'Whole movie' : 'In parts') + ' · not downloaded here yet';
}
// a copy's state (local-copy.js status) as a badge
export function copyBadge(st: CopyStatus | null | undefined): string {
  if (!st) return '';
  if (st.state === 'done') return '✓';
  if (st.state === 'downloading') return (st.pct != null ? st.pct + '%' : '') + '↓';
  if (st.state === 'partial') return st.pct != null ? st.pct + '%' : '…';
  if (st.state === 'stale') return '!';
  return '·';
}
// the download under way (local-copy.js job()) as the bar shows it
export function dlText(j: CopyJob | null | undefined): string {
  if (!j) return '';
  const ep = /S\d+E\d+/.exec(j.name || ''),
    who = ep ? ep[0] : j.name || 'a copy';
  return '↓ ' + who + (j.pct != null ? ' ' + j.pct + '%' : '') + (j.share ? ' (alongside)' : '');
}
