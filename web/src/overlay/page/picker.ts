import { host } from '../../room/host.ts';
import type { Emoticon, NamedEmote, PickGif } from '../app.ts';
import { emoticonList } from '../emoticons.ts';
import { gifAsk } from '../gifs.ts';
import { sendMsg } from './compose.ts';
import { state } from './core.ts';
import { find, get, input, typed } from './find.ts';
import { allGrid, filterAll, gifSets, mkEmoteHead, pickedName } from './grids.ts';
import { autoGrow, insertAtCursor } from './input.ts';
import { addSystemLine } from './lines.ts';
import { noteRecent, plainEmote } from './recent.ts';
import { hideAc } from './suggest.ts';

export function insertEmote(ta: HTMLTextAreaElement, name: string): void {
  noteRecent(name);
  insertAtCursor(ta, name + ' ');
  ta.focus();
  autoGrow(ta);
}
function mkEmoteSection(items: NamedEmote[], ta: HTMLTextAreaElement): HTMLElement {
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
      insertEmote(ta, e.name); // no re-render: the grid must not reshuffle under the cursor
    });
    grid.appendChild(b);
  });
  return grid;
}
// Emoticons are text, not images, so they get their own section builder — and they must
// NOT go through insertEmote(), whose noteRecent() feeds a "Recent" row that only knows
// how to look names up in the emote map.
function mkEmoticonSection(items: Emoticon[], ta: HTMLTextAreaElement): HTMLElement {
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
      insertAtCursor(ta, e.name + ' ');
      ta.focus();
      autoGrow(ta);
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
    if (hit.el._wpGif) sendGif(state.panel, hit.el._wpGif);
    else openGifForm(state.panel, mine);
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'wp-emote-pick wp-gif-pick wp-gif-add';
  add.setAttribute('data-wp-icon', 'add_photo_alternate');
  add.textContent = 'Add a GIF';
  grid.appendChild(add);
}
export function sendGif(p: HTMLElement, g: PickGif): void {
  if (!sendMsg('kind' in g ? { gif: gifAsk(g) } : { text: g.name }))
    addSystemLine(p, '— not connected; GIF not sent —');
  closePicker(p);
  state.gifView?.hide();
  typed(p).focus(); // (what was typed is still there)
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
    if (picker.style.display !== 'none') input(p, 'emotesearch').focus();
  });
}
export function renderEmoteGrid(panel: HTMLElement, q: string): void {
  const scroll = get(panel, 'emotescroll');
  scroll.innerHTML = '';
  const ta = typed(panel);
  const cache = allGrid('picker', function (grid) {
    grid.addEventListener('click', function (ev) {
      const hit = pickedName(ev, grid);
      if (!hit?.name) return;
      ev.stopPropagation();
      insertEmote(typed(state.panel ?? panel), hit.name); // no re-render: the grid must not reshuffle under the cursor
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
      scroll.appendChild(mkEmoteSection(recent, ta));
      headed = true;
    }
  }
  if (ticons.length) {
    scroll.appendChild(mkEmoteHead('Emoticons'));
    scroll.appendChild(mkEmoticonSection(ticons, ta));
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
  const picker = get(panel, 'emotepicker');
  if (picker.style.display !== 'none') return closePicker(panel);
  picker.style.display = '';
  hideAc(panel);
  const search = input(panel, 'emotesearch');
  search.value = '';
  renderEmoteGrid(panel, '');
  // (a GIF being added when it was closed is still there, and so is a search for one)
  if (!state.gifView?.focus()) (find(panel, 'gifform')?.querySelector('input') ?? search).focus();
}
export function closePicker(panel: HTMLElement): void {
  get(panel, 'emotepicker').style.display = 'none';
}
