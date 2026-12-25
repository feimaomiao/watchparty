import { cn } from 'cn';
import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import { finds, type Cell, type What } from './sections.ts';
import { CELL_IS, keepStop } from './walk-cells.ts';

/** What a picker's cells do where it is. */
export interface Hand {
  /** One is picked: a click, or a key. */
  readonly pick: (what: What) => void;
  /** The pointer goes down on one: with this, a cell is dragged and only the keyboard clicks it. */
  readonly drag?: (e: PointerEvent, what: What, cell: HTMLElement) => void;
  /** The tile that adds a GIF, to the viewer's own or to the room's. */
  readonly add?: (mine: boolean) => void;
  /** Cells may be gone from the page. */
  readonly drawn?: () => void;
}

export const CELL =
  'flex size-10 cursor-pointer items-center justify-center overflow-hidden rounded-md border-0 bg-transparent p-0.5 text-text ' +
  'transition-[background] duration-100 hover:bg-ink/10 focus-visible:outline-2 focus-visible:-outline-offset-2 ' +
  'focus-visible:outline-accent';
export const GIF = 'h-16 w-auto bg-ink/4';

export const CellButton = memo(function CellButton({
  cell,
  hand,
  hidden = false,
  away = false
}: {
  cell: Cell;
  hand: Hand;
  hidden?: boolean;
  away?: boolean; // its picture is on another server, which is told nothing of this page
}) {
  const { what } = cell,
    { drag } = hand,
    gif = 'gif' in what;
  return (
    <button
      type="button"
      data-slot="cell"
      data-name={cell.named ? cell.title : undefined}
      title={cell.title}
      tabIndex={-1} // (keepStop)
      hidden={hidden}
      className={cn('wp-emote-pick', CELL, gif && 'wp-gif-pick', gif && GIF, drag && 'cursor-grab touch-none')}
      onClick={e => {
        if (!drag || e.detail === 0) hand.pick(what);
      }}
      onPointerDown={drag && (e => drag(e.nativeEvent, what, e.currentTarget))}
    >
      {cell.src === undefined ? (
        <span className="wp-emoji text-[22px]">{cell.char}</span>
      ) : (
        <img
          className={cn('h-auto w-auto max-w-full object-contain', gif ? 'max-h-15 rounded-[4px]' : 'max-h-7.5')}
          loading="lazy" // (hundreds of emotes, and GIFs of up to 8 MB)
          referrerPolicy={away ? 'no-referrer' : undefined}
          draggable={false}
          alt={cell.alt}
          srcSet={cell.srcset}
          src={cell.src}
        />
      )}
    </button>
  );
});

/** Cells in rows. label: what they are together. */
export function Grid({
  label,
  gifs,
  className,
  children
}: {
  label: string;
  gifs?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const grid = useRef<HTMLDivElement>(null),
    had = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (grid.current) keepStop(grid.current, had.current);
  });
  return (
    <div
      ref={grid}
      role="group"
      aria-label={label}
      onFocus={e => {
        had.current = e.target.closest<HTMLElement>(CELL_IS);
        keepStop(e.currentTarget, had.current);
      }}
      className={cn(
        'grid content-start justify-between gap-1',
        gifs ? 'grid-cols-[repeat(auto-fill,minmax(84px,1fr))]' : 'grid-cols-[repeat(auto-fill,40px)]',
        className
      )}
    >
      {children}
    </div>
  );
}

/** Each stays on the page while the search hides it: its picture isn't asked for again. */
export const Cells = memo(function Cells({ cells, q, hand }: { cells: readonly Cell[]; q: string; hand: Hand }) {
  return cells.map(c => <CellButton key={c.key} cell={c} hand={hand} hidden={!finds(c, q)} />);
});
