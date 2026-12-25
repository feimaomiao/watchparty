// The page has keys of its own (the room's player: Space, k, Escape to leave), and one pressed in a popup is none of
// them. Escape too: Base UI hears it on the same element and closes the popup.
import type { KeyboardEvent } from 'react';

const keep = (e: KeyboardEvent) => e.stopPropagation();
/** For a popup that takes the focus: the keys pressed in it stay in it. */
export const KEEP_KEYS: Readonly<Record<'onKeyDown' | 'onKeyPress' | 'onKeyUp', typeof keep>> = {
  onKeyDown: keep,
  onKeyPress: keep,
  onKeyUp: keep
};

const OPEN = '[data-slot=dialog], [data-slot=menu], [data-slot=popover]:not([hidden])';
/**
 * For as long as it is up. With the focus nowhere (what had it is gone from the popup, or Safari took it off a text field as the
 * popup shuts) a key is the body's. It is pressed in there instead, in the last one of several.
 */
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
