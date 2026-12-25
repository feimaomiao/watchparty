// The end of the chat's list stays in sight for whoever is there, whatever changes its size: a message, a picture that
// has loaded, a taller box to type in, the window. Whoever scrolled up is left where they are.
//
// Whether they are there is kept, not measured as a message comes: an emote is a few pixels wide until it has loaded,
// and the lines it then broke left the list 100 px short of its end, which read as "scrolled up" from then on.
import { chat, show } from './chat.ts';

const NEAR = 40; // px from the end that still count as there

let box: HTMLElement | null = null,
  follows = true,
  top = 0; // where it was scrolled to when it was last looked at

/** `list` scrolls, `rows` is all that is in it. Returns how to stop. */
export function follow(list: HTMLElement, rows: HTMLElement): () => void {
  box = list;
  const resized = new ResizeObserver(stay);
  resized.observe(list);
  resized.observe(rows);
  list.addEventListener('scroll', scrolled);
  return () => {
    resized.disconnect();
    list.removeEventListener('scroll', scrolled);
    box = null;
  };
}
function scrolled(): void {
  if (following() && chat.get().fresh) show({ fresh: 0 });
}
/** Only scrolling up ends it: what grew or shrank leaves whoever was at the end there. */
export function following(): boolean {
  if (!box?.clientHeight) return follows;
  if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR) follows = true;
  else if (box.scrollTop < top) follows = false;
  top = box.scrollTop;
  return follows;
}
/** The end again, if it is followed. */
export function stay(): void {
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
 * `change` measures something by making it another size for a moment. The list is another height for that moment, and
 * near its end is scrolled up by it: it is put back.
 */
export function held(change: () => void): void {
  const at = following() ? null : top;
  change();
  if (at === null) stay();
  else if (box) box.scrollTop = at;
}
