export const find = (root: ParentNode | null, name: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`[data-wp="${name}"]`) ?? null;

function found<T>(name: string, el: T | null): T {
  if (!el) throw new Error('no ' + name + ' in the overlay');
  return el;
}
export const get = (root: ParentNode, name: string): HTMLElement => found(name, find(root, name));

export function typed(panel: ParentNode): HTMLTextAreaElement {
  const e = get(panel, 'input');
  return found('input', e instanceof HTMLTextAreaElement ? e : null);
}

/** (Not by instanceof: the call's video tab has a window, and an Element, of its own.) */
export const isElement = (t: EventTarget | null): t is Element => t !== null && 'closest' in t;

export const within = (e: Event, sel: string): HTMLElement | null =>
  isElement(e.target) ? e.target.closest<HTMLElement>(sel) : null;
