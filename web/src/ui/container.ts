const isHtml = (e: Element | null): e is HTMLElement => e?.namespaceURI === 'http://www.w3.org/1999/xhtml';

export function popupContainer(anchor: Element): HTMLElement {
  const { body, fullscreenElement: full } = anchor.ownerDocument;
  return isHtml(full) && !full.contains(body) ? full : body;
}
