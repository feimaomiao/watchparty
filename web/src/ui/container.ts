export function popupContainer(anchor: Element): HTMLElement {
  const { body, fullscreenElement } = anchor.ownerDocument;
  const full = fullscreenElement?.closest<HTMLElement>('*');
  return full && !full.contains(body) ? full : body;
}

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
