// The end of the chat's list stays in sight for whoever is there, whatever changes its size: a message, a picture that
// has loaded, a taller box to type in, the window. Whoever scrolled up is left where they are.
//
// Whether they are there is kept, not measured as a message comes: an emote is a few pixels wide until it has loaded,
// and the lines it then broke left the list 100 px short of its end, which read as "scrolled up" from then on.
import { chat, show } from './chat.ts';

const NEAR = 40; // px from the end that still count as there

let box: HTMLElement | null = null,
  follows = true,
  top = 0, // where it was scrolled to when it was last looked at
  part = 0, // of a pixel that keepPlace() couldn't scroll: a browser takes whole ones, and a row is 24.25 px
  still = ''; // the sizes that open() left, for which nothing moves

/** `list` scrolls, `rows` is all that is in it. Returns how to stop. */
export function follow(list: HTMLElement, rows: HTMLElement): () => void {
  box = list;
  const resized = new ResizeObserver(() => {
    if (still !== sizes(list)) stay();
  });
  resized.observe(list);
  resized.observe(rows);
  list.addEventListener('scroll', scrolled);
  return () => {
    resized.disconnect();
    list.removeEventListener('scroll', scrolled);
    box = null;
  };
}
const sizes = (list: HTMLElement): string => list.scrollHeight + ' ' + list.clientHeight;
function scrolled(): void {
  measure();
  if (follows && chat.get().fresh) show({ fresh: 0 });
}
/** They are there, as of the last measure(). */
export const following = (): boolean => follows;
/**
 * Where it is scrolled to now, before something changes it. Only scrolling up ends the following: what grew or shrank
 * leaves whoever was at the end there.
 */
export function measure(): void {
  if (!box?.clientHeight) return;
  if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR) follows = true;
  else if (box.scrollTop < top) follows = false;
  top = box.scrollTop;
}
/** The end again, if it is followed. */
export function stay(): void {
  still = '';
  if (!box || !follows) return;
  box.scrollTop = box.scrollHeight;
  top = box.scrollTop;
}
/** To the end, wherever it was. */
export function toEnd(): void {
  follows = true;
  stay();
}
/**
 * Rows above go as others come (rows.ts: MAX_ROWS). Whoever reads further up keeps their place: `last`, the last row
 * there is, is put back to where it was. Returns how.
 */
export function keepPlace(last: Element | null): (() => void) | null {
  if (follows || !last) return null;
  const was = last.getBoundingClientRect().top;
  return () => {
    if (!box || !last.isConnected) return;
    const to = box.scrollTop + last.getBoundingClientRect().top - was + part;
    box.scrollTop = to;
    part = to - box.scrollTop;
    if (Math.abs(part) >= 1) part = 0; // (it can't go there)
  };
}
/** `change` opens something in a row: the rows stay under the pointer, but for as far as it takes to have it in sight. */
export function open(change: () => HTMLElement | null): void {
  measure();
  const end = change()?.getBoundingClientRect().bottom;
  if (!box || end === undefined) return;
  box.scrollTop = top + Math.max(0, Math.ceil(end - box.getBoundingClientRect().bottom));
  top = box.scrollTop;
  still = sizes(box);
}
/**
 * `change` measures something by making it another size for a moment. The list is another height for that moment, and
 * near its end is scrolled up by it: it is put back.
 */
export function held(change: () => void): void {
  measure();
  const at = follows ? null : top;
  change();
  if (at === null) stay();
  else if (box) box.scrollTop = at;
}
