// Where a popup goes. In the body, as every library puts it, it is unseen while something else is in fullscreen (a
// browser draws only that element and what is in it), has the light page's colors over the picture (.wp-dark), and is in
// the wrong window for a view that sits in a second one.

/** The element for a popup of `anchor`, asked as it opens: fullscreen comes and goes. */
export function popupContainer(anchor: Element): HTMLElement {
  const doc = anchor.ownerDocument;
  const full = doc.fullscreenElement?.closest<HTMLElement>('*'); // (itself, as the HTML element it is)
  // the widest dark area around it that shows: a small one could cut a popup off
  let dark: HTMLElement | null = null;
  for (let at = anchor.closest<HTMLElement>('.wp-dark'); at; at = at.parentElement?.closest('.wp-dark') ?? null)
    if (!full || full.contains(at)) dark = at;
  return dark ?? full ?? doc.body;
}

/** For a Portal's `container`, which reads `current` when its popup opens. Keep the same one from draw to draw. */
export function containerOf(anchor: { readonly current: Element | null }): { readonly current: HTMLElement | null } {
  return {
    get current() {
      return anchor.current && popupContainer(anchor.current);
    }
  };
}
