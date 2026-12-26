// A row of cards, a page of them at a time: as many side by side as fit (room.css --wp-card-min), in one row, or two on
// a tall narrow screen (--wp-rows). ‹ ›, the arrow keys and a swipe turn it. The pages out of view are out of the
// keyboard's reach.
import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../ui/icon.tsx';
import { drawNow } from '../ui/draw.ts';
import { isPlain, stepTo } from '../ui/walk.ts';
import { fitOf, pagingOf, type Fit } from './rail.ts';
import { PlainButton } from '../ui/button.tsx';

const SWIPE_PX = 40;
const ONE: Fit = { cols: 1, rows: 1 };

export function Rail({
  heading,
  cards,
  slid
}: {
  heading: string;
  cards: readonly { readonly key: string; readonly card: ReactNode }[];
  /** The cards moved. */
  slid: () => void;
}) {
  const view = useRef<HTMLDivElement>(null),
    track = useRef<HTMLDivElement>(null),
    pager = useRef<HTMLDivElement>(null),
    touch = useRef<{ x: number; y: number } | null>(null),
    refocus = useRef<number | null>(null); // the card with the keyboard, while the pages are made again
  const [fit, setFit] = useState<Fit>(ONE),
    [gap, setGap] = useState(0),
    [at, setAt] = useState(0); // the card that has to be in view
  const { page, pages, per } = pagingOf(cards.length, fit, at);
  const links = () => [...(track.current?.querySelectorAll('a') ?? [])];

  useLayoutEffect(() => {
    const box = view.current;
    if (!box) return;
    let had = ONE;
    function measure() {
      if (!box?.clientWidth || !track.current) return;
      const css = getComputedStyle(track.current),
        between = parseFloat(css.columnGap) || 0,
        min = parseFloat(css.getPropertyValue('--wp-card-min')) || 220,
        next = fitOf(box.clientWidth, min, between, parseInt(css.getPropertyValue('--wp-rows'), 10) || 1);
      setGap(between);
      if (next.cols === had.cols && next.rows === had.rows) return;
      had = next;
      const held = links().findIndex(a => a === document.activeElement);
      if (held >= 0) {
        refocus.current = held;
        setAt(held);
      }
      setFit(next);
    }
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(box);
    return () => resized.disconnect();
  }, []);
  // (other pages now: the card with the keyboard has it back)
  useLayoutEffect(() => {
    if (refocus.current !== null) links()[refocus.current]?.focus({ preventScroll: true });
    refocus.current = null;
  }, [fit]);

  function turn(to: number) {
    const next = Math.max(0, Math.min(pages - 1, to));
    if (next === page) return;
    slid();
    setAt(next * per);
    drawNow();
    // (the button that turned to the last page is off now: the keyboard stays on the row)
    const now = document.activeElement;
    if (now instanceof HTMLButtonElement && now.disabled)
      pager.current?.querySelector<HTMLElement>('button:enabled')?.focus();
  }
  function walk(e: KeyboardEvent) {
    const all = links(),
      along = fit.rows > 1 || !e.key.startsWith('Arrow') || /Left|Right/.test(e.key),
      to = stepTo(
        e.key,
        all.findIndex(a => a === e.target),
        all.length,
        fit.cols
      );
    if (!along || to === undefined || !isPlain(e)) return;
    e.preventDefault();
    if (Math.floor(to / per) !== page) slid();
    setAt(to);
    drawNow(); // (what is out of view can't have the focus)
    all[to]?.focus({ preventScroll: true });
  }
  const turner = (icon: string, label: string, by: number, off: boolean) => (
    <PlainButton
      className="wp-pager-btn"
      aria-label={label}
      title={label}
      disabled={off}
      onClick={() => turn(page + by)}
    >
      <Icon name={icon} />
    </PlainButton>
  );
  return (
    <section className="wp-rail" aria-label={heading}>
      <div className="wp-rail-head">
        <h2 className="wp-rail-h">{heading}</h2>
        <div ref={pager} className="wp-pager" hidden={pages < 2}>
          {turner('chevron_left', 'Previous page', -1, page === 0)}
          <span className="wp-pager-pos" aria-live="polite">
            {page + 1} / {pages}
          </span>
          {turner('chevron_right', 'Next page', 1, page === pages - 1)}
        </div>
      </div>
      <div
        ref={view}
        className="wp-rail-view"
        onTouchStart={({ touches }) => {
          const one = touches[0];
          touch.current = one && touches.length === 1 ? { x: one.clientX, y: one.clientY } : null;
        }}
        onTouchEnd={({ changedTouches }) => {
          const from = touch.current,
            end = changedTouches[0];
          touch.current = null;
          if (!from || !end) return;
          const dx = end.clientX - from.x,
            dy = end.clientY - from.y;
          if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) turn(page + (dx < 0 ? 1 : -1));
        }}
        onScroll={e => {
          e.currentTarget.scrollLeft = 0; // (a focused card is always on the page, but a browser may still try)
        }}
      >
        <div
          key={per} // (a new one doesn't slide to where it is)
          ref={track}
          className="wp-rail-track"
          style={{
            '--wp-per': fit.cols,
            transform: page ? `translateX(calc(${-page} * (100% + ${gap}px)))` : undefined
          }}
          onKeyDown={walk}
        >
          {Array.from({ length: pages }, (_, i) => (
            <div key={i} className="wp-rail-page" inert={i !== page}>
              {cards.slice(i * per, (i + 1) * per).map(({ key, card }) => (
                <Fragment key={key}>{card}</Fragment>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
