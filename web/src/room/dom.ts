// The page's elements (room.html), by their ids. One that isn't there is a mistake of ours: it throws, as it would
// at its first use.
function found<T>(id: string, el: T | null): T {
  if (!el) throw new Error('no #' + id + ' on this page');
  return el;
}
export const el = (id: string): HTMLElement => found(id, document.getElementById(id));

export function input(id: string): HTMLInputElement {
  const e = el(id);
  return found(id, e instanceof HTMLInputElement ? e : null);
}
export function select(id: string): HTMLSelectElement {
  const e = el(id);
  return found(id, e instanceof HTMLSelectElement ? e : null);
}

export function onClick(id: string, does: (e: MouseEvent) => void): void {
  el(id).addEventListener('click', does);
}
/** The element something sits in: room.html's controls all sit in one. */
export function around(e: HTMLElement): HTMLElement {
  return found(e.id, e.parentElement);
}
/** A button's Material icon, the element it begins with. (The bar says it 4 times a second: only a new one is written.) */
export function setIcon(button: HTMLElement, icon: string): void {
  const i = found(button.id, button.firstElementChild);
  if (i.textContent !== icon) i.textContent = icon;
}
