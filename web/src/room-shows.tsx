/* Party room: the room's shows and movies. What every browser downloads ahead of them (the next episodes of each show,
 * whole, and the start of each movie, in pieces: local-copy-roll.js) goes on whether or not anybody looks at the list,
 * which is a part of Settings.
 * A part of the room (room.ts says what the page does): room.html loads it after room.js, whose
 * window.__wpRoomApp (R) it shares. */
import type { RoomShows } from './room/app.ts';
import { el, onClick } from './room/dom.ts';
import { advanceShow, aheadN, lookUp, nameOf } from './room/shows/ahead.ts';
import { feedCopies, sendCopyState } from './room/shows/feed.ts';
import { R } from './room/shows/from-room.ts';
import { createShowList } from './room/shows/list.ts';
import { Shows, type ShowsActs } from './room/shows/shows-view.tsx';
import { createShowsView } from './room/shows/view.ts';
import type { Item } from './shared/jellyfin.ts';
import { mount } from './ui/page.tsx';

const SHOWS_MAX = 30; // (party.py's, which takes no more and says nothing)
const DRAW_MS = 2000;

const list = createShowList({
  send: m => R.sendChange(m),
  now: () => R.sNow(),
  changed(all) {
    R.SHOWS = [...all];
    renderShows(); // (at once: what a new one's row needs is still to be asked for)
    void refresh();
    R.renderInfo();
  }
});
const view = createShowsView(list);

let fedN = 0; // the episodes ahead last looked up: Streaming only off, or a new count, looks again
async function refresh() {
  if (!R.A) return;
  fedN = Math.max(1, aheadN());
  await lookUp(list.get());
  renderShows();
  feedCopies();
}
function renderShows(): void {
  const { length } = list.get();
  if (Math.max(1, aheadN()) !== fedN) void refresh();
  const text = length ? `Shows (${length})` : 'Shows',
    button = el('wp-showsbtn');
  if (button.textContent !== text) button.textContent = text;
  view.draw();
}

/** `next`: the episode a show starts at (none: the viewer's own Next Up). -> whether it is on the list; what went wrong was said */
async function add(id: string, movie: boolean, next?: string | null): Promise<boolean> {
  if (list.of(id)) return true;
  let from = next ?? null;
  try {
    if (!movie && !from) from = await view.library.nextUp(id);
  } catch {
    R.notice("Couldn't look that show up.");
    return false;
  }
  if (!list.of(id) && list.get().length >= SHOWS_MAX) {
    R.notice(`The list is full (${SHOWS_MAX}): take something off it first.`);
    return false;
  }
  return list.add(movie ? { movie: id, by: R.me } : { series: id, next: from, nextAt: R.sNow(), by: R.me });
}
const acts: ShowsActs = {
  play(id) {
    const now = list.of(id),
      item = now?.movie ?? now?.next;
    if (!now || !item) return;
    R.closeSettings();
    R.startItem(item, !now.movie);
  },
  moveUp(id) {
    if (!list.moveUp(id)) return;
    const all = list.get(),
      at = all.findIndex(x => x === list.of(id));
    view.say(`${nameOf(id)} is number ${at + 1} of ${all.length}`);
  },
  takeOff(id) {
    if (list.takeOff(id)) view.say(nameOf(id) + ' is off the list');
  },
  add: (it: Item) =>
    void add(it.Id, it.Type === 'Movie').then(ok => {
      if (ok) view.say(`${it.Name} is on the list`);
    }),
  copies: () => window.__wpLocalCopy?.open()
};

const parts: RoomShows = {
  onShows: all => list.came(all),
  renderShows,
  showOf: key => list.of(key),
  advanceShow: (series, episode, by) => void advanceShow(series, episode, by),
  // from elsewhere on the page (its search): added, and seen in the list
  addToList: (id, movie, next) =>
    void add(id, movie, next).then(ok => {
      if (ok) R.openSettings('shows');
    }),
  feedCopies,
  sendCopyState,
  /** In a room: the part's own controls, and the ways to it. */
  wireShows() {
    const open = () => R.openSettings('shows');
    onClick('wp-showsbtn', open);
    onClick('wp-dl', open);
    mount(el('wp-showsview'), <Shows view={view} acts={acts} />);
    let up = false;
    window.addEventListener('wp-settings', ({ detail }) => {
      const now = detail.open && detail.part === 'shows';
      if (now === up) return;
      up = now;
      view.show(up);
      if (up) void refresh();
    });
    setInterval(() => {
      if (up) renderShows();
    }, DRAW_MS);
  }
};
Object.assign(R, parts);
R.ready('shows');
