// Where a popup goes: into the body, so that it lies over the whole window. Beside what it belongs to it would be cut
// off, moved or faded with that: most dark areas of the room (.wp-dark: what lies over the picture) do one of these.

/** The element for a popup of `anchor`: the body of its own window, or what is in fullscreen there without the body. */
export function popupContainer(anchor: Element): HTMLElement {
  const { body, fullscreenElement } = anchor.ownerDocument;
  const full = fullscreenElement?.closest<HTMLElement>('*'); // (itself, as the HTML element it is)
  return full && !full.contains(body) ? full : body;
}

/**
 * What a Portal gets, asked as its popup opens: fullscreen comes and goes. A popup of something in a dark area is dark
 * as well. Keep the same one from draw to draw.
 */
export function placeOf(anchor: { readonly current: Element | null }) {
  return {
    container: {
      get current() {
        return anchor.current && popupContainer(anchor.current);
      }
    },
    ref: (portal: Element | null) => void portal?.classList.toggle('wp-dark', !!anchor.current?.closest('.wp-dark'))
  };
}
