// The search that adds a show or a movie to a list.
import { cn } from 'cn';
import { useRef, type KeyboardEvent, type RefObject } from 'react';
import type { Item } from '../shared/jellyfin.ts';
import { Found } from '../ui/found.tsx';
import { Input } from '../ui/input.tsx';
import { isIme } from '../ui/keys.ts';
import { useStore } from '../ui/use-store.ts';
import type { Search } from './search.ts';
import { resultText } from './words.ts';

const whatItDoes = (item: Item) =>
  item.Type === 'Movie'
    ? 'Add it: everyone downloads it ahead, in parts or whole'
    : 'Add it, starting at your Jellyfin Next Up';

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
  const { term, found, none: nothing } = useStore(search.store, s => s);
  const own = useRef<HTMLInputElement>(null),
    field = given ?? own;
  // Escape empties it, and what it is in stays (not every browser empties one by itself)
  function keys(e: KeyboardEvent<HTMLElement>) {
    if (isIme(e)) return e.stopPropagation(); // (an input method has the arrows and Enter to itself)
    if (e.key !== 'Escape' || !term) return;
    search.clear();
    e.preventDefault();
    e.stopPropagation();
  }
  return (
    <div data-slot="search" className={cn('wp-ed-find relative', float ? 'my-2.5' : 'my-4')} onKeyDownCapture={keys}>
      <Found
        term={term}
        onType={search.type}
        items={found}
        keyOf={item => item.Id}
        label="Found in Jellyfin"
        itemText={resultText}
        itemTitle={whatItDoes}
        onPick={item => {
          search.clear();
          field.current?.focus(); // (a finger or a mouse may have come from elsewhere)
          onPick(item);
        }}
        className={cn(
          'wp-ed-res rounded-lg border border-solid border-line bg-elev',
          float
            ? 'absolute top-[105%] right-0 left-0 z-(--wp-z-pop) max-h-[40vh] overflow-auto shadow-pop'
            : 'mt-1.5 overflow-hidden'
        )}
        field={
          <Input
            ref={field}
            type="search"
            placeholder="Add a show or a movie…"
            autoComplete="off"
            aria-label="Add a show or a movie: search Jellyfin"
            className={float ? undefined : 'px-2.5 py-2'}
          />
        }
      >
        {nothing && none && (
          <p aria-hidden className="m-0 px-2.5 py-2 text-sm text-dim">
            {none}
          </p>
        )}
      </Found>
      <p role="status" className="sr-only">
        {nothing && none}
      </p>
    </div>
  );
}
