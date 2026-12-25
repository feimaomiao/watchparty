// The overlay's own elements, by the name each has (data-wp).

/** null: there is none, or nothing to look in yet. */
export const find = (root: ParentNode | null, name: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`[data-wp="${name}"]`) ?? null;

// The panel, the dock and Settings are each made whole: one that isn't there is a mistake of ours
function found<T>(name: string, el: T | null): T {
  if (!el) throw new Error('no ' + name + ' in the overlay');
  return el;
}
export const get = (root: ParentNode, name: string): HTMLElement => found(name, find(root, name));

export function input(root: ParentNode, name: string): HTMLInputElement {
  const e = get(root, name);
  return found(name, e instanceof HTMLInputElement ? e : null);
}
export function select(root: ParentNode, name: string): HTMLSelectElement {
  const e = get(root, name);
  return found(name, e instanceof HTMLSelectElement ? e : null);
}
/** Where a message is typed. */
export function typed(panel: ParentNode): HTMLTextAreaElement {
  const e = get(panel, 'input');
  return found('input', e instanceof HTMLTextAreaElement ? e : null);
}

/** (Not by instanceof: the call's video tab has a window, and an Element, of its own.) */
export const isElement = (t: EventTarget | null): t is Element => t !== null && 'closest' in t;

/** What an event is in or on, of what `sel` finds. */
export const within = (e: Event, sel: string): HTMLElement | null =>
  isElement(e.target) ? e.target.closest<HTMLElement>(sel) : null;
