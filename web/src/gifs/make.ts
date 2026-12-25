/** An element with its class and its text. */
export function make<K extends 'div' | 'span' | 'small' | 'h4' | 'input' | 'button'>(
  tag: K,
  cls: string,
  text = ''
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  if (e instanceof HTMLButtonElement) e.type = 'button';
  return e;
}
