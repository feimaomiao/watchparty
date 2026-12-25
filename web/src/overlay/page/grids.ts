import { filterEmotes } from '../emotes.ts';
import { gifPath } from '../gifs.ts';
import type { EmoteGrid, PickGif, PickItem, Picked } from '../app.ts';
import { BASE, state } from './core.ts';
import type { GifGrid } from './core.ts';
import { within } from './find.ts';

export function mkEmoteHead(label: string): HTMLElement {
  const h = document.createElement('div');
  h.className = 'wp-emote-head';
  h.textContent = label;
  return h;
}
// The "All emotes" grid (~1500 buttons) is built once per emote map and filtered in place:
// rebuilt on every open and keystroke, it was the picker's whole cost. One delegated listener.
// filterAll(cache, q) -> how many are shown.
export function allGrid(place: string, build: (grid: HTMLElement) => void): EmoteGrid {
  const map = state.emoteMap,
    c = state.allGrids.get(place);
  if (c?.map === map) return c;
  const grid = document.createElement('div'),
    items: PickItem[] = [];
  grid.className = 'wp-emote-grid';
  filterEmotes(map, '').forEach(function (e) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'wp-emote-pick';
    b.title = e.name;
    b.setAttribute('data-name', e.name);
    const img = document.createElement('img');
    img.className = 'wp-emote';
    img.src = e.url;
    img.alt = e.name;
    img.loading = 'lazy'; // a large 7TV set is hundreds of requests otherwise
    if (e.srcset) img.srcset = e.srcset;
    b.appendChild(img);
    grid.appendChild(b);
    items.push({ lower: e.name.toLowerCase(), el: b, shown: true });
  });
  build(grid);
  const made = { map, grid, items };
  state.allGrids.set(place, made);
  return made;
}
// The room's GIFs and then the viewer's own, the first sections of the picker and of the sticker tray:
// {el, grid, items}, one per place and set, made once (build(grid) adds what is that place's own). Its cells
// stay the same elements as the list changes, which it can do while one is dragged or has the focus.
type BuildGifs = (grid: HTMLElement, mine: boolean) => void;
function gifGrid(place: string, mine: boolean, build: BuildGifs): GifGrid {
  const key = place + (mine ? '-mine' : ''),
    list: PickGif[] = mine ? state.myGifs : state.gifs;
  let c = state.gifGrids.get(key);
  if (!c) {
    c = { el: document.createElement('div'), grid: document.createElement('div'), items: [], list: null };
    state.gifGrids.set(key, c);
    c.el.className = 'wp-gifs';
    c.grid.className = 'wp-emote-grid wp-gif-grid';
    c.el.appendChild(mkEmoteHead(mine ? 'Your GIFs' : "This room's GIFs"));
    c.el.appendChild(c.grid);
    build(c.grid, mine);
  }
  if (c.list === list) return c;
  c.list = list;
  const grid = c.grid,
    had = new Map(c.items.map(it => [it.id, it]));
  c.items = list
    .filter(g => gifPath(g))
    .map(function (g) {
      const it = had.get(g.id) ?? { id: g.id, lower: g.name.toLowerCase(), el: mkGifPick(g), shown: true };
      had.delete(g.id);
      return it;
    });
  for (const gone of had.values()) gone.el.remove();
  c.items.forEach(function (it, i) {
    const at = grid.children[i] ?? null;
    if (at !== it.el) grid.insertBefore(it.el, at);
  });
  return c;
}
function mkGifPick(g: PickGif): HTMLElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'wp-emote-pick wp-gif-pick';
  b.title = g.name;
  b.setAttribute('data-name', g.name);
  b._wpGif = g;
  const img = document.createElement('img');
  img.className = 'wp-emote';
  img.loading = 'lazy'; // (up to 8 MB each)
  img.draggable = false;
  img.alt = g.name;
  img.src = BASE + gifPath(g);
  b.appendChild(img);
  return b;
}
// Both for one place, as `q` leaves them: {el, n: how many}. all: a set with none is shown too.
export function gifSets(place: string, q: string, build: BuildGifs, all?: boolean): { el: HTMLElement; n: number } {
  const el = state.gifSets.get(place) ?? document.createElement('div');
  state.gifSets.set(place, el);
  let n = 0;
  for (const mine of [false, true]) {
    const c = gifGrid(place, mine, build),
      some = filterAll(c, q);
    c.el.style.display = some || all ? '' : 'none';
    if (c.el.parentNode !== el) el.appendChild(c.el);
    n += some;
  }
  return { el, n };
}
export function filterAll(c: { items: PickItem[] }, q: string | null | undefined): number {
  const lq = (q ?? '').toLowerCase();
  let n = 0;
  for (const it of c.items) {
    const on = it.lower.includes(lq);
    if (on !== it.shown) {
      it.shown = on;
      it.el.style.display = on ? '' : 'none';
    }
    if (on) n++;
  }
  return n;
}
export function pickedName(e: Event, root: HTMLElement): Picked | null {
  const b = within(e, '.wp-emote-pick');
  return b && root.contains(b) ? { el: b, name: b.getAttribute('data-name') } : null;
}
// typing in a search box: one render once the typing pauses, not one per key
export function debounced<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let t: number | undefined;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
export const SEARCH_DEBOUNCE_MS = 80;
