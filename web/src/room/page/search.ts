// "Play something…": the search in the room's bar.
import { readItems } from '../../shared/jellyfin.ts';
import type { Item } from '../../shared/jellyfin.ts';
import { R } from './core.ts';
import { el, input } from '../dom.ts';
import { jf } from './jellyfin.ts';
import { itemTitle } from '../words.ts';

const WAIT_MS = 250;

export function wireSearch(): void {
  const search = input('wp-search'),
    results = el('wp-results');
  let timer: number | undefined,
    asked = 0; // (bumped per request, pick, or clear: a slower older answer never paints over a newer one)
  search.addEventListener('input', () => {
    clearTimeout(timer);
    const term = search.value.trim();
    if (term.length < 2) {
      asked++;
      results.hidden = true;
      return;
    }
    timer = setTimeout(() => {
      const mine = ++asked;
      jf(
        '/Items?userId=' +
          R.A?.user +
          '&searchTerm=' +
          encodeURIComponent(term) +
          '&IncludeItemTypes=Series,Movie,Episode&Recursive=true&Limit=12' +
          '&Fields=ProductionYear'
      )
        .then(r => {
          if (mine !== asked || search.value.trim() !== term) return;
          const found = readItems(r)?.Items ?? [];
          results.innerHTML = '';
          for (const it of found) results.appendChild(row(it, picked));
          results.hidden = !found.length;
        })
        .catch(() => {});
    }, WAIT_MS);
  });
  /** One of them: `does` it, and the list is done. */
  const picked = (does: () => void) => (): void => {
    asked++;
    results.hidden = true;
    search.value = '';
    does();
  };
}

type Picked = (does: () => void) => () => void;
function row(it: Item, picked: Picked): HTMLElement {
  const box = document.createElement('div'),
    show = it.Type === 'Series';
  box.className = 'wp-res';
  const play = button(
    it.Type === 'Episode' ? itemTitle(it) : it.Name + (show ? ' (show)' : ''),
    show ? 'Play its Next Up episode for the room' : 'Play it for the room',
    picked(() => R.startItem(it.Id, show))
  );
  const year = document.createElement('small');
  year.textContent = it.ProductionYear ? '  ' + it.ProductionYear : '';
  play.appendChild(year);
  box.appendChild(play);
  const add = (text: string, title: string, does: () => void): void => {
    const b = button(text, title, picked(does));
    b.className = 'wp-add';
    box.appendChild(b);
  };
  // a movie goes on the room's list too: everyone downloads its start ahead, in pieces (or all of it)
  if (it.Type === 'Movie')
    add(
      '+ Movie',
      "Add to the room's list: every browser downloads the start of it ahead, as much as its storage allows",
      () => R.addToList(it.Id, true)
    );
  // a show (or an episode: the show, starting there) goes on the room's list
  const { SeriesId } = it;
  if (show)
    add('+ Show', "Add to the room's shows (from your Next Up); everyone downloads the next episodes", () =>
      R.addToList(it.Id, false, null)
    );
  else if (it.Type === 'Episode' && SeriesId)
    add('+ Show', "Add this show to the room's shows, starting at this episode", () =>
      R.addToList(SeriesId, false, it.Id)
    );
  return box;
}
function button(text: string, title: string, does: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', does);
  return b;
}
