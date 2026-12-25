// The sticker tray (the dock's Stickers button): what a cell of it makes, dragged onto the picture or stuck in its middle.
import type { Emoticon, GifView, Picked } from '../overlay/app.ts';
import { emoticonList } from '../overlay/emoticons.ts';
import type { What } from './board.ts';
import { dropLostDrag, startStickDrag } from './drag.ts';
import { dropSticker } from './drop.ts';
import { O, state } from './from-overlay.ts';
import { K } from './state.ts';

/** The tray, made at its first need. */
interface Tray {
  el: HTMLElement;
  search: HTMLInputElement;
  scroll: HTMLElement;
  gifs: GifView; // the GIF search in it
}
let tray: Tray | null = null;

const dockButton = (): Element | null => state.dock?.querySelector('[data-wp="stickbtn"]') ?? null;

function ensureTray(): Tray {
  if (tray) return tray;
  const el = document.createElement('div'),
    bar = document.createElement('div'),
    search = document.createElement('input'),
    hint = document.createElement('div'),
    scroll = document.createElement('div');
  el.className = 'wp-stktray wp-dark';
  el.style.display = 'none';
  bar.className = 'wp-emote-bar';
  search.type = 'search';
  search.className = 'wp-emote-search';
  search.setAttribute('data-wp', 'stksearch');
  search.placeholder = 'Search GIFs and emotes';
  search.setAttribute('aria-label', 'Search GIFs and emotes');
  bar.appendChild(search);
  hint.className = 'wp-stk-hint';
  hint.textContent = 'Drag onto the movie · scroll or +/− to resize';
  scroll.className = 'wp-emote-scroll';
  scroll.setAttribute('data-wp', 'stkscroll');
  el.append(bar, hint, scroll);
  O.contain(el, '.wp-emote-scroll');
  tray = { el, search, scroll, gifs: O.gifSearchInto(el, trayButtons) };
  K.gifView = tray.gifs;
  search.addEventListener(
    'input',
    O.debounced(() => renderTray(search.value), O.SEARCH_DEBOUNCE_MS)
  );
  el.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') toggleTray(false);
  });
  document.body.appendChild(el);
  state.tray = el;
  document.addEventListener('mousedown', function (e) {
    const at = e.target instanceof Node ? e.target : null;
    if (el.style.display !== 'none' && !state.stkDrag && !el.contains(at) && !dockButton()?.contains(at))
      toggleTray(false);
  });
  return tray;
}
export function toggleTray(force?: boolean): void {
  const { el, search, gifs } = ensureTray(),
    open = force ?? el.style.display === 'none',
    b = dockButton();
  el.style.display = open ? '' : 'none';
  b?.setAttribute('aria-expanded', open ? 'true' : 'false');
  b?.classList.toggle('wp-cb--on', open);
  if (open) {
    O.toggleCallMenu(false);
    search.value = '';
    renderTray('');
    placeTray();
    if (!gifs.focus()) search.focus();
  }
  O.renderDockLook();
}
export function placeTray(): void {
  const s = state.tray,
    d = state.dock;
  if (!s || !d || s.style.display === 'none') return;
  const r = d.getBoundingClientRect(),
    M = O.FLOAT_MARGIN,
    G = 8,
    vw = window.innerWidth,
    vh = window.innerHeight,
    w = s.offsetWidth,
    h = s.offsetHeight,
    above = r.top - G - M >= h,
    below = vh - r.bottom - G - M >= h;
  let left: number, top: number;
  if (above || below) {
    left = Math.min(vw - w - M, Math.max(M, r.right - w));
    top = above && (r.top > vh / 2 || !below) ? r.top - h - G : r.bottom + G;
  } else {
    left = r.left + r.width / 2 > vw / 2 ? r.left - w - G : r.right + G;
    left = Math.min(vw - w - M, Math.max(M, left));
    top = Math.min(vh - h - M, Math.max(M, r.bottom - h));
  }
  s.style.left = left + 'px';
  s.style.top = top + 'px';
}

/** A cell but for the GIFs and the grid of all emotes. name: what goes on the wire. */
interface TrayItem {
  name: string;
  title: string;
  url?: string; // none: a glyph, its name
  srcset?: string;
}
interface TraySection {
  head: string;
  items: TrayItem[];
}
/** What is above the grid of all emotes. Nothing is there twice. */
function traySections(q: string): TraySection[] {
  const seen = new Set<string>(),
    once = (items: TrayItem[]): TrayItem[] => items.filter(it => !seen.has(it.name) && seen.add(it.name)),
    glyph = (c: string): TrayItem => ({ name: c, title: c }),
    recent = state.recentEmotes.flatMap((name): TrayItem[] => {
      const e = O.plainEmote(name);
      if (e) return [{ name, title: name, url: e.url, srcset: e.srcset }];
      return state.reactionSet.includes(name) ? [glyph(name)] : [];
    }),
    icon = (e: Emoticon): TrayItem => ({ name: e.char, title: e.name + ' · ' + e.label });
  return [
    { head: 'Recent', items: q ? [] : once(recent) },
    { head: 'Reactions', items: q ? [] : once(state.reactionSet.map(glyph)) },
    { head: 'Emoticons', items: once(emoticonList(q, 0).map(icon)) }
  ].filter(sec => sec.items.length);
}
// the sticker a cell of the grids makes
function cellSticker(hit: Picked): What {
  const g = hit.el._wpGif;
  return g && 'kind' in g ? { gif: g } : { e: hit.name ?? '' };
}
function stickByKey(e: KeyboardEvent, what: What): void {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  dropSticker(what, 0.5, 0.5, 1, null);
}
function trayButtons(grid: HTMLElement): void {
  grid.addEventListener('pointerdown', function (e) {
    const hit = O.pickedName(e, grid);
    if (hit) startStickDrag(e, cellSticker(hit), hit.el);
  });
  grid.addEventListener('keydown', function (e) {
    const hit = O.pickedName(e, grid);
    if (hit) stickByKey(e, cellSticker(hit));
  });
  for (const img of grid.querySelectorAll('img')) img.draggable = false;
}
// The room's GIFs and the viewer's own, above the rest
export function trayGifs(): { el: HTMLElement; n: number } {
  const sets = O.gifSets('tray', ensureTray().search.value, trayButtons);
  dropLostDrag();
  return sets;
}
function mkCell(it: TrayItem): HTMLElement {
  const b = document.createElement('button'),
    what = { e: it.name };
  b.type = 'button';
  b.className = 'wp-emote-pick';
  b.title = it.title;
  if (it.url) {
    const img = document.createElement('img');
    img.className = 'wp-emote';
    img.src = it.url;
    img.alt = it.name;
    img.loading = 'lazy';
    if (it.srcset) img.srcset = it.srcset;
    img.draggable = false;
    b.appendChild(img);
  } else {
    const sp = document.createElement('span');
    sp.className = 'wp-emoji';
    sp.textContent = it.name;
    b.appendChild(sp);
  }
  b.addEventListener('pointerdown', e => startStickDrag(e, what, b));
  b.addEventListener('keydown', e => stickByKey(e, what));
  return b;
}
function renderTray(q: string): void {
  const { scroll } = ensureTray(),
    secs = traySections(q),
    all = O.allGrid('tray', trayButtons),
    nAll = O.filterAll(all, q),
    gifs = trayGifs();
  scroll.replaceChildren(gifs.el);
  if (!secs.length && !nAll && !gifs.n) {
    const e = document.createElement('div');
    e.className = 'wp-emote-empty';
    e.textContent = q ? 'No emotes match “' + q + '”' : 'No emotes loaded';
    scroll.appendChild(e);
    return;
  }
  for (const { head, items } of secs) {
    const grid = document.createElement('div');
    grid.className = 'wp-emote-grid';
    grid.append(...items.map(mkCell));
    scroll.append(O.mkEmoteHead(head), grid);
  }
  if (!nAll) return;
  if (!q || gifs.n) scroll.appendChild(O.mkEmoteHead('All emotes'));
  scroll.appendChild(all.grid);
}
