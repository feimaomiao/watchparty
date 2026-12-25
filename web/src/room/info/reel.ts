// The strip of shows, a row that scrolls sideways: which way there is more, the show looked at in sight, the wheel.

/** Which way there is more. */
export interface More {
  readonly before: boolean;
  readonly after: boolean;
}

/** How far a wheel's turn moves it, 0 when that is the page's: at the end it was turned to, or a sideways one (the browser's own). */
export function wheelBy(e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>, at: number, max: number): number {
  const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : 0;
  if (max <= 1 || (d < 0 ? at <= 0 : at >= max - 1)) return 0;
  return d * (e.deltaMode === 1 ? 40 : 1);
}

function inSight(reel: HTMLElement, show: Element | null) {
  if (!show) return;
  const at = show.getBoundingClientRect(),
    { left, right } = reel.getBoundingClientRect();
  if (at.left < left) reel.scrollLeft -= left - at.left;
  else if (at.right > right) reel.scrollLeft += at.right - right;
}

/** Until what it returns is called. It has the show looked at in sight as it starts, and whenever its room changes. */
export function watchReel(reel: HTMLElement, heard: (more: More) => void): () => void {
  const over = new AbortController(),
    { signal } = over;
  const max = () => reel.scrollWidth - reel.clientWidth;
  const look = () =>
    heard({ before: max() > 1 && reel.scrollLeft > 1, after: max() > 1 && reel.scrollLeft < max() - 1 });
  let wide = 0;
  const fit = () => {
    if (reel.clientWidth !== wide) inSight(reel, reel.querySelector('[aria-pressed="true"]'));
    wide = reel.clientWidth;
    look();
  };
  fit();
  const sized = new ResizeObserver(fit); // (it calls once at the start as well)
  sized.observe(reel);
  signal.addEventListener('abort', () => sized.disconnect());
  reel.addEventListener('scroll', look, { signal });
  // (all of the one the keyboard comes to. Not of one that is clicked: it would move away from under the mouse)
  reel.addEventListener(
    'focusin',
    ({ target }) => {
      if (target instanceof Element && target.matches(':focus-visible')) inSight(reel, target);
    },
    { signal }
  );
  reel.addEventListener(
    'wheel',
    e => {
      const by = wheelBy(e, reel.scrollLeft, max());
      if (!by) return;
      e.preventDefault();
      reel.scrollLeft += by;
    },
    { passive: false, signal } // (React's own is passive: it couldn't keep the page still)
  );
  return () => over.abort();
}

export function turn(reel: HTMLElement | null, way: 1 | -1): void {
  if (reel) reel.scrollBy({ left: way * Math.max(120, reel.clientWidth * 0.8), behavior: 'smooth' });
}
