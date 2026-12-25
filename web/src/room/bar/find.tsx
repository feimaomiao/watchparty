// "Play something…": the search in the room's header.
import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import type { Item } from '../../shared/jellyfin.ts';
import { Button } from '../../ui/button.tsx';
import { Input } from '../../ui/input.tsx';
import { isIme } from '../../ui/keys.ts';
import { useStore } from '../../ui/use-store.ts';
import { walk } from '../../ui/walk.ts';
import { itemTitle } from '../words.ts';
import { R } from '../page/core.ts';

/** How an item goes on the room's list: a movie, a show from the viewer's Next Up, or the show of an episode from there. */
function addOf(it: Item) {
  const { Id, SeriesId } = it;
  switch (it.Type) {
    case 'Movie':
      return {
        text: '+ Movie',
        title: "Add to the room's list: every browser downloads the start of it ahead, as much as its storage allows",
        add: () => R.addToList(Id, true)
      };
    case 'Series':
      return {
        text: '+ Show',
        title: "Add to the room's shows (from your Next Up); everyone downloads the next episodes",
        add: () => R.addToList(Id, false, null)
      };
    case 'Episode':
      return SeriesId
        ? {
            text: '+ Show',
            title: "Add this show to the room's shows, starting at this episode",
            add: () => R.addToList(SeriesId, false, Id)
          }
        : null;
    case undefined:
  }
  return null;
}

/** `pick`: one of them was picked, and does this. */
function Found({ item, pick }: { item: Item; pick: (e: MouseEvent, does: () => void) => void }) {
  const show = item.Type === 'Series',
    add = addOf(item);
  return (
    <div className="wp-res flex items-center">
      <Button
        variant="ghost"
        title={show ? 'Play its Next Up episode for the room' : 'Play it for the room'}
        className="block flex-1 rounded-none border-0 px-2.5 py-2 text-left whitespace-normal hover:bg-elev-2 focus-visible:-outline-offset-2"
        onClick={e => pick(e, () => R.startItem(item.Id, show))}
      >
        {item.Type === 'Episode' ? itemTitle(item) : (item.Name ?? '') + (show ? ' (show)' : '')}
        {!!item.ProductionYear && <small className="text-dim"> {item.ProductionYear}</small>}
      </Button>
      {add && (
        <Button
          variant="ghost"
          title={add.title}
          className="wp-add rounded-none border-0 px-2.5 py-2 text-accent hover:bg-elev-2 focus-visible:-outline-offset-2"
          onClick={e => pick(e, add.add)}
        >
          {add.text}
        </Button>
      )}
    </div>
  );
}

export function Find() {
  const { search } = R,
    term = useStore(search.store, s => s.term),
    found = useStore(search.store, s => s.found);
  const field = useRef<HTMLInputElement>(null),
    box = useRef<HTMLDivElement>(null),
    up = !!found.length;
  // a press beside them shuts the results, and is one
  useEffect(() => {
    if (!up) return;
    const press = (e: PointerEvent) => {
      if (e.target instanceof Node && !box.current?.contains(e.target)) search.clear();
    };
    document.addEventListener('pointerdown', press, true);
    return () => document.removeEventListener('pointerdown', press, true);
  }, [up, search]);

  function pick(e: MouseEvent, does: () => void) {
    search.clear();
    if (!e.detail) field.current?.focus(); // (by keyboard: the button had the focus, and goes)
    does();
  }
  function keys(e: KeyboardEvent<HTMLElement>) {
    if (e.key === 'Escape' && up && !isIme(e)) {
      search.clear();
      field.current?.focus();
    } else walk(e, 'input, button');
    if (e.target !== field.current) e.stopPropagation(); // (Space presses the button, not the player's)
  }
  return (
    <div ref={box} onKeyDown={keys}>
      <Input
        ref={field}
        id="wp-search"
        type="search"
        placeholder="Play something…"
        aria-label="Play something: search Jellyfin"
        autoComplete="off"
        value={term}
        onChange={e => search.type(e.target.value)}
      />
      <div
        id="wp-results"
        hidden={!up}
        className="absolute top-[110%] right-0 z-(--wp-z-pop) max-h-[60vh] w-85 overflow-auto rounded-lg border border-solid border-line bg-elev shadow-pop max-[700px]:inset-x-2 max-[700px]:w-auto"
      >
        {found.map(item => (
          <Found key={item.Id} item={item} pick={pick} />
        ))}
      </div>
    </div>
  );
}
