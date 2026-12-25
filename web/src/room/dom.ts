// The page's elements (room.html), by their ids. One that isn't there is a mistake of ours: it throws, as it would
// at its first use.
function found<T>(id: string, el: T | null): T {
  if (!el) throw new Error('no #' + id + ' on this page');
  return el;
}
export const el = (id: string): HTMLElement => found(id, document.getElementById(id));

export function onClick(id: string, does: (e: MouseEvent) => void): void {
  el(id).addEventListener('click', does);
}
/** A button's Material icon, the element it begins with. */
export function setIcon(button: HTMLElement, icon: string): void {
  found(button.id, button.firstElementChild).textContent = icon;
}
