// The search that adds a show or a movie to a list.
import { cn } from 'cn';
import { useRef, type KeyboardEvent, type RefObject } from 'react';
import type { Item } from '../shared/jellyfin.ts';
import { Button } from '../ui/button.tsx';
import { Input } from '../ui/input.tsx';
import { isIme } from '../ui/keys.ts';
import { useStore } from '../ui/use-store.ts';
import { walk } from '../ui/walk.ts';
import type { Search } from './search.ts';
import { resultText } from './words.ts';

/** `float`: what it finds lies over what is below, instead of moving it down. `none`: what it says when that is nothing. */
export function SearchBox({
  search,
  field: given,
  onPick,
  float,
  none
}: {
  search: Search;
  /** Its text field, for one who moves the focus there. */
  field?: RefObject<HTMLInputElement | null>;
  onPick: (item: Item) => void;
  float?: boolean;
  none?: string;
}) {
  const term = useStore(search.store, s => s.term),
    found = useStore(search.store, s => s.found),
    nothing = useStore(search.store, s => s.none) && !!none;
  const own = useRef<HTMLInputElement>(null),
    field = given ?? own;
  function keys(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'Escape' || !term || isIme(e)) return walk(e, 'input, button'); // (and from the first back to the field)
    // empties it, and what it is in stays (not every browser empties one by itself)
    search.clear();
    field.current?.focus();
    e.preventDefault();
    e.stopPropagation();
  }
  return (
    <div data-slot="search" className={cn('wp-ed-find relative', float ? 'my-2.5' : 'my-4')} onKeyDown={keys}>
      <Input
        ref={field}
        type="search"
        placeholder="Add a show or a movie…"
        autoComplete="off"
        aria-label="Add a show or a movie: search Jellyfin"
        className={float ? undefined : 'px-2.5 py-2'}
        value={term}
        onChange={e => search.type(e.target.value)}
      />
      <div
        data-slot="search-found"
        hidden={!found.length && !nothing}
        className={cn(
          'wp-ed-res rounded-lg border border-solid border-line bg-elev',
          float
            ? 'absolute top-[105%] right-0 left-0 z-(--wp-z-pop) max-h-[40vh] overflow-auto shadow-pop'
            : 'mt-1.5 overflow-hidden'
        )}
      >
        {found.map(item => (
          <Button
            key={item.Id}
            variant="ghost"
            title={
              item.Type === 'Movie'
                ? 'Add it: everyone downloads it ahead, in parts or whole'
                : 'Add it, starting at your Jellyfin Next Up'
            }
            className="flex w-full justify-start rounded-none border-0 px-2.5 py-2 text-left whitespace-normal hover:bg-elev-2 focus-visible:-outline-offset-2"
            onClick={() => {
              search.clear();
              field.current?.focus(); // (the button had it, and goes)
              onPick(item);
            }}
          >
            {resultText(item)}
          </Button>
        ))}
        <p role="status" className="m-0 px-2.5 py-2 text-sm text-dim empty:hidden">
          {nothing && none}
        </p>
      </div>
    </div>
  );
}
