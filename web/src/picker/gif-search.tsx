// KLIPY's search as it is drawn: in place of the rest of a picker.
import { cn } from 'cn';
import { useLayoutEffect, useMemo, useRef } from 'react';
import type { Found } from '../gif-search/klipy.ts';
import { sayOf, type GifSearch } from '../gif-search/search.ts';
import { Button } from '../ui/button.tsx';
import { Input } from '../ui/input.tsx';
import { isIme } from '../ui/keys.ts';
import { useStore } from '../ui/use-store.ts';
import { CellButton, Grid, type Hand } from './cells.tsx';
import type { PickerModel } from './model.ts';
import type { Cell } from './sections.ts';
import { intoCells, walkCells } from './walk-cells.ts';

export const BAR = 'flex gap-1.5';
export const FIELD =
  'w-auto flex-1 rounded-[7px] bg-paper/40 px-2.25 py-1.75 font-sans text-sm leading-[normal] focus:border-accent/55';
export const TALLER = 'leading-[1.5]'; // in the chat
const PRESS =
  'wp-gs-btn gap-0 bg-elev-2 px-2.25 py-0 font-sans text-xs leading-[normal] transition-[background,border-color] ' +
  'duration-120 before:text-[16px] before:content-[attr(data-wp-icon)] hover:border-ink/16 hover:bg-raised-hi';
export const SCROLL = 'wp-emote-scroll overflow-y-auto overscroll-contain';

/** Its way in, beside a picker's own search: there while the server has the search. */
export function MoreGifs({ gifs, model }: { gifs: GifSearch; model: PickerModel }) {
  const on = useStore(gifs.store, s => s.on);
  return (
    <Button
      className={PRESS}
      hidden={!on}
      title="Search KLIPY for a GIF"
      data-wp-icon="search"
      onClick={() => model.go('search')}
    >
      More GIFs
    </Button>
  );
}

const cellOf = ({ gif, small }: Found, i: number): Cell => ({
  key: String(i), // (they are only ever added to, and KLIPY may name one twice)
  title: gif.name,
  lower: '',
  what: { gif },
  named: false,
  src: small.url,
  alt: gif.name
});

export function GifSearchView({
  gifs,
  model,
  hand,
  chat,
  back
}: {
  gifs: GifSearch;
  model: PickerModel;
  hand: Hand;
  chat: boolean;
  back: () => void;
}) {
  const now = useStore(gifs.store, s => s),
    up = useStore(model.store, s => s.view === 'search'),
    words = useStore(model.store, s => s.words),
    { items, run } = now;
  const box = useRef<HTMLInputElement>(null),
    scroll = useRef<HTMLDivElement>(null),
    found = useRef<HTMLDivElement>(null),
    more = useRef<HTMLButtonElement>(null),
    inFound = useRef(false), // the focus is on one of them
    had = useRef(0);
  const cells = useMemo(() => items.map(cellOf), [items]);

  useLayoutEffect(() => {
    if (!up) return;
    box.current?.focus();
    box.current?.select();
  }, [up]);
  // Another search: from the top, and a GIF that had the focus is gone
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
    if (inFound.current && !found.current?.contains(document.activeElement)) box.current?.focus();
    inFound.current = false;
    had.current = 0;
  }, [run]);
  // The last page: its first GIF has the focus that More had
  useLayoutEffect(() => {
    const first = found.current?.querySelectorAll('button')[had.current];
    if (more.current?.hidden && document.activeElement === more.current) (first ?? box.current)?.focus();
    had.current = items.length;
  }, [items]);
  useLayoutEffect(() => {
    hand.drawn?.();
  }, [hand, items]);

  return (
    <div
      role="group"
      aria-label="GIF search"
      hidden={!up}
      className="wp-gs flex min-h-0 flex-auto flex-col"
      onKeyDown={e => {
        if (e.key !== 'Escape' || isIme(e)) return;
        e.preventDefault();
        e.stopPropagation(); // (one step back: the picker or the tray stays)
        back();
      }}
    >
      <div className={cn(BAR, 'mb-2')}>
        <Button className={PRESS} data-wp-icon="arrow_back" title="Back" aria-label="Back" onClick={back} />
        <Input
          ref={box}
          type="search"
          maxLength={100}
          autoComplete="off"
          enterKeyHint="search"
          placeholder="Search KLIPY" // (KLIPY's rules ask for these words)
          aria-label="Search KLIPY"
          className={cn(FIELD, chat && TALLER)}
          value={words}
          onChange={e => model.setWords(e.target.value)}
          onKeyDown={e => {
            if (isIme(e)) return;
            intoCells(e, found.current);
            if (e.key !== 'Enter') return;
            e.preventDefault();
            gifs.search(words);
          }}
        />
        <Button
          className={PRESS}
          data-wp-icon="search"
          title="Search"
          aria-label="Search"
          onClick={() => gifs.search(words)}
        />
      </div>
      <div ref={scroll} data-wp="gsscroll" className={SCROLL} onKeyDown={e => walkCells(e, () => box.current?.focus())}>
        <div
          ref={found}
          onFocus={() => {
            inFound.current = true;
          }}
          onBlur={() => {
            inFound.current = false;
          }}
        >
          <Grid label="GIFs KLIPY found" gifs className="mb-2">
            {cells.map(c => (
              <CellButton key={run + ' ' + c.key} cell={c} hand={hand} away />
            ))}
          </Grid>
        </div>
        <div role="status" className="px-0.5 py-1.5 text-xs leading-[1.4] wrap-anywhere text-dim empty:p-0">
          {sayOf(now)}
        </div>
        <Button
          ref={more}
          hidden={!now.more}
          className={cn(PRESS, 'wp-gs-more w-full py-1.75')}
          onClick={() => gifs.next()}
        >
          More
        </Button>
      </div>
    </div>
  );
}
