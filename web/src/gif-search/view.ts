// The search as it is drawn, in the emote picker or the sticker tray: a view that takes the place of the rest of it.
import type { GifView } from '../overlay/app.ts';
import type { Found } from './klipy.ts';
import { sayOf, type GifSearch } from './search.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
}
function button(cls: string, icon: string, name: string): HTMLButtonElement {
  const b = el('button', cls);
  b.type = 'button';
  if (icon) b.setAttribute('data-wp-icon', icon);
  if (name) {
    b.title = name;
    b.setAttribute('aria-label', name);
  }
  return b;
}
function cell({ gif, small }: Found): HTMLElement {
  const b = button('wp-emote-pick wp-gif-pick', '', ''),
    img = el('img', 'wp-emote');
  b.title = gif.name;
  b._wpGif = gif;
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.draggable = false;
  img.alt = gif.name;
  img.src = small.url;
  b.appendChild(img);
  return b;
}

/**
 * Puts the search into `box`: a button in its .wp-emote-bar, there while the server has the search, and the view, which
 * hides the rest of the box while it is up. wire(grid): what a GIF picked in it does there. drawn: hears that it was
 * drawn again, so that cells may be gone.
 */
export function gifSearchInto(
  gifs: GifSearch,
  box: HTMLElement,
  wire: (grid: HTMLElement) => void,
  drawn: () => void
): GifView {
  const bar = box.querySelector('.wp-emote-bar'),
    theirs = bar?.querySelector('input'); // what searches the list here
  if (!bar || !theirs) throw new Error('No search box to put the GIF search beside');
  const open = button('wp-gs-btn', 'search', ''),
    view = el('div', 'wp-gs'),
    head = el('div', 'wp-emote-bar'),
    back = button('wp-gs-btn', 'arrow_back', 'Back'),
    words = el('input', 'wp-emote-search'),
    go = button('wp-gs-btn', 'search', 'Search'),
    scroll = el('div', 'wp-emote-scroll'),
    grid = el('div', 'wp-emote-grid wp-gif-grid'),
    note = el('div', 'wp-gs-note'),
    more = button('wp-gs-btn wp-gs-more', '', '');
  let run: number | null = null, // the search whose GIFs the grid has
    up = false;
  open.textContent = 'More GIFs';
  open.title = 'Search KLIPY for a GIF';
  open.hidden = true;
  view.setAttribute('role', 'group');
  view.setAttribute('aria-label', 'GIF search');
  words.type = 'search';
  words.maxLength = 100;
  words.autocomplete = 'off';
  words.placeholder = 'Search KLIPY'; // (KLIPY's rules ask for these words)
  words.setAttribute('aria-label', 'Search KLIPY');
  words.setAttribute('enterkeyhint', 'search');
  scroll.setAttribute('data-wp', 'gsscroll');
  note.setAttribute('role', 'status');
  more.textContent = 'More';
  head.append(back, words, go);
  scroll.append(grid, note, more);
  view.append(head, scroll);
  bar.appendChild(open);
  box.appendChild(view);
  wire(grid);

  function show(on: boolean): void {
    up = on;
    box.classList.toggle('wp-gs-on', on);
    if (on) draw();
  }
  function leave(): void {
    show(false);
    theirs?.focus();
  }
  function draw(): void {
    const now = gifs.store.get();
    open.hidden = !now.on;
    if (!up) return;
    if (!now.on && !box.offsetWidth) return show(false); // (out of sight: it is just not there any more)
    const inUse = grid.contains(document.activeElement),
      atMore = document.activeElement === more;
    if (run !== now.run) {
      run = now.run;
      grid.textContent = '';
      scroll.scrollTop = 0;
      if (inUse) words.focus();
    }
    const had = grid.children.length;
    grid.append(...now.items.slice(had).map(cell));
    note.textContent = sayOf(now);
    more.hidden = !now.more;
    const first = grid.children[had];
    if (atMore && more.hidden) (first instanceof HTMLElement ? first : words).focus();
  }
  open.addEventListener('click', () => {
    words.value = theirs.value || gifs.store.get().q; // (what the list here didn't have)
    show(true);
    words.focus();
    words.select();
  });
  back.addEventListener('click', leave);
  go.addEventListener('click', () => gifs.search(words.value));
  more.addEventListener('click', () => gifs.next());
  view.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return; // the IME's own Enter / Escape
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // (one step back: the picker or the tray stays)
      leave();
    } else if (e.key === 'Enter' && e.target === words) {
      e.preventDefault();
      gifs.search(words.value);
    }
  });
  gifs.store.subscribe(() => {
    draw();
    drawn();
  });
  draw();
  return {
    hide: () => show(false),
    focus() {
      if (up) words.focus();
      return up;
    }
  };
}
