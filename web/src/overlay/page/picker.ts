import { host } from '../../room/host.ts';
import type { Emoticon, NamedEmote, PickGif } from '../app.ts';
import { filterEmotes } from '../emotes.ts';
import { emoticonList } from '../emoticons.ts';
import { gifPath } from '../gifs.ts';
import { chat, show } from './chat.ts';
import { sendGif } from './compose.ts';
import { O, state } from './core.ts';
import { find, get, input, isElement, typed } from './find.ts';
import { SEARCH_DEBOUNCE_MS, allGrid, debounced, filterAll, gifSets, mkEmoteHead, pickedName } from './grids.ts';
import { insertText } from './input.ts';
import { noteRecent, plainEmote } from './recent.ts';
import { hideAc } from './suggest.ts';

/** The picker, in its place in the form (form.tsx), which is opened by chat.picker. p: the panel. */
export function fillPicker(p: HTMLElement): void {
  const node = get(p, 'emotepicker');
  node.innerHTML =
    '<div class="wp-emote-bar"><input class="wp-emote-search" data-wp="emotesearch" autocomplete="off" aria-label="Search GIFs and emotes" placeholder="Search GIFs and emotes…"/></div>' +
    '<div class="wp-emote-scroll" data-wp="emotescroll"></div><div data-wp="gifform"></div>';
  const search = input(p, 'emotesearch');
  search.addEventListener(
    'input',
    debounced(() => renderEmoteGrid(p, search.value), SEARCH_DEBOUNCE_MS)
  );
  search.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229) return; // the IME's Enter (see the box's)
    if (e.key === 'Enter') {
      e.preventDefault();
      pickFirst(p, search.value);
    } else if (e.key === 'Escape') {
      togglePicker(p);
      typed(p).focus();
    }
  });
  state.gifView = O.gifSearchInto(node, function (grid) {
    grid.addEventListener('click', function (e) {
      const hit = pickedName(e, grid);
      if (hit?.el._wpGif) pickGif(hit.el._wpGif);
    });
  });
  document.addEventListener('mousedown', function (e) {
    const at = isElement(e.target) ? e.target : null;
    if (chat.get().picker && !node.contains(at) && !get(p, 'emotebtn').contains(at)) show({ picker: false });
  });
}
// Enter follows the grid's own order (GIFs, then Emoticons, then All emotes), so it always
// takes the item the user can see first. Nothing typed: no GIF, which would be sent at once.
function pickFirst(p: HTMLElement, q: string): void {
  const lq = q.toLowerCase(),
    gifs: PickGif[] = lq ? [...state.gifs, ...state.myGifs] : [],
    gif = gifs.find(g => gifPath(g) && g.name.toLowerCase().includes(lq));
  if (gif) return pickGif(gif);
  const tic = emoticonList(q, 1)[0],
    first = tic || filterEmotes(state.emoteMap, q)[0];
  if (!first) return;
  if (tic) insertText(tic.name + ' ');
  else insertEmote(first.name);
  togglePicker(p);
}
function pickGif(g: PickGif): void {
  sendGif(g);
  state.gifView?.hide();
}
function insertEmote(name: string): void {
  noteRecent(name);
  insertText(name + ' ');
}
function mkEmoteSection(items: NamedEmote[]): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'wp-emote-grid';
  items.forEach(function (e) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'wp-emote-pick';
    b.title = e.name;
    const img = document.createElement('img');
    img.className = 'wp-emote';
    img.src = e.url;
    img.alt = e.name;
    img.loading = 'lazy'; // a large 7TV set is hundreds of requests otherwise
    if (e.srcset) img.srcset = e.srcset;
    b.appendChild(img);
    b.addEventListener('click', function (ev) {
      ev.stopPropagation();
      insertEmote(e.name); // no re-render: the grid must not reshuffle under the cursor
    });
    grid.appendChild(b);
  });
  return grid;
}
// Emoticons are text, not images, so they get their own section builder — and they must
// NOT go through insertEmote(), whose noteRecent() feeds a "Recent" row that only knows
// how to look names up in the emote map.
function mkEmoticonSection(items: Emoticon[]): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'wp-emote-grid';
  items.forEach(function (e) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'wp-emote-pick';
    b.title = e.name + ' · ' + e.label;
    const sp = document.createElement('span');
    sp.className = 'wp-emoji';
    sp.textContent = e.char; // textContent — XSS-safe
    b.appendChild(sp);
    b.addEventListener('click', function (ev) {
      ev.stopPropagation();
      insertText(e.name + ' ');
    });
    grid.appendChild(b);
  });
  return grid;
}
// The picker's: a click sends the GIF, and the last tile adds one (host().gifForm, room-gifs.js).
export function pickerGifs(q: string): { el: HTMLElement; n: number } {
  const sets = gifSets('picker', q, pickerButtons, !q);
  for (const add of sets.el.querySelectorAll<HTMLElement>('.wp-gif-add')) add.style.display = q ? 'none' : '';
  return sets;
}
function pickerButtons(grid: HTMLElement, mine: boolean): void {
  grid.addEventListener('click', function (ev) {
    const hit = pickedName(ev, grid);
    if (!hit || !state.panel) return;
    ev.stopPropagation();
    if (hit.el._wpGif) pickGif(hit.el._wpGif);
    else openGifForm(state.panel, mine);
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'wp-emote-pick wp-gif-pick wp-gif-add';
  add.setAttribute('data-wp-icon', 'add_photo_alternate');
  add.textContent = 'Add a GIF';
  grid.appendChild(add);
}
// Adding one: the form takes the picker's place until it's saved or given up (a click elsewhere only hides
// both, and what was filled in stays).
function openGifForm(p: HTMLElement, mine: boolean): void {
  const picker = get(p, 'emotepicker'),
    box = get(p, 'gifform');
  picker.classList.add('wp-emote-picker--form');
  host().gifForm(box, mine, function () {
    picker.classList.remove('wp-emote-picker--form');
    box.textContent = '';
    if (chat.get().picker) input(p, 'emotesearch').focus();
  });
}
function renderEmoteGrid(panel: HTMLElement, q: string): void {
  const scroll = get(panel, 'emotescroll');
  scroll.innerHTML = '';
  const cache = allGrid('picker', function (grid) {
    grid.addEventListener('click', function (ev) {
      const hit = pickedName(ev, grid);
      if (!hit?.name) return;
      ev.stopPropagation();
      insertEmote(hit.name); // no re-render: the grid must not reshuffle under the cursor
    });
  });
  const nAll = filterAll(cache, q);
  const ticons = emoticonList(q, 0);
  const gifs = pickerGifs(q);
  scroll.appendChild(gifs.el);
  let headed = !q || gifs.n > 0; // any section printed above "All emotes"
  if (!q) {
    // "Recent" only on the unfiltered view
    const recent: NamedEmote[] = [];
    state.recentEmotes.forEach(function (n) {
      const e = plainEmote(n);
      if (e) recent.push({ name: n, url: e.url, srcset: e.srcset });
    });
    if (recent.length) {
      scroll.appendChild(mkEmoteHead('Recent'));
      scroll.appendChild(mkEmoteSection(recent));
      headed = true;
    }
  }
  if (ticons.length) {
    scroll.appendChild(mkEmoteHead('Emoticons'));
    scroll.appendChild(mkEmoticonSection(ticons));
    headed = true;
  }
  if (!nAll) {
    // Only when the whole panel would otherwise be blank — "No emotes loaded" printed
    // under a full emoticon grid reads as a contradiction.
    if (!ticons.length && !gifs.n) {
      const empty = document.createElement('div');
      empty.className = 'wp-emote-empty';
      empty.textContent = q ? 'No emotes match “' + q + '”' : 'No emotes loaded';
      scroll.appendChild(empty);
    }
    return;
  }
  if (headed) scroll.appendChild(mkEmoteHead('All emotes'));
  scroll.appendChild(cache.grid);
}
export function togglePicker(panel: HTMLElement): void {
  if (chat.get().picker) return show({ picker: false });
  hideAc();
  show({ picker: true });
  const search = input(panel, 'emotesearch');
  search.value = '';
  renderEmoteGrid(panel, '');
  // (a GIF being added when it was closed is still there, and so is a search for one)
  if (!state.gifView?.focus()) (find(panel, 'gifform')?.querySelector('input') ?? search).focus();
}
