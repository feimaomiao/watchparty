// The one picker, in the chat and in the sticker tray: the room's GIFs, the viewer's own, what was used last, the
// reactions, emoticons and every emote, with a search, and the way to more GIFs.
import { cn } from 'cn';
import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { GifSearch } from '../gif-search/search.ts';
import { Input } from '../ui/input.tsx';
import { isIme } from '../ui/keys.ts';
import { drawNow, mount } from '../ui/page.tsx';
import { useStore } from '../ui/use-store.ts';
import { CELL, CellButton, Cells, GIF, Grid, type Hand } from './cells.tsx';
import { BAR, FIELD, GifSearchView, MoreGifs, SCROLL, TALLER } from './gif-search.tsx';
import type { PickerModel } from './model.ts';
import { howMany, type Cell } from './sections.ts';
import { intoCells, walkCells } from './walk-cells.ts';

/** Where it is, and what it does there. */
export interface PickerPlace {
  readonly place: 'chat' | 'tray';
  readonly hand: Hand;
  /** Enter in the search takes the first that shows. */
  readonly enter?: () => void;
  /** Escape, with nothing else in it to go back from. */
  readonly close: () => void;
}
const NAMES = {
  chat: { search: 'emotesearch', scroll: 'emotescroll', type: 'text', hint: '…' },
  tray: { search: 'stksearch', scroll: 'stkscroll', type: 'search', hint: '' }
} as const;

function Head({ children }: { children: ReactNode }) {
  return (
    <div className="wp-emote-head px-0.5 pt-0.5 pb-1.25 text-[9.5px] tracking-[.11em] text-faint uppercase">
      {children}
    </div>
  );
}
function GifSet({
  head,
  cells,
  q,
  hand,
  mine
}: {
  head: string;
  cells: readonly Cell[];
  q: string;
  hand: Hand;
  mine: boolean;
}) {
  const { add } = hand;
  return (
    <div className="wp-gifs" hidden={!howMany(cells, q) && (!!q || !add)}>
      <Head>{head}</Head>
      <Grid label={head} gifs className="mb-2">
        <Cells cells={cells} q={q} hand={hand} />
        {add && (
          <button
            type="button"
            data-slot="cell"
            data-wp-icon="add_photo_alternate"
            tabIndex={-1}
            hidden={!!q}
            className={cn(
              'wp-emote-pick wp-gif-pick wp-gif-add',
              CELL,
              GIF,
              'flex-col gap-0.5 font-sans text-[11px] leading-[normal] text-dim ' +
                'before:mr-0! before:text-[20px] before:content-[attr(data-wp-icon)]'
            )}
            onClick={() => add(mine)}
          >
            Add a GIF
          </button>
        )}
      </Grid>
    </div>
  );
}
function FewCells({ head, cells, hand }: { head: string; cells: readonly Cell[]; hand: Hand }) {
  if (!cells.length) return null;
  return (
    <>
      <Head>{head}</Head>
      <Grid label={head} className="mb-2">
        {cells.map(c => (
          <CellButton key={c.key} cell={c} hand={hand} />
        ))}
      </Grid>
    </>
  );
}
const Sections = memo(function Sections({ model, hand }: { model: PickerModel; hand: Hand }) {
  // (each on its own: what is typed is in there too, and changes none of them until it pauses)
  const { store } = model,
    q = useStore(store, s => s.q),
    room = useStore(store, s => s.room),
    mine = useStore(store, s => s.mine),
    recent = useStore(store, s => s.recent),
    reactions = useStore(store, s => s.reactions),
    emoticons = useStore(store, s => s.emoticons),
    all = useStore(store, s => s.all),
    gifs = howMany(room, q) + howMany(mine, q),
    some = howMany(all, q) > 0,
    above = !q || gifs > 0 || emoticons.length > 0;
  useLayoutEffect(() => {
    hand.drawn?.();
  });
  return (
    <>
      <GifSet head="This room's GIFs" cells={room} q={q} hand={hand} mine={false} />
      <GifSet head="Your GIFs" cells={mine} q={q} hand={hand} mine />
      <FewCells head="Recent" cells={recent} hand={hand} />
      <FewCells head="Reactions" cells={reactions} hand={hand} />
      <FewCells head="Emoticons" cells={emoticons} hand={hand} />
      {!some && !gifs && !recent.length && !reactions.length && !emoticons.length && (
        <div className="wp-emote-empty px-0.5 py-2 text-xs text-faint">
          {q ? `No emotes match “${q}”` : 'No emotes loaded'}
        </div>
      )}
      <div hidden={!some}>
        {some && above && <Head>All emotes</Head>}
        <Grid label="All emotes" className={above ? 'mb-2' : ''}>
          <Cells cells={all} q={q} hand={hand} />
        </Grid>
      </div>
    </>
  );
});

export function Picker({ model, gifs, at }: { model: PickerModel; gifs: GifSearch; at: PickerPlace }) {
  const typed = useStore(model.store, s => s.typed),
    away = useStore(model.store, s => s.searching || s.adding),
    adding = useStore(model.store, s => s.adding),
    search = useRef<HTMLInputElement>(null),
    scroll = useRef<HTMLDivElement>(null),
    names = NAMES[at.place],
    chat = at.place === 'chat';
  // (the form that adds a GIF is no part of this: it goes with its place)
  useLayoutEffect(() => {
    return () => model.add(false);
  }, [model]);
  const back = () => {
    model.search(false);
    drawNow();
    search.current?.focus();
  };
  return (
    <div
      className="contents"
      onKeyDown={e => {
        if (e.repeat && e.key === 'Enter') e.preventDefault(); // (held down, it would pick one again and again)
        if (e.key !== 'Escape' || e.defaultPrevented || isIme(e)) return;
        e.preventDefault();
        at.close();
      }}
    >
      <div className={cn(BAR, chat && 'mb-2')} hidden={away}>
        <Input
          ref={search}
          type={names.type}
          data-wp={names.search}
          autoComplete="off"
          aria-label="Search GIFs and emotes"
          placeholder={'Search GIFs and emotes' + names.hint}
          className={cn(FIELD, chat && TALLER)}
          value={typed}
          onChange={e => model.type(e.target.value)}
          onKeyDown={e => {
            if (isIme(e)) return;
            intoCells(e, scroll.current);
            if (e.key !== 'Enter' || !at.enter) return;
            e.preventDefault();
            if (!e.repeat) at.enter();
          }}
        />
        <MoreGifs gifs={gifs} model={model} />
      </div>
      {!chat && <div className="text-[11px] text-dim">Drag onto the movie · scroll or +/− to resize</div>}
      <div
        ref={scroll}
        data-wp={names.scroll}
        hidden={away}
        className={SCROLL}
        onKeyDown={e => walkCells(e, () => search.current?.focus())}
      >
        <Sections model={model} hand={at.hand} />
      </div>
      <GifSearchView gifs={gifs} model={model} hand={at.hand} chat={chat} back={back} />
      {chat && <div data-wp="gifform" hidden={!adding} />}
    </div>
  );
}

/** Fills `node` with one, for a script with a place of its own: with nothing in it until `openPicker`. */
export function showPicker(node: Element, model: PickerModel, gifs: GifSearch, at: PickerPlace): void {
  mount(node, <Picker model={model} gifs={gifs} at={at} />);
}
/** It opens, `node` being on the page: what of it is up has the focus. */
export function openPicker(node: Element, model: PickerModel): void {
  model.open();
  drawNow();
  focusPicker(node);
}
/** The form that adds a GIF is done, and the rest is back. */
export function leaveForm(node: Element, model: PickerModel): void {
  model.add(false);
  drawNow();
  focusPicker(node);
}
/** The field of what is up: the search, the GIF search, or the name of a GIF being added. None: all of it is closed. */
function focusPicker(node: Element): void {
  [...node.querySelectorAll('input')].find(field => field.getClientRects().length)?.focus();
}
