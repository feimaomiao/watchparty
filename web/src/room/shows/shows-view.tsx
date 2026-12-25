// Settings, Shows: a row per show or movie of the room's list, the search that adds one, who holds what of what is on,
// and Download now.
import { cn } from 'cn';
import { memo, useMemo, useRef, type FocusEvent } from 'react';
import type { Item } from '../../shared/jellyfin.ts';
import { EpisodePick, WholePick } from '../../shows/lists.tsx';
import { RowButton, RowHead } from '../../shows/row.tsx';
import { SearchBox } from '../../shows/search-box.tsx';
import { createSearch } from '../../shows/search.ts';
import { Button } from '../../ui/button.tsx';
import { RowList } from '../../ui/row-list.tsx';
import { useStore } from '../../ui/use-store.ts';
import type { Row, ShowsView } from './view.ts';

/** What a click does to the list. */
export interface ShowsActs {
  readonly play: (id: string) => void;
  readonly moveUp: (id: string) => void;
  readonly takeOff: (id: string) => void;
  readonly add: (item: Item) => void;
  readonly copies: () => void;
}

const LISTS = '[&_select]:h-8 [&_select]:text-sm max-[641px]:[&_select]:h-10',
  BUTTON = 'size-8 p-0 max-[641px]:size-10';

const ShowRow = memo(function ShowRow({ row, view, acts }: { row: Row; view: ShowsView; acts: ShowsActs }) {
  const { id, picker, says } = row,
    { name, movie, badges } = says;
  // (where the keyboard goes as a window loses it is still this row)
  const left = (e: FocusEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(document.activeElement)) view.held(null);
  };
  return (
    <div
      role="group"
      aria-label={name}
      onFocus={() => view.held(id)}
      onBlur={left}
      className={cn(
        'wp-show flex flex-col gap-2 border-0 border-b border-solid border-line py-3 outline-0',
        'focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent/60',
        LISTS
      )}
    >
      <RowHead name={name} className="gap-2 text-[15.5px]">
        <RowButton
          icon="play_arrow"
          title={movie ? 'Play it for the room' : 'Play this episode for the room'}
          of={name}
          hidden={!says.canPlay}
          className={cn('wp-play text-accent', BUTTON)}
          onClick={() => acts.play(id)}
        />
        {/* (not `disabled`: it stays a button with the keyboard on it as the row gets to the top) */}
        <RowButton
          icon="arrow_upward"
          title="Earlier in the list (it downloads first)"
          of={name}
          aria-disabled={says.first}
          className={cn(BUTTON, 'aria-disabled:cursor-default aria-disabled:border-line aria-disabled:opacity-35')}
          onClick={() => acts.moveUp(id)}
        />
        <RowButton
          icon="close"
          title="Take it off the list"
          of={name}
          className={BUTTON}
          onClick={() => acts.takeOff(id)}
        />
      </RowHead>
      {picker && (
        <>
          <EpisodePick picker={picker} className="gap-2" />
          <div className="wp-eps flex flex-wrap gap-x-3.5 gap-y-1 text-sm text-dim empty:hidden">
            {badges.map(b => (
              <span
                key={b.id}
                title={b.title}
                className={cn('wp-badge-dl tabular-nums', b.done && 'wp-done text-live')}
              >
                {b.text}
              </span>
            ))}
          </div>
        </>
      )}
      {movie && (
        <>
          <WholePick
            whole={movie.whole}
            text={movie.wholeText}
            hidden={movie.noParts}
            className="self-start"
            onPick={whole => view.pickWhole(id, whole)}
          />
          <div className="wp-show-n text-sm text-dim">{movie.line}</div>
        </>
      )}
    </div>
  );
});

export function Shows({ view, acts }: { view: ShowsView; acts: ShowsActs }) {
  const { rows, said, holders, used, now } = useStore(view.store, s => s);
  const search = useMemo(() => createSearch(view.library), [view]);
  const field = useRef<HTMLInputElement>(null);

  const foot = 'px-2.75 py-1.5 text-sm leading-[1.3] max-[641px]:min-h-10';
  return (
    <>
      <p id="wp-upempty" className="mx-0 my-3.5 text-sm text-dim" hidden={rows.length > 0}>
        Nothing on it yet: add what you'll watch.
      </p>
      <RowList id="wp-showlist" none={field}>
        {rows.map(row => (
          <ShowRow key={row.key} row={row} view={view} acts={acts} />
        ))}
      </RowList>
      <p id="wp-showsaid" role="status" className="sr-only">
        {said}
      </p>
      <div id="wp-showadd">
        <SearchBox search={search} field={field} onPick={acts.add} none="Nothing in Jellyfin by that name" />
      </div>
      <div
        id="wp-holders"
        hidden={!holders}
        className="border-0 border-t border-solid border-line py-3 text-sm leading-normal text-dim"
      >
        {holders}
      </div>
      <div id="wp-upfoot" className="flex flex-wrap items-center gap-2 border-0 border-t border-solid border-line py-3">
        <span id="wp-used" className="flex-auto text-sm text-dim tabular-nums">
          {used}
        </span>
        <Button id="wp-dlnow" className={foot} disabled={!now.can} title={now.title} onClick={view.downloadNow}>
          {now.text}
        </Button>
        <Button id="wp-copies" className={foot} title="This browser's party copies" onClick={acts.copies}>
          Copies…
        </Button>
      </div>
    </>
  );
}
