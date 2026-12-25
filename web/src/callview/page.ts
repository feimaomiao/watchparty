// The page, as the call's view finds its way in it. The video tab has a document and classes of its own: what may be
// in there (a tile, what an event is on) is never asked for `instanceof HTMLElement`.
import { O, state } from './from-overlay.ts';

export const named = (name: string): string => '[data-wp="' + name + '"]';
function found<T>(name: string, el: T | null): T {
  if (!el) throw new Error('no ' + name + ' on this page');
  return el;
}
/** The control of that name in `root`. One that isn't there is a mistake of ours: it throws. */
export const at = (root: ParentNode, name: string): HTMLElement =>
  found(name, root.querySelector<HTMLElement>(named(name)));
export function inputAt(root: ParentNode, name: string): HTMLInputElement {
  const e = at(root, name);
  return found(name, e instanceof HTMLInputElement ? e : null);
}
export function selectAt(root: ParentNode, name: string): HTMLSelectElement {
  const e = at(root, name);
  return found(name, e instanceof HTMLSelectElement ? e : null);
}

// Call controls may be in the panel, the call area (wherever it sits), the dock or settings.
export function callEl(name: string): HTMLElement | null {
  const sel = named(name);
  for (const r of [state.panel, state.callRoot, state.dock, state.setPanel]) {
    if (!r) continue;
    if (r.matches(sel)) return r;
    const hit = r.querySelector<HTMLElement>(sel);
    if (hit) return hit;
  }
  return null;
}
export const callPart = (name: string): HTMLElement => found(name, callEl(name));
export function callSelect(name: string): HTMLSelectElement {
  const e = callEl(name);
  return found(name, e instanceof HTMLSelectElement ? e : null);
}

const isElement = (x: unknown): x is Element =>
  typeof x === 'object' && x !== null && 'closest' in x && typeof x.closest === 'function';
/** What an event is on, or the nearest around it, that matches. */
export const hit = (e: Event, sel: string): HTMLElement | null =>
  isElement(e.target) ? e.target.closest<HTMLElement>(sel) : null;
export const isOn = (e: Event, within: Element | null): boolean =>
  !!within && e.target instanceof Node && within.contains(e.target);

export const byId = (root: ParentNode, attr: string, id: string): HTMLElement | null =>
  root.querySelector<HTMLElement>('[' + attr + '="' + CSS.escape(id) + '"]');

export function callNotify(text: string, icon?: string): void {
  O.notice(text, null, icon);
} // a pop-up (chat-overlay.js notice), not a chat line

// renderCall runs about once a second in a call: writes only what changed (an unchanged
// textContent write still replaces the text node and dirties layout)
export function setText(el: Element, v: string): void {
  if (el.textContent !== v) el.textContent = v;
}
export function setTitle(el: HTMLElement, v: string): void {
  if (el.title !== v) el.title = v;
}

export function attachStream(v: HTMLVideoElement, stream: MediaProvider | null): void {
  if (v.srcObject !== stream) v.srcObject = stream;
  if (stream && v.paused) v.play().then(null, () => {});
}
// A <video> that moved in the DOM can stall: re-attaching its stream and calling play()
// restarts it. Never for one in picture-in-picture (that would end it). Voice is unaffected
// either way: call.js plays remote audio from the tab.
export function reattach(v: HTMLVideoElement): void {
  const s = v.srcObject;
  if (!s || v === document.pictureInPictureElement) return;
  v.srcObject = null;
  attachStream(v, s);
}
export function callReattach(root: HTMLElement): void {
  root.querySelectorAll<HTMLVideoElement>('.wp-tile video').forEach(reattach);
}
