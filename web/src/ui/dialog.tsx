// A dialog over the page: the focus stays in it, Escape and a click beside it close it, and the focus goes back to what
// it was opened from.
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { cn } from 'cn';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { Button, type ButtonProps } from './button.tsx';
import { usePopupPlace } from './use-container.ts';

/**
 * The page has keys of its own (the room's player: Space, k, Escape to leave), and one pressed in here is none of them.
 * Escape too: Base UI hears it on the same element and closes the dialog, and lets a second one through as that goes.
 */
const keep = (e: KeyboardEvent) => e.stopPropagation();

/**
 * With the focus nowhere (what had it is gone from the dialog, or Safari took it off a text field as the dialog shuts)
 * a key is the body's. While a dialog is on the page it is pressed in there instead, in the last one of several.
 */
function keepLost(popup: HTMLElement | null) {
  if (!popup) return;
  const { body, documentElement: root } = popup.ownerDocument;
  const pass = (e: globalThis.KeyboardEvent) => {
    if (e.target !== body && e.target !== root) return;
    e.stopPropagation();
    if ([...root.querySelectorAll('[data-slot=dialog]')].at(-1) === popup)
      popup.dispatchEvent(new globalThis.KeyboardEvent(e.type, e));
  };
  const kinds = ['keydown', 'keypress', 'keyup'] as const;
  for (const kind of kinds) root.addEventListener(kind, pass);
  return () => {
    for (const kind of kinds) root.removeEventListener(kind, pass);
  };
}

export function Dialog({
  open,
  onClose,
  from,
  back,
  first,
  label,
  className,
  children
}: {
  open: boolean;
  onClose: () => void;
  /** What it is opened from: it lies where that shows, and the focus goes back there. */
  from: RefObject<HTMLElement | null>;
  /** Asked as it closes: what gets the focus, when that may not be `from`. Null leaves the focus alone. */
  back?: () => HTMLElement | null;
  /** What has the focus first, when it isn't the first thing in it. */
  first?: () => HTMLElement | null;
  label: string;
  /** Where it is and how it comes: data-starting-style: and data-ending-style: are how it looks before and after. */
  className?: string;
  children: ReactNode;
}) {
  return (
    <BaseDialog.Root open={open} onOpenChange={now => now || onClose()}>
      <BaseDialog.Portal {...usePopupPlace(from)}>
        <BaseDialog.Backdrop
          data-slot="dialog-backdrop"
          className="fixed inset-0 z-(--wp-z-ui) bg-scrim"
          onMouseDown={e => e.preventDefault()} // (a right click would take the focus out, and the keys go with it)
        />
        <BaseDialog.Popup
          ref={keepLost}
          data-slot="dialog"
          aria-label={label}
          initialFocus={first}
          finalFocus={back ? () => back() ?? false : from}
          onKeyDown={keep}
          onKeyPress={keep}
          onKeyUp={keep}
          className={cn('fixed z-(--wp-z-ui) overflow-y-auto bg-page text-text shadow-pop outline-0', className)}
        >
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/** The button that closes the dialog it is in. Every dialog has one: a screen reader on a touch screen has no Escape. */
export function DialogClose(props: ButtonProps) {
  return <BaseDialog.Close render={<Button {...props} />} />;
}
