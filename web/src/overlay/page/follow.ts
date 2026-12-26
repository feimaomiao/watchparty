import { chat, show } from './chat.ts';

const NEAR = 40;

let box: HTMLElement | null = null,
  follows = true,
  top = 0,
  part = 0, // of a pixel that keepPlace() couldn't scroll: a browser takes whole ones, and a row is 24.25 px
  still = '';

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
export const following = (): boolean => follows;
export function measure(): void {
  if (!box?.clientHeight) return;
  if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR) follows = true;
  else if (box.scrollTop < top) follows = false;
  top = box.scrollTop;
}
export function stay(): void {
  still = '';
  if (!box || !follows) return;
  box.scrollTop = box.scrollHeight;
  top = box.scrollTop;
}
export function toEnd(): void {
  follows = true;
  stay();
}
export function keepPlace(last: Element | null): (() => void) | null {
  if (follows || !last) return null;
  const was = last.getBoundingClientRect().top;
  return () => {
    if (!box || !last.isConnected) return;
    const to = box.scrollTop + last.getBoundingClientRect().top - was + part;
    box.scrollTop = to;
    part = to - box.scrollTop;
    if (Math.abs(part) >= 1) part = 0;
  };
}
export function open(change: () => HTMLElement | null): void {
  measure();
  const end = change()?.getBoundingClientRect().bottom;
  if (!box || end === undefined) return;
  box.scrollTop = top + Math.max(0, Math.ceil(end - box.getBoundingClientRect().bottom));
  top = box.scrollTop;
  still = sizes(box);
}
/** A list that is another height for a moment is scrolled up by the browser near its end: it is put back. */
export function held(change: () => void): void {
  measure();
  const at = follows ? null : top;
  change();
  if (at === null) stay();
  else if (box) box.scrollTop = at;
}
