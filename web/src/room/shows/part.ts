import type { Item } from '../../shared/jellyfin.ts';
import { el } from '../dom.ts';
import { SHOWS_MAX } from '../../shared/limits.gen.ts';
import { advanceShow, feedN, lookUp, nameOf } from './ahead.ts';
import { feedCopies } from './feed.ts';
import { R } from '../page/core.ts';
import { createShowList } from './list.ts';
import { createShowsView } from './view.ts';

const DRAW_MS = 2000;

const list = createShowList({
  send: m => R.sendChange(m),
  now: () => R.sNow(),
  changed(all) {
    R.SHOWS = [...all];
    if (all.length) R.fresh = false;
    render();
    void refresh();
    R.renderInfo();
  }
});
export const view = createShowsView(list);

let fedN = 0;
async function refresh() {
  if (!R.A) return;
  fedN = feedN();
  await lookUp(list.get());
  render();
  feedCopies();
}
export function render(): void {
  const { length } = list.get();
  if (feedN() !== fedN) void refresh();
  const text = length ? `Shows (${length})` : 'Shows',
    button = el('wp-showsbtn');
  if (button.textContent !== text) button.textContent = text;
  view.draw();
}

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

export const acts = {
  play(id: string) {
    const now = list.of(id),
      item = now?.movie ?? now?.next;
    if (!now || !item) return;
    R.closeSettings();
    R.startItem(item, !now.movie);
  },
  moveUp(id: string) {
    if (!list.moveUp(id)) return;
    const all = list.get(),
      at = all.findIndex(x => x === list.of(id));
    view.say(`${nameOf(id)} is number ${at + 1} of ${all.length}`);
  },
  takeOff(id: string) {
    if (list.takeOff(id)) view.say(nameOf(id) + ' is off the list');
  },
  async add(it: Item) {
    if (await add(it.Id, it.Type === 'Movie')) view.say(`${it.Name} is on the list`);
  },
  copies: () => window.__wpLocalCopy?.open()
};
export type ShowsActs = Readonly<typeof acts>;

export const parts = {
  onShows: list.came,
  renderShows: render,
  showOf: list.of,
  advanceShow: (series: string, episode: string, by: number) => void advanceShow(series, episode, by),
  async addToList(id: string, movie: boolean, next?: string | null) {
    if (await add(id, movie, next)) R.openSettings('shows');
  }
};

export function follow(): void {
  let up = false;
  window.addEventListener('wp-settings', ({ detail }) => {
    const now = detail.open && detail.part === 'shows';
    if (now === up) return;
    up = now;
    view.show(up);
    if (up) void refresh();
  });
  setInterval(() => {
    if (up) render();
  }, DRAW_MS);
}
