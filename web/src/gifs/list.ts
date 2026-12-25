import { el } from '../room/dom.ts';
import type { OwnGif } from '../shared/protocol.gen.ts';
import { gifForm } from './form.ts';
import { make } from './make.ts';
import { whyNot, type GifSet } from './sets.ts';

/**
 * Settings: a set's GIFs, and adding one. What it gives back draws the list as it is now; with none, as it was (who may
 * remove one can change on its own). Rows are kept as the list changes, and the form is never drawn again: either may
 * be in use.
 */
export function gifList<G extends OwnGif>(set: GifSet<G>): (now?: G[]) => void {
  interface Row {
    id: string;
    el: HTMLElement;
    x: HTMLButtonElement; // Remove
  }
  const list = make('div', ''),
    note = make('div', 'wp-set-note wp-set-warn'),
    add = make('div', 'wp-set-item'),
    say = make('span', 'wp-set-name', 'Add a GIF'),
    open = make('button', 'wp-set-btn', 'Choose a file…'),
    form = make('div', '');
  let gifs: G[] = [],
    drawn: Row[] = [];
  say.appendChild(make('small', '', set.help));
  add.append(say, open);
  el(set.box).append(make('h4', '', set.head), list, note, add, form);
  open.addEventListener('click', function () {
    add.hidden = true;
    gifForm(form, set, function (gif) {
      form.textContent = '';
      add.hidden = false;
      open.focus();
      if (gif) draw([...without(gif.id), gif]);
    });
  });
  // (an answer is drawn at once: the socket, where there is one, says the same)
  const without = (id: string): G[] => gifs.filter(g => g.id !== id);
  function mkRow(g: G): Row {
    const row = make('div', 'wp-set-item wp-gif-row'),
      img = document.createElement('img'),
      name = make('span', 'wp-set-name', g.name),
      under = set.under(g),
      x = make('button', 'wp-set-btn', 'Remove');
    img.alt = '';
    img.loading = 'lazy';
    img.src = set.src(g);
    if (under) name.appendChild(make('small', '', under));
    x.setAttribute('aria-label', 'Remove ' + g.name);
    x.addEventListener('click', function () {
      if (!window.confirm(set.sure(g))) return;
      x.disabled = true;
      note.textContent = '';
      set.remove(g).then(
        () => draw(without(g.id)),
        async e => {
          const text = await whyNot(e);
          x.disabled = false;
          note.textContent = text;
        }
      );
    });
    row.append(img, name, x);
    return { id: g.id, el: row, x };
  }
  function draw(now?: G[]): void {
    if (now) gifs = now;
    for (const d of drawn) if (!gifs.some(g => g.id === d.id)) d.el.remove();
    drawn = gifs.map(function (g, i) {
      const d = drawn.find(x => x.id === g.id) ?? mkRow(g),
        at = list.children[i] ?? null;
      if (at !== d.el) list.insertBefore(d.el, at);
      d.x.hidden = !set.may(g);
      return d;
    });
  }
  return draw;
}
