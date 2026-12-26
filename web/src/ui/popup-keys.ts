// Escape is stopped too: Base UI hears it on the same element and still closes the popup.
import type { KeyboardEvent } from 'react';

const keep = (e: KeyboardEvent) => e.stopPropagation();
export const KEEP_KEYS: Readonly<Record<'onKeyDown' | 'onKeyPress' | 'onKeyUp', typeof keep>> = {
  onKeyDown: keep,
  onKeyPress: keep,
  onKeyUp: keep
};

const OPEN = '[data-slot=dialog], [data-slot=menu], [data-slot=popover]:not([hidden])';
// With the focus nowhere (Safari takes it off a text field as the popup shuts) a key is the body's.
export function keepLost(popup: HTMLElement | null) {
  if (!popup) return;
  const { body, documentElement: root } = popup.ownerDocument;
  const pass = (e: globalThis.KeyboardEvent) => {
    if (e.target !== body && e.target !== root) return;
    e.stopPropagation();
    if ([...root.querySelectorAll(OPEN)].at(-1) === popup) popup.dispatchEvent(new globalThis.KeyboardEvent(e.type, e));
  };
  const kinds = ['keydown', 'keypress', 'keyup'] as const;
  for (const kind of kinds) root.addEventListener(kind, pass);
  return () => {
    for (const kind of kinds) root.removeEventListener(kind, pass);
  };
}
